import { createHmac } from "node:crypto";

import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

export type ReaderSession = { githubId: string; username: string };

type ReaderCookie = "oauth" | "session";

const cookieMaxAges = { oauth: 10 * 60, session: 30 * 24 * 60 * 60 };
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function getGitHubReaderConfig() {
  // 站点公开地址由容器在运行时传入，避免 NEXT_PUBLIC_ 在构建时被内联。
  const env = process.env;
  const clientId = env.GITHUB_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_OAUTH_CLIENT_SECRET?.trim();
  const sessionSecret = env.SESSION_SECRET;
  const publicSiteUrl: string | undefined = Reflect.get(
    env,
    "NEXT_PUBLIC_SITE_URL",
  );
  const siteUrl = URL.parse(publicSiteUrl?.trim() ?? "");
  if (!clientId || !clientSecret || !sessionSecret?.trim() || !siteUrl) {
    return null;
  }

  const secure = siteUrl.protocol === "https:";
  const local =
    siteUrl.protocol === "http:" && loopbackHosts.has(siteUrl.hostname);
  const origin = siteUrl.origin;
  const trusted = env.APP_ORIGIN?.split(",").some(
    (entry) => entry.trim() === origin,
  );
  if ((!secure && !local) || siteUrl.username || siteUrl.password || !trusted) {
    return null;
  }

  return {
    clientId,
    clientSecret,
    sessionSecret,
    secure,
    origin,
    callbackUrl: `${origin}/api/auth/github/callback`,
  };
}

export type GitHubReaderConfig = NonNullable<
  ReturnType<typeof getGitHubReaderConfig>
>;

export function isGitHubUsername(username: unknown): username is string {
  // GitHub.com 托管用户的用户名可附带 _企业短码。
  return (
    typeof username === "string" &&
    username.length <= 39 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*(?:_[a-z0-9]{3,8})?$/i.test(username)
  );
}

export function readerCookieName(
  config: GitHubReaderConfig,
  kind: ReaderCookie,
) {
  return `${config.secure ? "__Host-" : ""}github_reader_${kind}`;
}

function signingKey(config: GitHubReaderConfig, kind: ReaderCookie) {
  // 读者会话、OAuth 流程和管理员会话使用不同的签名密钥。
  return createHmac("sha256", config.sessionSecret)
    .update(`github-reader:${kind}`)
    .digest();
}

export async function verifyReaderCookie(
  config: GitHubReaderConfig,
  kind: ReaderCookie,
  token: string | undefined,
) {
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, signingKey(config, kind), {
      algorithms: ["HS256"],
      audience: `github-reader:${kind}`,
      requiredClaims: ["sub", "exp", "iat"],
    });
    return payload;
  } catch {
    return null;
  }
}

export async function setReaderCookie(
  response: NextResponse,
  config: GitHubReaderConfig,
  kind: ReaderCookie,
  subject: string,
  claims: JWTPayload,
) {
  const maxAge = cookieMaxAges[kind];
  const value = await new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(subject)
    .setAudience(`github-reader:${kind}`)
    .setIssuedAt()
    .setExpirationTime(`${maxAge}s`)
    .sign(signingKey(config, kind));
  setCookie(response, config, kind, value, maxAge);
}

export function clearReaderCookie(
  response: NextResponse,
  config: GitHubReaderConfig,
  kind: ReaderCookie,
) {
  setCookie(response, config, kind, "", 0);
}

function setCookie(
  response: NextResponse,
  config: GitHubReaderConfig,
  kind: ReaderCookie,
  value: string,
  maxAge: number,
) {
  response.cookies.set(readerCookieName(config, kind), value, {
    httpOnly: true,
    secure: config.secure,
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

export async function getReaderSession(): Promise<ReaderSession | null> {
  const config = getGitHubReaderConfig();
  if (!config) return null;

  const store = await cookies();
  const token = store.get(readerCookieName(config, "session"))?.value;
  const payload = await verifyReaderCookie(config, "session", token);
  if (
    !payload?.sub ||
    !/^[1-9]\d{0,15}$/.test(payload.sub) ||
    !isGitHubUsername(payload.username)
  ) {
    return null;
  }

  return { githubId: payload.sub, username: payload.username };
}
