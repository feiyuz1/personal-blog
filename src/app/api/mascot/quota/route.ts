import { handleMascotQuotaRequest } from "@/features/mascot/server/quota-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleMascotQuotaRequest(request);
}
