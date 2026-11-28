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
import { MAX_VISIBLE_SECONDS } from "@/lib/analytics/limits";
import { getVisitMetadata } from "@/lib/analytics/visit-metadata";
import { getReaderSession } from "@/lib/auth/reader-session";
import { getSession } from "@/lib/auth/session";
import { verifySameOrigin } from "@/lib/request-origin";
import { recordReadingProgress, recordVisit } from "@/services/visit-service";

const VISITOR_COOKIE = "blog_visitor";
const VISITOR_MAX_AGE = 60 * 60 * 24 * 365;
const VISITOR_COOKIE_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;
const PUBLIC_PATH =
  /^(?:\/|\/(?:blog|about|projects|search|categories|tags)|\/(?:categories|tags)\/[^/?#\\\s]+)$/u;

const visitBody = z.strictObject({
  postId: z
    .string()
    .regex(/^[1-9]\d{0,18}$/)
    .transform((value) => BigInt(value))
    .pipe(z.bigint().max(BigInt("9223372036854775807")))
    .optional(),
  path: z.string().max(1024).regex(PUBLIC_PATH).optional(),
  referrer: z.string().max(2048).optional(),
  utmSource: z.string().max(100).optional(),
  utmMedium: z.string().max(100).optional(),
  utmCampaign: z.string().max(100).optional(),
});

const progressBody = z.strictObject({
  visitId: z.uuid(),
  visibleSeconds: z.int().min(0).max(MAX_VISIBLE_SECONDS),
  maxScrollPercent: z.int().min(0).max(100),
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

async function getVisitor(request: NextRequest) {
  const session = await getSession();
  if (session)
    return { id: `account:${session.userId}`, username: session.username };

  const reader = await getReaderSession();
  if (reader)
    return { id: `github:${reader.githubId}`, username: `@${reader.username}` };

  const guestId = readVisitorId(request.cookies.get(VISITOR_COOKIE)?.value);
  return guestId ? { id: guestId, username: null } : null;
}

export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) return forbidden("来源校验失败");

  const body = visitBody.safeParse(await request.json().catch(() => null));
  if (!body.success) return badRequest("访问数据格式错误");

  try {
    const existingVisitor = await getVisitor(request);
    const visitor = existingVisitor ?? { id: randomUUID(), username: null };
    const cookie = existingVisitor
      ? null
      : `${visitor.id}.${signVisitor(visitor.id)}`;

    const { postId, path } = body.data;
    const metadata = await getVisitMetadata(request, body.data);
    const visit = await recordVisit(visitor, { postId, path, metadata });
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

export async function PATCH(request: NextRequest) {
  if (!verifySameOrigin(request)) return forbidden("来源校验失败");

  const body = progressBody.safeParse(await request.json().catch(() => null));
  if (!body.success) return badRequest("阅读进度格式错误");

  try {
    const visitor = await getVisitor(request);
    if (!visitor || !(await recordReadingProgress(visitor.id, body.data))) {
      return notFound("访问记录不存在");
    }
    return ok({ updated: true });
  } catch (error) {
    console.error("[visits] failed to record reading progress:", error);
    return internalServerError("暂时无法记录阅读进度");
  }
}
