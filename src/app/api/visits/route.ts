import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  badRequest,
  forbidden,
  internalServerError,
  notFound,
  ok,
} from "@/lib/api-response";
import { getSession } from "@/lib/auth/session";
import { verifySameOrigin } from "@/lib/request-origin";
import { recordVisit } from "@/services/visit-service";

const VISITOR_COOKIE = "blog_visitor";
const VISITOR_MAX_AGE = 60 * 60 * 24 * 365;
const VISITOR_COOKIE_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

const visitBody = z.strictObject({
  postId: z
    .string()
    .regex(/^[1-9]\d{0,18}$/)
    .transform((value) => BigInt(value))
    .pipe(z.bigint().max(BigInt("9223372036854775807")))
    .optional(),
});

function signVisitor(id: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET 未配置");
  return createHmac("sha256", secret)
    .update(`blog-visitor:${id}`)
    .digest("base64url");
}

function readVisitorId(value: string | undefined) {
  const match = value?.match(VISITOR_COOKIE_PATTERN);
  if (!match) return null;

  const [, id, signature] = match;
  return timingSafeEqual(Buffer.from(signature), Buffer.from(signVisitor(id)))
    ? id
    : null;
}

export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) return forbidden("来源校验失败");

  const body = visitBody.safeParse(await request.json().catch(() => null));
  if (!body.success) return badRequest("访问数据格式错误");

  try {
    const session = await getSession();
    const existingGuestId = session
      ? null
      : readVisitorId(request.cookies.get(VISITOR_COOKIE)?.value);
    const id = session
      ? `account:${session.userId}`
      : (existingGuestId ?? randomUUID());
    const cookie =
      !session && !existingGuestId ? `${id}.${signVisitor(id)}` : null;

    const visit = await recordVisit(
      { id, username: session?.username ?? null },
      body.data.postId,
    );
    if (!visit) return notFound("文章不存在或尚未发布");

    const response = ok(visit);
    response.headers.set("Cache-Control", "no-store");
    if (cookie) {
      response.cookies.set(VISITOR_COOKIE, cookie, {
        httpOnly: true,
        sameSite: "lax",
        secure: request.headers.get("origin")?.startsWith("https://"),
        path: "/",
        maxAge: VISITOR_MAX_AGE,
      });
    }
    return response;
  } catch (error) {
    console.error("[visits] failed to record visit:", error);
    return internalServerError("暂时无法记录访问");
  }
}
