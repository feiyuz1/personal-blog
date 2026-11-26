import { getMascotFeatureConfig } from "../core/config";
import { getMascotCostConfig } from "../core/cost";
import { getMascotLimits } from "../core/limits";
import { mascotJsonError } from "./http";
import { getMascotQuotaSnapshot, MascotQuotaStoreError } from "./usage-store";
import { attachMascotVisitorCookie, resolveMascotVisitor } from "./visitor";

export async function handleMascotQuotaRequest(request: Request) {
  const features = getMascotFeatureConfig();
  if (!features.enabled) {
    return mascotJsonError(404, "MASCOT_DISABLED", "看板娘功能暂未开放。");
  }

  const visitor = resolveMascotVisitor(request);
  try {
    const snapshot = await getMascotQuotaSnapshot({
      visitorIdentity: visitor.id,
      limits: getMascotLimits(),
      cost: getMascotCostConfig(),
    });

    const response = Response.json(
      {
        enabled: true,
        ...snapshot,
      },
      {
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
    return attachMascotVisitorCookie(response, visitor);
  } catch (error) {
    if (error instanceof MascotQuotaStoreError) {
      return mascotJsonError(
        503,
        "QUOTA_UNAVAILABLE",
        "额度服务暂时不可用，请稍后再试。",
      );
    }
    throw error;
  }
}
