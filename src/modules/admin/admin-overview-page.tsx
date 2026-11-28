import { AdminShell } from "@/components/admin/admin-shell";
import { Panel } from "@/components/ui/panel";
import { AdminTrafficPanel } from "@/modules/admin/admin-traffic-panel";
import { AdminTrafficReport } from "@/modules/admin/admin-traffic-report";
import type { TrafficRange, TrafficReport } from "@/services/traffic-report";
import type { SiteTraffic } from "@/services/visit-service";
import type { AdminOverview } from "@/types/content";

export function AdminOverviewPage({
  overview,
  traffic,
  range,
  report,
}: {
  overview: AdminOverview;
  traffic: SiteTraffic | null;
  range: TrafficRange;
  report: TrafficReport | null;
}) {
  return (
    <AdminShell title="后台概览" description="查看内容、访问统计和待审核评论。">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {overview.metrics.map((metric) => (
          <Panel key={metric.label} title={metric.label}>
            <p className="text-3xl font-semibold text-slate-900">
              {metric.value}
            </p>
            {metric.trend ? (
              <p className="mt-2 text-sm text-slate-500">{metric.trend}</p>
            ) : null}
          </Panel>
        ))}
      </div>

      <AdminTrafficPanel traffic={traffic} />
      <AdminTrafficReport range={range} report={report} />

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="快捷操作">
          <div className="space-y-4">
            {overview.quickActions.map((action) => (
              <a
                key={action.href}
                href={action.href}
                className="block rounded-2xl border border-black/5 bg-slate-50 p-4"
              >
                <p className="font-semibold text-slate-900">{action.label}</p>
                <p className="mt-1 text-sm leading-7 text-slate-600">
                  {action.description}
                </p>
              </a>
            ))}
          </div>
        </Panel>

        <Panel title="草稿文章">
          <div className="space-y-4">
            {overview.draftPosts.map((post) => (
              <div
                key={post.slug}
                className="rounded-2xl border border-black/5 bg-slate-50 p-4"
              >
                <p className="font-semibold text-slate-900">{post.title}</p>
                <p className="mt-2 text-sm leading-7 text-slate-600">
                  {post.summary}
                </p>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <Panel title="待审核评论">
        <div className="space-y-4">
          {overview.commentQueue.map((comment) => (
            <div
              key={comment.id}
              className="rounded-2xl border border-black/5 bg-slate-50 p-4"
            >
              <div className="flex items-center justify-between gap-4">
                <p className="font-semibold text-slate-900">
                  {comment.postTitle}
                </p>
                <span className="text-xs tracking-[0.2em] text-amber-700 uppercase">
                  {comment.status}
                </span>
              </div>
              <p className="mt-2 text-sm text-slate-600">{comment.author}</p>
              <p className="mt-2 text-sm leading-7 text-slate-700">
                {comment.excerpt}
              </p>
            </div>
          ))}
        </div>
      </Panel>
    </AdminShell>
  );
}
