import { AdminOverviewPage } from "@/modules/admin/admin-overview-page";
import { requireAdmin } from "@/lib/auth/session";
import { getAdminOverview } from "@/services/admin-service";
import { getSiteTraffic } from "@/services/visit-service";

export default async function AdminPage() {
  await requireAdmin();

  const [overview, traffic] = await Promise.all([
    getAdminOverview(),
    getSiteTraffic().catch((error) => {
      console.error("[visits] failed to load site traffic:", error);
      return null;
    }),
  ]);

  return <AdminOverviewPage overview={overview} traffic={traffic} />;
}
