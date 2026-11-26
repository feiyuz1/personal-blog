import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

import { getMascotIdentitySecret } from "../core/cost";

const VISITOR_COOKIE_NAME = "mascot_visitor";
const VISITOR_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type MascotVisitor = {
  id: string;
  isNew: boolean;
  cookie?: string;
};

function signVisitorId(id: string) {
  return createHmac("sha256", getMascotIdentitySecret())
    .update(`visitor:${id}`)
    .digest("base64url");
}

function verifyVisitorValue(value: string): string | null {
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return null;

  const id = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  if (!UUID_PATTERN.test(id) || !signature) return null;

  const expected = signVisitorId(id);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return null;
  if (!timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  return id;
}

function parseCookieHeader(header: string | null) {
  const cookies = new Map<string, string>();
  for (const part of header?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try {
      cookies.set(key, decodeURIComponent(value));
    } catch {
      // 忽略格式错误的 Cookie 值。
    }
  }
  return cookies;
}

export function resolveMascotVisitor(request: Request): MascotVisitor {
  const current = parseCookieHeader(request.headers.get("cookie")).get(
    VISITOR_COOKIE_NAME,
  );
  const verifiedId = current ? verifyVisitorValue(current) : null;
  if (verifiedId) {
    return { id: verifiedId, isNew: false };
  }

  const id = crypto.randomUUID();
  const forwardedProtocol = trustProxyHeaders()
    ? request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
    : undefined;
  const secure =
    forwardedProtocol === "https" || new URL(request.url).protocol === "https:";
  const value = `${id}.${signVisitorId(id)}`;
  const attributes = [
    `${VISITOR_COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${VISITOR_MAX_AGE_SECONDS}`,
  ];
  if (secure) attributes.push("Secure");

  return { id, isNew: true, cookie: attributes.join("; ") };
}

export function attachMascotVisitorCookie(
  response: Response,
  visitor: MascotVisitor,
) {
  if (visitor.cookie) {
    response.headers.append("Set-Cookie", visitor.cookie);
  }
  return response;
}

function trustProxyHeaders() {
  const value = process.env.MASCOT_TRUST_PROXY_HEADERS?.trim().toLowerCase();
  if (!value) return false;
  return ["1", "true", "yes", "on"].includes(value);
}

function validIp(value: string | null | undefined): string | null {
  const candidate = value?.trim();
  if (!candidate || candidate.length > 64) return null;
  return isIP(candidate) ? candidate : null;
}

/**
 * 只信任反向代理写入的地址头。
 * Nginx 必须使用 `proxy_set_header X-Real-IP $remote_addr` 覆盖客户端值；
 * 若应用直接暴露在公网，应将 MASCOT_TRUST_PROXY_HEADERS 设为 false。
 */
export function getMascotClientIp(request: Request): string {
  if (!trustProxyHeaders()) return "unknown";

  const realIp = validIp(request.headers.get("x-real-ip"));
  if (realIp) return realIp;

  // 仅在可信代理没有写 X-Real-IP 时回退。
  // 取最右侧地址：Nginx 使用 $proxy_add_x_forwarded_for 时，
  // 最右侧是它亲眼看到的真实连接地址，左侧可能被客户端伪造。
  const forwarded = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => validIp(part))
    .filter((part): part is string => Boolean(part))
    .pop();
  return forwarded ?? "unknown";
}

/**
 * IP 不落库原文，使用 HMAC 生成稳定身份，既能跨日累计额度，又避免明文存储。
 */
export function identityForIp(ip: string): string {
  return createHmac("sha256", getMascotIdentitySecret())
    .update(`ip:${ip}`)
    .digest("hex");
}
