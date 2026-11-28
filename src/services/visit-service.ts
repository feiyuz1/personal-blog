import { PostStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

type Visitor = { id: string; username: string | null };

export async function recordVisit(visitor: Visitor, postId?: bigint) {
  return prisma.$transaction(async (tx) => {
    let articleViewCount: number | null = null;

    if (postId !== undefined) {
      // 阅读量累加时保留文章的编辑时间。
      const [post] = await tx.$queryRaw<{ view_count: number }[]>`
        UPDATE posts
        SET view_count = view_count + 1
        WHERE id = ${postId}
          AND status = ${PostStatus.PUBLISHED}::"PostStatus"
          AND published_at IS NOT NULL
        RETURNING view_count
      `;
      if (!post) return null;
      articleViewCount = post.view_count;
    }

    await tx.siteVisitor.upsert({
      where: { id: visitor.id },
      create: { ...visitor, pageViews: BigInt(1) },
      update: { username: visitor.username, pageViews: { increment: 1 } },
    });

    return { articleViewCount };
  });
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
