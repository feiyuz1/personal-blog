import { ZodError } from "zod";

import { verifySameOrigin } from "@/lib/request-origin";

import { createMascotAIProvider } from "../ai";
import {
  getMascotAIConfig,
  getMascotFeatureConfig,
  MascotConfigurationError,
} from "../core/config";
import { getMascotCostConfig } from "../core/cost";
import { getMascotLimits } from "../core/limits";
import { getMascotName } from "../core/identity";
import { buildMascotPrompt } from "../core/prompt";
import { estimatePromptTokens } from "../core/tokens";
import type { MascotTokenUsage } from "../core/types";
import {
  MASCOT_MAX_BODY_BYTES,
  parseChatInput,
  readJsonBody,
  RequestBodyError,
} from "../core/validation";
import { createMascotServerDependencies } from "./dependencies";
import { createServerHostContext } from "./host-context";
import { mascotJsonError } from "./http";
import { mascotUsageLimiter } from "./usage-limiter";
import {
  markUsageReservationUnknown,
  releaseUsageReservation,
  reserveChatUsage,
  settleChatUsage,
  MascotQuotaStoreError,
  type MascotChatUsageReservation,
} from "./usage-store";
import {
  attachMascotVisitorCookie,
  getMascotClientIp,
  identityForIp,
  resolveMascotVisitor,
} from "./visitor";

const AI_ERROR_MESSAGE = "唔，好像没接上信号……稍后再找我试试吧。";
const QUOTA_UNAVAILABLE_MESSAGE = "额度服务暂时不可用，请稍后再试。";

function quotaMessage(
  reason: "visitor-daily" | "ip-daily" | "budget",
  mascotName: string,
) {
  if (reason === "budget") {
    return `小羽的 AI 额度已经用完啦，晚点再来找${mascotName}吧。`;
  }
  if (reason === "ip-daily") {
    return "今天这个网络下聊得有点多啦，明天再来找我吧。";
  }
  return `今天聊得有点多啦，明天再来找${mascotName}吧。`;
}

function applyQuotaHeaders(
  response: Response,
  reservation: MascotChatUsageReservation,
) {
  response.headers.set(
    "X-Mascot-Quota-Remaining",
    String(reservation.remainingChats),
  );
  response.headers.set("X-Mascot-Quota-Reset", reservation.resetAt);
  return response;
}

export async function handleMascotChatRequest(request: Request) {
  const features = getMascotFeatureConfig();
  const mascotName = getMascotName();
  if (!features.enabled || !features.aiEnabled) {
    return mascotJsonError(
      503,
      "AI_DISABLED",
      `${mascotName}的聊天功能暂未开放。`,
    );
  }
  if (!verifySameOrigin(request)) {
    return mascotJsonError(403, "INVALID_ORIGIN", "请求来源校验失败。");
  }

  const limits = getMascotLimits();
  const cost = getMascotCostConfig();
  let leaseHeld = false;
  let leaseId: string | undefined;
  let reservation: MascotChatUsageReservation | undefined;
  let upstreamInvoked = false;
  let lastUsage: MascotTokenUsage | undefined;
  let finalized = false;

  const releaseLease = () => {
    if (!leaseHeld || !leaseId) return;
    leaseHeld = false;
    mascotUsageLimiter.releaseChat(leaseId);
    leaseId = undefined;
  };

  const finalizeUsage = (outcome: "complete" | "abort" | "error") => {
    if (finalized) return;
    finalized = true;
    releaseLease();
    if (!reservation) return;

    const requestId = reservation.requestId;
    const usage = lastUsage;
    if (
      usage &&
      usage.inputTokens !== undefined &&
      usage.outputTokens !== undefined
    ) {
      void settleChatUsage(requestId, {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      }).catch((error) =>
        console.error("[mascot] chat usage settlement failed:", error),
      );
      return;
    }

    if (outcome === "complete") {
      console.warn(
        "[mascot] provider completed without usage data; " +
          "reservation kept as UNKNOWN. Check that the provider returns usage.",
      );
    }
    // 上游可能已计费但拿不到准确用量：不退款，保留预算预留。
    void markUsageReservationUnknown(requestId).catch((error) =>
      console.error("[mascot] chat usage unknown mark failed:", error),
    );
  };

  try {
    const body = await readJsonBody(request, MASCOT_MAX_BODY_BYTES);
    const input = parseChatInput(body, limits);
    const aiProvider = createMascotAIProvider();
    const aiConfig = getMascotAIConfig();
    const currentVisitor = resolveMascotVisitor(request);
    const ipIdentity = identityForIp(getMascotClientIp(request));

    const memoryDecision = mascotUsageLimiter.beginChat(
      currentVisitor.id,
      ipIdentity,
      limits,
    );
    if (!memoryDecision.allowed) {
      const message =
        memoryDecision.reason === "concurrent"
          ? "上一条回答还在生成，请稍等一下。"
          : "消息发送得太快啦，稍等一会儿再试。";
      const response = mascotJsonError(429, memoryDecision.reason, message, {
        "Retry-After": String(memoryDecision.retryAfterSeconds),
      });
      return attachMascotVisitorCookie(response, currentVisitor);
    }
    leaseId = memoryDecision.lease.id;
    leaseHeld = true;

    const dependencies = createMascotServerDependencies();
    const [memories, knowledgeContext] = await Promise.all([
      features.memoryEnabled
        ? dependencies.memory.getMemories(currentVisitor.id)
        : Promise.resolve([]),
      features.ragEnabled
        ? dependencies.knowledge.retrieve({
            query: input.message,
            articleId: input.page?.articleId,
            limit: 4,
          })
        : Promise.resolve([]),
    ]);
    const prompt = buildMascotPrompt({
      hostContext: createServerHostContext(input.page),
      history: input.history,
      message: input.message,
      memories,
      knowledgeContext,
    });

    const estimatedInputTokens = estimatePromptTokens(
      prompt.system,
      prompt.messages,
    );
    if (estimatedInputTokens > limits.maxInputTokens) {
      releaseLease();
      const response = mascotJsonError(
        400,
        "INPUT_TOO_LONG",
        "消息和上下文太长了，请精简后再试。",
      );
      return attachMascotVisitorCookie(response, currentVisitor);
    }

    let reserveResult: Awaited<ReturnType<typeof reserveChatUsage>> | undefined;
    try {
      reserveResult = await reserveChatUsage({
        visitorIdentity: currentVisitor.id,
        ipIdentity,
        model: aiConfig.model,
        limits,
        cost,
      });
    } catch (error) {
      if (error instanceof MascotQuotaStoreError) {
        releaseLease();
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
      releaseLease();
      const response = mascotJsonError(
        503,
        "QUOTA_UNAVAILABLE",
        QUOTA_UNAVAILABLE_MESSAGE,
      );
      return attachMascotVisitorCookie(response, currentVisitor);
    }

    if (!reserveResult.allowed) {
      releaseLease();
      const headers: Record<string, string> = {
        "Retry-After": String(reserveResult.retryAfterSeconds),
      };
      if (reserveResult.reason === "visitor-daily") {
        headers["X-Mascot-Quota-Remaining"] = "0";
      }
      const response = mascotJsonError(
        429,
        reserveResult.reason,
        quotaMessage(reserveResult.reason, mascotName),
        headers,
      );
      return attachMascotVisitorCookie(response, currentVisitor);
    }
    const usageReservation = reserveResult.reservation;
    reservation = usageReservation;

    // 从这里开始，上游可能已经接收请求；失败时保守标记为 unknown，不退款。
    upstreamInvoked = true;
    const response = await aiProvider.streamChat({
      ...prompt,
      maxOutputTokens: limits.maxOutputTokens,
      abortSignal: request.signal,
      onUsage: (usage) => {
        lastUsage = usage;
      },
      onComplete: () => finalizeUsage("complete"),
      onAbort: () => finalizeUsage("abort"),
      onError: () => finalizeUsage("error"),
    });
    if (response.status >= 400) {
      // Provider 在建立流之前就返回了错误，不再等待流回调。
      finalizeUsage("error");
    }

    response.headers.set(
      "X-Mascot-Conversation-Id",
      input.conversationId ?? crypto.randomUUID(),
    );
    applyQuotaHeaders(response, usageReservation);
    return attachMascotVisitorCookie(response, currentVisitor);
  } catch (error) {
    releaseLease();

    if (reservation) {
      const requestId = reservation.requestId;
      if (upstreamInvoked) {
        void markUsageReservationUnknown(requestId).catch((settleError) =>
          console.error(
            "[mascot] chat usage unknown mark failed:",
            settleError,
          ),
        );
      } else {
        void releaseUsageReservation(requestId).catch((refundError) =>
          console.error("[mascot] chat usage refund failed:", refundError),
        );
      }
    }

    if (error instanceof MascotConfigurationError) {
      return mascotJsonError(
        503,
        error.code,
        `${mascotName}还没有连接好 AI 服务，请稍后再试。`,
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
          ? "消息请求太大了。"
          : "消息格式不正确。",
      );
    }
    if (error instanceof ZodError) {
      return mascotJsonError(
        400,
        "INVALID_INPUT",
        "消息内容或上下文不符合要求。",
      );
    }

    console.error("Mascot chat request failed.");
    return mascotJsonError(502, "AI_REQUEST_FAILED", AI_ERROR_MESSAGE);
  }
}
