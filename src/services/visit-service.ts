import { PostStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

type Visitor = { id: string; username: string | null };

type VisitInput = {
  postId?: bigint;
  path?: string;
  metadata: Pick<
    Prisma.SiteVisitSessionCreateManyInput,
    | "referrerHost"
    | "utmSource"
    | "utmMedium"
    | "utmCampaign"
    | "device"
    | "browser"
    | "os"
    | "country"
    | "region"
  >;
};

const VISIT_IDLE_MS = 30 * 60 * 1_000;

export async function recordVisit(visitor: Visitor, input: VisitInput) {
  return prisma.$transaction(async (tx) => {
    const { postId, metadata } = input;
    let path = input.path;
    let articleViewCount: number | null = null;

    if (postId !== undefined) {
      // 阅读量累加时保留文章的编辑时间。
      const [post] = await tx.$queryRaw<{ view_count: number; slug: string }[]>`
        UPDATE posts
        SET view_count = view_count + 1
        WHERE id = ${postId}
          AND status = ${PostStatus.PUBLISHED}::"PostStatus"
          AND published_at IS NOT NULL
        RETURNING view_count, slug
      `;
      if (!post) return null;
      articleViewCount = post.view_count;
      path = `/posts/${post.slug}`;
    }

    const viewedAt = new Date();
    // 同一访客的写入按行锁串行，避免并发开页面时同时创建两个会话。
    await tx.$executeRaw`
      INSERT INTO site_visitors (id, username, page_views, first_seen_at, last_seen_at)
      VALUES (${visitor.id}, ${visitor.username}, 1, ${viewedAt}, ${viewedAt})
      ON CONFLICT (id) DO UPDATE SET
        username = EXCLUDED.username,
        page_views = site_visitors.page_views + 1,
        last_seen_at = GREATEST(site_visitors.last_seen_at, EXCLUDED.last_seen_at)
    `;

    if (!path) return { articleViewCount, visitId: null };

    const recentSession = await tx.siteVisitSession.findFirst({
      where: {
        visitorId: visitor.id,
        lastSeenAt: { gte: new Date(viewedAt.getTime() - VISIT_IDLE_MS) },
      },
      orderBy: [{ lastSeenAt: "desc" }, { startedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        lastSeenAt: true,
        utmSource: true,
        utmMedium: true,
        utmCampaign: true,
      },
    });
    const campaignChanged =
      Boolean(
        metadata.utmSource || metadata.utmMedium || metadata.utmCampaign,
      ) &&
      (metadata.utmSource !== recentSession?.utmSource ||
        metadata.utmMedium !== recentSession?.utmMedium ||
        metadata.utmCampaign !== recentSession?.utmCampaign);

    let sessionId: string;
    if (recentSession && !campaignChanged) {
      sessionId = recentSession.id;
      if (recentSession.lastSeenAt < viewedAt) {
        await tx.siteVisitSession.update({
          where: { id: sessionId },
          data: { lastSeenAt: viewedAt },
        });
      }
    } else {
      const session = await tx.siteVisitSession.create({
        data: {
          ...metadata,
          visitorId: visitor.id,
          entryPath: path,
          startedAt: viewedAt,
          lastSeenAt: viewedAt,
        },
        select: { id: true },
      });
      sessionId = session.id;
    }

    const view = await tx.sitePageView.create({
      data: { sessionId, postId, path, viewedAt },
      select: { id: true },
    });

    return { articleViewCount, visitId: view.id };
  });
}

export async function recordReadingProgress(
  visitorId: string,
  progress: {
    visitId: string;
    visibleSeconds: number;
    maxScrollPercent: number;
  },
) {
  const updated = await prisma.$executeRaw`
    UPDATE site_page_views AS view
    SET visible_seconds = GREATEST(view.visible_seconds, ${progress.visibleSeconds}::int),
        max_scroll_percent = CASE WHEN view.post_id IS NOT NULL
          THEN GREATEST(view.max_scroll_percent, ${progress.maxScrollPercent}::int)
          ELSE view.max_scroll_percent END
    FROM site_visit_sessions AS session
    WHERE view.id = ${progress.visitId}::uuid
      AND session.id = view.session_id
      AND session.visitor_id = ${visitorId}
  `;
  return updated > 0;
}

export async function getSiteTraffic() {
  const [totals, anonymousVisitors, recentVisitors] = await prisma.$transaction(
    [
      prisma.siteVisitor.aggregate({
        _count: true,
        _sum: { pageViews: true },
      }),
      prisma.siteVisitor.count({ where: { username: null } }),
      prisma.siteVisitor.findMany({
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
        take: 10,
      }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );

  return {
    pageViews: totals._sum.pageViews ?? BigInt(0),
    visitors: totals._count,
    anonymousVisitors,
    signedInVisitors: totals._count - anonymousVisitors,
    recentVisitors,
  };
}

export type SiteTraffic = Awaited<ReturnType<typeof getSiteTraffic>>;

export function listSiteVisitors(requestedPage: number) {
  const pageSize = 25;
  return prisma.$transaction(
    async (tx) => {
      const total = await tx.siteVisitor.count();
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Number.isSafeInteger(requestedPage)
        ? Math.max(1, Math.min(requestedPage, totalPages))
        : 1;
      const visitors = await tx.siteVisitor.findMany({
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return { visitors, page, total, totalPages };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
