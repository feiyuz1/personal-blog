import { AdminOverviewPage } from "@/modules/admin/admin-overview-page";
import { requireAdmin } from "@/lib/auth/session";
import { getAdminOverview } from "@/services/admin-service";
import { getTrafficReport, trafficRange } from "@/services/traffic-report";
import { getSiteTraffic } from "@/services/visit-service";

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string | string[] }>;
}) {
  await requireAdmin();
  const range = trafficRange((await searchParams).range);

  const [overview, traffic, report] = await Promise.all([
    getAdminOverview(),
    getSiteTraffic().catch((error) => {
      console.error("[visits] failed to load site traffic:", error);
      return null;
    }),
    getTrafficReport(range).catch((error) => {
      console.error("[visits] failed to load traffic report:", error);
      return null;
    }),
  ]);

  return (
    <AdminOverviewPage
      overview={overview}
      traffic={traffic}
      range={range}
      report={report}
    />
  );
}
