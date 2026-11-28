import { Prisma } from "@prisma/client";

import {
  nextShanghaiMidnight,
  shanghaiDayKey,
} from "@/features/mascot/core/time";
import { prisma } from "@/lib/prisma";

const DAY_MS = 86_400_000;
const RECENT_SESSIONS = 10;
const RECENT_PAGES = 30;

export type TrafficRange = 7 | 30;

type TrafficDay = {
  day: string;
  pageViews: bigint;
  visitors: bigint;
};

type TrafficTotalsRow = Omit<TrafficDay, "day"> & {
  day: string | null;
  newVisitors: bigint;
};

type ArticleTraffic = {
  slug: string;
  title: string;
  pageViews: bigint;
  entrances: bigint;
  averageSeconds: number | null;
  completionPercent: number;
};

export type TrafficDimension =
  | "source"
  | "campaign"
  | "entry"
  | "device"
  | "browser"
  | "os"
  | "country"
  | "region";

type TrafficBreakdown = {
  dimension: TrafficDimension;
  label: string | null;
  country: string | null;
  sessions: bigint;
};

export function trafficRange(
  value: string | string[] | undefined,
): TrafficRange {
  return value === "30" ? 30 : 7;
}

export async function getTrafficReport(range: TrafficRange, now = Date.now()) {
  const end = new Date(nextShanghaiMidnight(now));
  const start = new Date(end.getTime() - range * DAY_MS);
  const sessionRange = Prisma.sql`s.started_at >= ${start} AND s.started_at < ${end}`;

  const [counts, sessions, articles, breakdown] = await prisma.$transaction(
    [
      prisma.$queryRaw<TrafficTotalsRow[]>`
        WITH period_views AS (
          SELECT
            to_char(pv.viewed_at + INTERVAL '8 hours', 'YYYY-MM-DD') AS day,
            s.visitor_id
          FROM site_page_views pv
          JOIN site_visit_sessions s ON s.id = pv.session_id
          WHERE pv.viewed_at >= ${start} AND pv.viewed_at < ${end}
        )
        SELECT p.day,
          COUNT(*) AS "pageViews",
          COUNT(DISTINCT p.visitor_id) AS visitors,
          COUNT(DISTINCT p.visitor_id) FILTER (
            WHERE v.first_seen_at >= ${start} AND v.first_seen_at < ${end}
          ) AS "newVisitors"
        FROM period_views p
        JOIN site_visitors v ON v.id = p.visitor_id
        GROUP BY GROUPING SETS ((p.day), ())
      `,
      prisma.siteVisitSession.count({
        where: { startedAt: { gte: start, lt: end } },
      }),
      prisma.$queryRaw<ArticleTraffic[]>`
        SELECT p.slug, p.title,
          COUNT(*) AS "pageViews",
          COUNT(DISTINCT s.id) FILTER (
            WHERE s.entry_path = pv.path AND ${sessionRange}
          ) AS entrances,
          ROUND(AVG(pv.visible_seconds) FILTER (
            WHERE pv.visible_seconds > 0
          ))::int AS "averageSeconds",
          ROUND(100.0 * COUNT(*) FILTER (
            WHERE pv.max_scroll_percent = 100
          ) / COUNT(*), 1)::double precision AS "completionPercent"
        FROM site_page_views pv
        JOIN posts p ON p.id = pv.post_id
        JOIN site_visit_sessions s ON s.id = pv.session_id
        WHERE pv.viewed_at >= ${start} AND pv.viewed_at < ${end}
        GROUP BY p.id
        ORDER BY "pageViews" DESC, p.id
        LIMIT 10
      `,
      prisma.$queryRaw<TrafficBreakdown[]>`
        WITH counts AS (
          SELECT item.dimension, item.label, item.country, COUNT(*) AS sessions
          FROM site_visit_sessions s
          CROSS JOIN LATERAL (VALUES
            ('source', COALESCE(s.utm_source, s.referrer_host), NULL),
            ('campaign', CASE WHEN s.utm_campaign IS NOT NULL THEN
              concat_ws(' · ', s.utm_campaign, s.utm_source, s.utm_medium) END, NULL),
            ('entry', s.entry_path, NULL),
            ('device', s.device, NULL),
            ('browser', s.browser, NULL),
            ('os', s.os, NULL),
            ('country', s.country, NULL),
            ('region', s.region, s.country)
          ) AS item(dimension, label, country)
          WHERE ${sessionRange}
            AND (item.dimension <> 'campaign' OR item.label IS NOT NULL)
          GROUP BY item.dimension, item.label, item.country
        ), ranked AS (
          SELECT *, ROW_NUMBER() OVER (
            PARTITION BY dimension ORDER BY sessions DESC, label, country
          ) AS rank FROM counts
        )
        SELECT dimension, label, country, sessions
        FROM ranked WHERE rank <= 10
        ORDER BY dimension, rank
      `,
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );

  const totals = counts.find(({ day }) => day === null);
  const visitors = totals?.visitors ?? BigInt(0);
  const newVisitors = totals?.newVisitors ?? BigInt(0);
  const countsByDay = new Map(counts.map((row) => [row.day, row]));
  const days: TrafficDay[] = Array.from({ length: range }, (_, offset) => {
    const day = shanghaiDayKey(start.getTime() + offset * DAY_MS);
    const row = countsByDay.get(day);
    return {
      day,
      pageViews: row?.pageViews ?? BigInt(0),
      visitors: row?.visitors ?? BigInt(0),
    };
  });

  return {
    days,
    pageViews: totals?.pageViews ?? BigInt(0),
    visitors,
    newVisitors,
    returningVisitors: visitors - newVisitors,
    sessions,
    articles,
    breakdown,
  };
}

export type TrafficReport = Awaited<ReturnType<typeof getTrafficReport>>;

export function isTrafficVisitorId(id: string) {
  return /^(?:(?:account|github):[1-9]\d{0,18}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(
    id,
  );
}

export function getTrafficVisitor(id: string) {
  return prisma.siteVisitor.findUnique({
    where: { id },
    select: {
      id: true,
      username: true,
      firstSeenAt: true,
      lastSeenAt: true,
      pageViews: true,
      _count: { select: { sessions: true } },
      sessions: {
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
        take: RECENT_SESSIONS,
        include: {
          _count: { select: { pageViews: true } },
          pageViews: {
            orderBy: [{ viewedAt: "desc" }, { id: "asc" }],
            take: RECENT_PAGES,
            include: { post: { select: { title: true } } },
          },
        },
      },
    },
  });
}

export type TrafficVisitor = NonNullable<
  Awaited<ReturnType<typeof getTrafficVisitor>>
>;
