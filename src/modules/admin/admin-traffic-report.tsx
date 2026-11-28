import Link from "next/link";

import { Panel } from "@/components/ui/panel";
import {
  trafficCountry,
  trafficDevice,
  trafficDuration,
  trafficNumber,
} from "@/modules/admin/admin-traffic-format";
import type {
  TrafficDimension,
  TrafficRange,
  TrafficReport,
} from "@/services/traffic-report";

const breakdownTitles: Record<TrafficDimension, string> = {
  source: "流量来源",
  campaign: "UTM 活动",
  entry: "入口页面",
  device: "设备",
  browser: "浏览器",
  os: "操作系统",
  country: "国家或地区",
  region: "省份或州",
};

const percentFormat = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  maximumFractionDigits: 1,
});

function breakdownLabel({
  dimension,
  label,
  country,
}: TrafficReport["breakdown"][number]) {
  if (dimension === "source") return label ?? "直接访问或来源未知";
  if (dimension === "device" && label) return trafficDevice(label);
  if (dimension === "country") return trafficCountry(label) ?? "未知";
  if (dimension === "region") {
    return [trafficCountry(country), label ?? "未知"]
      .filter(Boolean)
      .join(" · ");
  }
  return label ?? "未知";
}

function TrafficTrend({ days }: { days: TrafficReport["days"] }) {
  const peak = Math.max(1, ...days.map(({ pageViews }) => Number(pageViews)));

  return (
    <figure className="mt-6">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-600">
        <span className="font-semibold text-slate-900">每日趋势</span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-sm bg-emerald-700"
          />
          浏览量（PV）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-sm bg-sky-500" />
          独立访客（UV）
        </span>
      </figcaption>

      <div
        aria-hidden="true"
        className="mt-3 grid auto-cols-fr grid-flow-col gap-px pb-5"
      >
        {days.map(({ day, pageViews, visitors }, index) => {
          const last = index === days.length - 1;
          const showDate = days.length === 7 || index % 5 === 0 || last;
          const datePosition =
            index === 0
              ? "left-0"
              : last
                ? "right-0"
                : "left-1/2 -translate-x-1/2";

          return (
            <div
              key={day}
              className="relative min-w-0"
              title={`${day} · PV ${trafficNumber.format(pageViews)} · UV ${trafficNumber.format(visitors)}`}
            >
              <div className="flex h-28 items-end justify-center gap-px border-b border-slate-300 bg-slate-50">
                <span
                  className="w-[35%] max-w-3 rounded-t-sm bg-emerald-700"
                  style={{
                    height: `${(Number(pageViews) / peak) * 100}%`,
                    minHeight: pageViews ? 1 : 0,
                  }}
                />
                <span
                  className="w-[35%] max-w-3 rounded-t-sm bg-sky-500"
                  style={{
                    height: `${(Number(visitors) / peak) * 100}%`,
                    minHeight: visitors ? 1 : 0,
                  }}
                />
              </div>
              {showDate && (
                <time
                  dateTime={day}
                  className={`absolute top-full mt-1 text-[0.625rem] whitespace-nowrap text-slate-600 tabular-nums sm:text-xs ${datePosition}`}
                >
                  {day.slice(5)}
                </time>
              )}
            </div>
          );
        })}
      </div>

      <details className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">
        <summary className="cursor-pointer font-medium">查看每日数据</summary>
        <table
          className="mt-2 w-full text-left tabular-nums"
          aria-label="每日访问数据"
        >
          <thead className="border-b border-slate-200">
            <tr>
              <th scope="col" className="py-2">
                日期
              </th>
              <th scope="col" className="py-2 text-right">
                浏览量
              </th>
              <th scope="col" className="py-2 text-right">
                独立访客
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {days.map(({ day, pageViews, visitors }) => (
              <tr key={day}>
                <td className="py-2">
                  <time dateTime={day}>{day}</time>
                </td>
                <td className="py-2 text-right">
                  {trafficNumber.format(pageViews)}
                </td>
                <td className="py-2 text-right">
                  {trafficNumber.format(visitors)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

export function AdminTrafficReport({
  range,
  report,
}: {
  range: TrafficRange;
  report: TrafficReport | null;
}) {
  const total = Number(report?.visitors || 1);
  const metrics = report
    ? [
        { label: "浏览量（PV）", value: report.pageViews },
        { label: "独立访客（UV）", value: report.visitors },
        { label: "访问会话", value: report.sessions },
        {
          label: "新访客",
          value: report.newVisitors,
          share: Number(report.newVisitors) / total,
        },
        {
          label: "回访访客",
          value: report.returningVisitors,
          share: Number(report.returningVisitors) / total,
        },
      ]
    : [];

  return (
    <div id="traffic-report" className="scroll-mt-6 space-y-6">
      <Panel
        title="访问趋势"
        description="按北京时间自然日统计，包含今天。独立访客在所选时段内去重。"
      >
        <nav aria-label="访问统计时段" className="mb-4 flex flex-wrap gap-2">
          {([7, 30] as const).map((option) => (
            <Link
              key={option}
              href={`/admin?range=${option}#traffic-report`}
              prefetch={false}
              aria-current={range === option ? "page" : undefined}
              className={
                range === option
                  ? "rounded-full bg-emerald-800 px-3 py-1.5 text-sm font-medium text-white"
                  : "rounded-full bg-slate-100 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-emerald-50"
              }
            >
              最近 {option} 天
            </Link>
          ))}
        </nav>

        {report ? (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
              {metrics.map(({ label, value, share }) => (
                <div key={label} className="rounded-2xl bg-slate-50 px-4 py-3">
                  <dt className="text-sm text-slate-600">{label}</dt>
                  <dd className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
                    {trafficNumber.format(value)}
                    {share !== undefined && (
                      <span className="block text-xs font-medium text-slate-600">
                        占比 {percentFormat.format(share)}
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <TrafficTrend days={report.days} />
          </>
        ) : (
          <p className="text-sm text-slate-500">详细访问统计暂不可用。</p>
        )}
      </Panel>

      {report && (
        <>
          <Panel
            title="热门文章"
            description="按浏览量排序。停留时间取实测记录的平均值，读完率按滚动至底部的浏览次数计算。"
          >
            {report.articles.length ? (
              <div className="w-0 min-w-full overflow-x-auto">
                <table
                  aria-label="热门文章"
                  className="w-full min-w-[30rem] text-left text-sm text-slate-600"
                >
                  <thead className="border-b border-slate-200">
                    <tr>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        文章
                      </th>
                      <th
                        scope="col"
                        className="py-2 pr-4 text-right font-medium"
                      >
                        浏览量
                      </th>
                      <th
                        scope="col"
                        className="py-2 pr-4 text-right font-medium"
                      >
                        入口会话
                      </th>
                      <th
                        scope="col"
                        className="py-2 pr-4 text-right font-medium"
                      >
                        平均停留
                      </th>
                      <th scope="col" className="py-2 text-right font-medium">
                        读完率
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {report.articles.map((article) => (
                      <tr key={article.slug}>
                        <th
                          scope="row"
                          className="max-w-xs py-2.5 pr-4 text-left font-medium break-words text-slate-900"
                        >
                          {article.title}
                        </th>
                        <td className="py-2.5 pr-4 text-right">
                          {trafficNumber.format(article.pageViews)}
                        </td>
                        <td className="py-2.5 pr-4 text-right">
                          {trafficNumber.format(article.entrances)}
                        </td>
                        <td className="py-2.5 pr-4 text-right whitespace-nowrap">
                          {trafficDuration(article.averageSeconds)}
                        </td>
                        <td className="py-2.5 text-right">
                          {percentFormat.format(
                            article.completionPercent / 100,
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-500">
                所选时段暂无文章浏览记录。
              </p>
            )}
          </Panel>

          <Panel
            title="会话分布"
            description="按所选时段内开始的会话计数，各项列出前 10 名。流量来源优先使用 UTM 来源。"
          >
            <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
              {(Object.keys(breakdownTitles) as TrafficDimension[]).map(
                (dimension) => {
                  const rows = report.breakdown.filter(
                    (row) => row.dimension === dimension,
                  );
                  return (
                    <section
                      key={dimension}
                      className="min-w-0 rounded-2xl bg-slate-50 p-4"
                    >
                      <h3 className="text-sm font-semibold text-slate-900">
                        {breakdownTitles[dimension]}
                      </h3>
                      {rows.length ? (
                        <dl className="mt-2 divide-y divide-slate-200 text-sm text-slate-600">
                          {rows.map((row) => (
                            <div
                              key={JSON.stringify([row.label, row.country])}
                              className="flex justify-between gap-3 py-2"
                            >
                              <dt className="break-all">
                                {breakdownLabel(row)}
                              </dt>
                              <dd className="shrink-0 font-medium text-slate-900 tabular-nums">
                                {trafficNumber.format(row.sessions)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="mt-2 text-sm text-slate-500">
                          暂无记录。
                        </p>
                      )}
                    </section>
                  );
                },
              )}
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
