import { Panel } from "@/components/ui/panel";
import type { SiteTraffic } from "@/services/visit-service";

const numberFormat = new Intl.NumberFormat("zh-CN");
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

export function AdminTrafficPanel({
  traffic,
}: {
  traffic: SiteTraffic | null;
}) {
  if (!traffic) {
    return (
      <Panel title="访问统计">
        <p className="text-sm text-slate-500">访问统计暂不可用。</p>
      </Panel>
    );
  }

  const metrics = [
    { label: "全站浏览量", value: traffic.pageViews },
    { label: "独立访客", value: traffic.visitors },
    { label: "匿名访客", value: traffic.anonymousVisitors },
    { label: "已登录访客", value: traffic.signedInVisitors },
  ];

  return (
    <Panel
      title="访问统计"
      description="匿名访客按浏览器去重，已登录访客按账号去重。"
    >
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(({ label, value }) => (
          <div key={label} className="rounded-2xl bg-slate-50 px-4 py-3">
            <dt className="text-sm text-slate-600">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
              {numberFormat.format(value)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-6">
        <h3 className="text-sm font-semibold text-slate-900">近期访客</h3>
        {traffic.recentVisitors.length ? (
          <div className="mt-2 overflow-x-auto">
            <table
              className="w-full text-left text-sm text-slate-600"
              aria-label="近期访客"
            >
              <thead className="border-b border-slate-200">
                <tr>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    访客
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    身份
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    浏览次数
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    最近访问
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {traffic.recentVisitors.map((visitor) => (
                  <tr key={visitor.id}>
                    <td className="py-2.5 pr-4 text-slate-900">
                      {visitor.username ?? `访客 ${visitor.id.slice(0, 8)}`}
                    </td>
                    <td className="py-2.5 pr-4">
                      {visitor.username ? "已登录" : "匿名"}
                    </td>
                    <td className="py-2.5 pr-4 tabular-nums">
                      {numberFormat.format(visitor.pageViews)}
                    </td>
                    <td className="py-2.5 whitespace-nowrap">
                      <time dateTime={visitor.lastSeenAt.toISOString()}>
                        {dateFormat.format(visitor.lastSeenAt)}
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-500">暂无访问记录。</p>
        )}
      </div>
    </Panel>
  );
}
