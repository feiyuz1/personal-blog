import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "@/components/admin/admin-shell";
import { Panel } from "@/components/ui/panel";
import { requireAdmin } from "@/lib/auth/session";
import {
  trafficCountry,
  trafficDate,
  trafficDevice,
  trafficDuration,
  trafficIdentity,
  trafficNumber,
} from "@/modules/admin/admin-traffic-format";
import {
  getTrafficVisitor,
  isTrafficVisitorId,
  type TrafficVisitor,
} from "@/services/traffic-report";

function VisitTime({ value }: { value: Date }) {
  return (
    <time dateTime={value.toISOString()}>{trafficDate.format(value)}</time>
  );
}

function VisitorSession({
  session,
}: {
  session: TrafficVisitor["sessions"][number];
}) {
  const facts = [
    { label: "入口页面", value: session.entryPath },
    { label: "引荐域名", value: session.referrerHost },
    { label: "UTM 来源", value: session.utmSource },
    { label: "UTM 媒介", value: session.utmMedium },
    { label: "UTM 活动", value: session.utmCampaign },
    { label: "设备", value: trafficDevice(session.device) },
    { label: "浏览器", value: session.browser },
    { label: "操作系统", value: session.os },
    { label: "国家或地区", value: trafficCountry(session.country) },
    { label: "省份或州", value: session.region },
  ];

  return (
    <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-900">
          <VisitTime value={session.startedAt} />
        </h3>
        <p className="text-sm text-slate-600">
          浏览 {trafficNumber.format(session._count.pageViews)} 次
        </p>
      </div>
      <p className="mt-1 text-sm text-slate-600">
        最后浏览 <VisitTime value={session.lastSeenAt} />
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 xl:grid-cols-5">
        {facts.map(({ label, value }) => (
          <div key={label} className="min-w-0">
            <dt className="text-slate-600">{label}</dt>
            <dd className="mt-1 font-medium break-all text-slate-900">
              {value ?? "—"}
            </dd>
          </div>
        ))}
      </dl>

      {session.pageViews.length ? (
        <div className="mt-4 w-0 min-w-full overflow-x-auto">
          <table
            aria-label="会话内浏览记录"
            className="w-full min-w-[27rem] text-left text-sm text-slate-600"
          >
            <thead className="border-b border-slate-200">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">
                  页面
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  访问时间
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  停留
                </th>
                <th scope="col" className="py-2 font-medium">
                  滚动深度
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {session.pageViews.map((view) => (
                <tr key={view.id}>
                  <td className="max-w-xs py-2 pr-3 break-all">
                    {view.post && (
                      <span className="block font-medium text-slate-900">
                        {view.post.title}
                      </span>
                    )}
                    <span>{view.path}</span>
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <VisitTime value={view.viewedAt} />
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {trafficDuration(view.visibleSeconds)}
                  </td>
                  <td className="py-2">
                    {view.post || view.maxScrollPercent > 0
                      ? `${view.maxScrollPercent}%`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {session._count.pageViews > session.pageViews.length && (
            <p className="mt-2 text-sm text-slate-500">
              仅显示最近 {session.pageViews.length} 条浏览记录。
            </p>
          )}
        </div>
      ) : (
        <p className="mt-4 text-sm text-slate-500">暂无浏览记录。</p>
      )}
    </section>
  );
}

export default async function AdminVisitorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();

  const { id } = await params;
  if (!isTrafficVisitorId(id)) notFound();
  const visitor = await getTrafficVisitor(id);
  if (!visitor) notFound();

  const { name, kind } = trafficIdentity(visitor);

  return (
    <AdminShell title="访客详情" description={`${name} · ${kind}`}>
      <Link
        href="/admin/visitors"
        className="inline-flex text-sm font-medium text-emerald-800 underline-offset-4 hover:underline"
      >
        返回访客列表
      </Link>

      <Panel title="访客概况">
        <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <div className="rounded-2xl bg-slate-50 px-4 py-3">
            <dt className="text-sm text-slate-600">首次访问</dt>
            <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
              {visitor.firstSeenAt ? (
                <VisitTime value={visitor.firstSeenAt} />
              ) : (
                "无首次访问记录"
              )}
            </dd>
          </div>
          <div className="rounded-2xl bg-slate-50 px-4 py-3">
            <dt className="text-sm text-slate-600">最近访问</dt>
            <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
              <VisitTime value={visitor.lastSeenAt} />
            </dd>
          </div>
          <div className="rounded-2xl bg-slate-50 px-4 py-3">
            <dt className="text-sm text-slate-600">累计会话</dt>
            <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
              {trafficNumber.format(visitor._count.sessions)}
            </dd>
          </div>
          <div className="rounded-2xl bg-slate-50 px-4 py-3">
            <dt className="text-sm text-slate-600">累计浏览量</dt>
            <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
              {trafficNumber.format(visitor.pageViews)}
            </dd>
          </div>
        </dl>
      </Panel>

      <Panel title="近期会话" description="使用北京时间，按最近浏览排序。">
        {visitor.sessions.length ? (
          <div className="space-y-4">
            {visitor.sessions.map((session) => (
              <VisitorSession key={session.id} session={session} />
            ))}
            {visitor._count.sessions > visitor.sessions.length && (
              <p className="text-sm text-slate-500">
                仅显示最近 {visitor.sessions.length} 个会话。
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-slate-500">暂无会话详情。</p>
        )}
      </Panel>
    </AdminShell>
  );
}
