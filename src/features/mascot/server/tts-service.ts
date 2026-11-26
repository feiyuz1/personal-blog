import { ZodError } from "zod";

import { verifySameOrigin } from "@/lib/request-origin";

import {
  getMascotFeatureConfig,
  getMascotTTSConfig,
  MascotConfigurationError,
} from "../core/config";
import { getMascotCostConfig } from "../core/cost";
import { getMascotLimits } from "../core/limits";
import { getMascotName } from "../core/identity";
import {
  createTTSRequestSchema,
  MASCOT_TTS_MAX_BODY_BYTES,
  readJsonBody,
  RequestBodyError,
} from "../core/validation";
import { createMascotTTSProvider } from "../tts";
import { mascotJsonError } from "./http";
import { mascotUsageLimiter } from "./usage-limiter";
import {
  markUsageReservationUnknown,
  releaseUsageReservation,
  reserveTtsUsage,
  settleTtsUsage,
  MascotQuotaStoreError,
} from "./usage-store";
import {
  attachMascotVisitorCookie,
  getMascotClientIp,
  identityForIp,
  resolveMascotVisitor,
} from "./visitor";

const QUOTA_UNAVAILABLE_MESSAGE = "额度服务暂时不可用，请稍后再试。";

export async function handleMascotTTSRequest(request: Request) {
  const features = getMascotFeatureConfig();
  const mascotName = getMascotName();
  if (!features.enabled || !features.ttsEnabled) {
    return mascotJsonError(
      503,
      "TTS_DISABLED",
      `${mascotName}的语音功能暂未开放。`,
    );
  }
  if (!verifySameOrigin(request)) {
    return mascotJsonError(403, "INVALID_ORIGIN", "请求来源校验失败。");
  }

  const limits = getMascotLimits();
  const cost = getMascotCostConfig();
  let reservation: { requestId: string; remainingChars: number } | undefined;
  let upstreamInvoked = false;

  try {
    const body = await readJsonBody(request, MASCOT_TTS_MAX_BODY_BYTES);
    const input = createTTSRequestSchema(limits).parse(body);
    const provider = createMascotTTSProvider();
    const ttsConfig = getMascotTTSConfig();
    const currentVisitor = resolveMascotVisitor(request);
    const ipIdentity = identityForIp(getMascotClientIp(request));

    const memoryDecision = mascotUsageLimiter.consumeTts(
      currentVisitor.id,
      ipIdentity,
      limits,
    );
    if (!memoryDecision.allowed) {
      const response = mascotJsonError(
        429,
        "minute",
        "语音请求太频繁啦，请稍后再试。",
        { "Retry-After": String(memoryDecision.retryAfterSeconds) },
      );
      return attachMascotVisitorCookie(response, currentVisitor);
    }

    let reserveResult: Awaited<ReturnType<typeof reserveTtsUsage>> | undefined;
    try {
      reserveResult = await reserveTtsUsage({
        visitorIdentity: currentVisitor.id,
        ipIdentity,
        chars: input.text.length,
        model: ttsConfig.model,
        limits,
        cost,
      });
    } catch (error) {
      if (error instanceof MascotQuotaStoreError) {
        const response = mascotJsonError(
          503,
          "QUOTA_UNAVAILABLE",
          QUOTA_UNAVAILABLE_MESSAGE,
        );
        return attachMascotVisitorCookie(response, currentVisitor);
      }
      throw error;
    }

    if (!reserveResult) {
      const response = mascotJsonError(
        503,
        "QUOTA_UNAVAILABLE",
        QUOTA_UNAVAILABLE_MESSAGE,
      );
      return attachMascotVisitorCookie(response, currentVisitor);
    }

    if (!reserveResult.allowed) {
      const headers: Record<string, string> = {
        "Retry-After": String(reserveResult.retryAfterSeconds),
      };
      if (reserveResult.reason === "tts-daily") {
        headers["X-Mascot-TTS-Remaining-Chars"] = "0";
      }
      const message =
        reserveResult.reason === "budget"
          ? `小羽的语音额度已经用完啦，文字聊天仍然可以继续。`
          : "今天的语音额度已经用完了，文字聊天仍然可以继续。";
      const response = mascotJsonError(
        429,
        reserveResult.reason,
        message,
        headers,
      );
      return attachMascotVisitorCookie(response, currentVisitor);
    }

    const usageReservation = reserveResult;
    reservation = {
      requestId: usageReservation.requestId,
      remainingChars: usageReservation.remainingChars,
    };

    // TTS 的输入文本在请求前就已确定，Provider 一旦被调用即可能计费。
    upstreamInvoked = true;
    const audio = await provider.synthesize({
      text: input.text,
      abortSignal: request.signal,
    });

    await settleTtsUsage(usageReservation.requestId, input.text.length).catch(
      (error) => console.error("[mascot] tts usage settlement failed:", error),
    );

    const headers = new Headers({
      "Content-Type": audio.contentType,
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
      "X-Mascot-TTS-Remaining-Chars": String(usageReservation.remainingChars),
      "X-Mascot-Quota-Reset": usageReservation.resetAt,
    });
    if (audio.contentLength !== undefined) {
      headers.set("Content-Length", String(audio.contentLength));
    }
    const response = new Response(audio.body, { headers });
    return attachMascotVisitorCookie(response, currentVisitor);
  } catch (error) {
    if (reservation) {
      const requestId = reservation.requestId;
      if (upstreamInvoked) {
        void markUsageReservationUnknown(requestId).catch((settleError) =>
          console.error("[mascot] tts usage unknown mark failed:", settleError),
        );
      } else {
        void releaseUsageReservation(requestId).catch((refundError) =>
          console.error("[mascot] tts usage refund failed:", refundError),
        );
      }
    }

    if (error instanceof MascotConfigurationError) {
      return mascotJsonError(
        503,
        error.code,
        `${mascotName}的语音服务还没有配置好，文字回答不受影响。`,
      );
    }
    if (error instanceof MascotQuotaStoreError) {
      return mascotJsonError(
        503,
        "QUOTA_UNAVAILABLE",
        QUOTA_UNAVAILABLE_MESSAGE,
      );
    }
    if (error instanceof RequestBodyError) {
      return mascotJsonError(
        error.code === "BODY_TOO_LARGE" ? 413 : 400,
        error.code,
        error.code === "BODY_TOO_LARGE"
          ? "语音请求太大了。"
          : "语音请求格式不正确。",
      );
    }
    if (error instanceof ZodError) {
      return mascotJsonError(400, "INVALID_INPUT", "朗读文本不符合要求。");
    }

    console.error("Mascot TTS synthesis failed.");
    return mascotJsonError(
      502,
      "TTS_REQUEST_FAILED",
      "语音暂时没有合成成功，文字回答不受影响。",
    );
  }
}
