import Link from "next/link";

import { AdminShell } from "@/components/admin/admin-shell";
import { Pagination } from "@/components/ui/pagination";
import { Panel } from "@/components/ui/panel";
import { requireAdmin } from "@/lib/auth/session";
import { trafficNumber } from "@/modules/admin/admin-traffic-format";
import { AdminVisitorTable } from "@/modules/admin/admin-traffic-panel";
import { listSiteVisitors } from "@/services/visit-service";

export default async function AdminVisitorsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  await requireAdmin();
  const { page: requestedPage } = await searchParams;
  const records = await listSiteVisitors(
    typeof requestedPage === "string" ? Number(requestedPage) : 1,
  );

  return (
    <AdminShell
      title="全部访客"
      description="按最近访问时间排序，点击访客查看访问详情。"
    >
      <Link
        href="/admin#recent-visitors"
        className="text-sm font-medium text-emerald-800 underline-offset-4 hover:underline"
      >
        返回访问统计
      </Link>
      <Panel
        title="访客列表"
        description={`共 ${trafficNumber.format(records.total)} 位访客`}
      >
        <AdminVisitorTable label="全部访客" visitors={records.visitors} />
        <Pagination
          basePath="/admin/visitors"
          currentPage={records.page}
          totalPages={records.totalPages}
        />
      </Panel>
    </AdminShell>
  );
}
