import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

import {
  maxChatReservationMicros,
  microsForUnits,
  type MascotCostConfig,
} from "../core/cost";
import type { MascotLimits } from "../core/limits";
import {
  nextShanghaiMidnight,
  nextShanghaiMonthStart,
  resetAtIso,
  retryAfterSeconds,
  shanghaiDayKey,
  shanghaiMonthKey,
} from "../core/time";

type Tx = Prisma.TransactionClient;

type UsageChatRow = { chat_count: number };
type UsageTtsRow = { tts_chars: number };
type UsageSnapshotRow = { chat_count: number; tts_chars: number };
type BudgetRow = {
  budget_micros: bigint;
  actual_micros: bigint;
  reserved_micros: bigint;
};
type ReservationRow = {
  request_id: string;
  kind: "CHAT" | "TTS";
  day_key: string;
  month_key: string;
  visitor_identity: string;
  ip_identity: string;
  model: string;
  reserved_micros: bigint;
  input_price_micros_per_million: bigint;
  output_price_micros_per_million: bigint;
  tts_price_micros_per_million_chars: bigint;
  reserved_input_tokens: number;
  reserved_output_tokens: number;
  reserved_chars: number;
  status: string;
};

export type MascotChatDenialReason = "visitor-daily" | "ip-daily" | "budget";
export type MascotTtsDenialReason = "tts-daily" | "budget";
export type MascotQuotaDenialReason =
  | MascotChatDenialReason
  | MascotTtsDenialReason;

export type MascotChatUsageReservation = {
  requestId: string;
  remainingChats: number;
  resetAt: string;
};

export type MascotReserveChatResult =
  | { allowed: true; reservation: MascotChatUsageReservation }
  | {
      allowed: false;
      reason: MascotChatDenialReason;
      retryAfterSeconds: number;
    };

export type MascotReserveTtsResult =
  | {
      allowed: true;
      requestId: string;
      remainingChars: number;
      resetAt: string;
    }
  | {
      allowed: false;
      reason: MascotTtsDenialReason;
      retryAfterSeconds: number;
    };

export type MascotQuotaSnapshot = {
  remainingChats: number;
  dailyChatLimit: number;
  ttsRemainingChars: number;
  ttsDailyCharLimit: number;
  resetAt: string;
  budgetExhausted: boolean;
};

export class MascotQuotaStoreError extends Error {
  constructor() {
    super("Mascot quota store unavailable");
    this.name = "MascotQuotaStoreError";
  }
}

class ReservationDenied extends Error {
  constructor(
    readonly reason: MascotQuotaDenialReason,
    readonly retryAfterSeconds: number,
  ) {
    super(reason);
    this.name = "ReservationDenied";
  }
}

function denial<R extends MascotQuotaDenialReason>(
  result: ReservationDenied,
  expected: readonly R[],
): { allowed: false; reason: R; retryAfterSeconds: number } | null {
  if (!expected.includes(result.reason as R)) return null;
  return {
    allowed: false,
    reason: result.reason as R,
    retryAfterSeconds: result.retryAfterSeconds,
  };
}

const CHAT_DENIAL_REASONS = [
  "visitor-daily",
  "ip-daily",
  "budget",
] as const satisfies readonly MascotChatDenialReason[];

const TTS_DENIAL_REASONS = [
  "tts-daily",
  "budget",
] as const satisfies readonly MascotTtsDenialReason[];

async function reserveBudget(
  tx: Tx,
  periodType: "DAY" | "MONTH",
  periodKey: string,
  budgetMicros: bigint,
  costMicros: bigint,
  retryAfter: number,
) {
  if (budgetMicros <= BigInt(0)) return;

  await tx.$executeRaw`
    INSERT INTO mascot_budgets (
      period_type, period_key, budget_micros, actual_micros, reserved_micros, updated_at
    )
    VALUES (${periodType}::"MascotBudgetPeriod", ${periodKey}, ${budgetMicros}, 0, 0, NOW())
    ON CONFLICT (period_type, period_key) DO UPDATE
      SET budget_micros = EXCLUDED.budget_micros, updated_at = NOW()
  `;

  const rows = await tx.$queryRaw<BudgetRow[]>`
    SELECT budget_micros, actual_micros, reserved_micros
    FROM mascot_budgets
    WHERE period_type = ${periodType}::"MascotBudgetPeriod"
      AND period_key = ${periodKey}
    FOR UPDATE
  `;
  const row = rows[0];
  if (!row) throw new ReservationDenied("budget", retryAfter);

  if (
    row.actual_micros + row.reserved_micros + costMicros > row.budget_micros &&
    row.budget_micros > BigInt(0)
  ) {
    throw new ReservationDenied("budget", retryAfter);
  }

  await tx.$executeRaw`
    UPDATE mascot_budgets
    SET reserved_micros = reserved_micros + ${costMicros}, updated_at = NOW()
    WHERE period_type = ${periodType}::"MascotBudgetPeriod"
      AND period_key = ${periodKey}
  `;
}

async function releaseReservedBudget(
  tx: Tx,
  periodType: "DAY" | "MONTH",
  periodKey: string,
  amount: bigint,
) {
  if (amount <= BigInt(0)) return;
  await tx.$executeRaw`
    UPDATE mascot_budgets
    SET reserved_micros = GREATEST(reserved_micros - ${amount}, 0),
        updated_at = NOW()
    WHERE period_type = ${periodType}::"MascotBudgetPeriod"
      AND period_key = ${periodKey}
  `;
}

async function addActualBudget(
  tx: Tx,
  periodType: "DAY" | "MONTH",
  periodKey: string,
  amount: bigint,
) {
  if (amount <= BigInt(0)) return;
  await tx.$executeRaw`
    UPDATE mascot_budgets
    SET actual_micros = actual_micros + ${amount},
        updated_at = NOW()
    WHERE period_type = ${periodType}::"MascotBudgetPeriod"
      AND period_key = ${periodKey}
  `;
}

async function lockReservation(tx: Tx, requestId: string) {
  const rows = await tx.$queryRaw<ReservationRow[]>`
    SELECT
      request_id, kind, day_key, month_key, visitor_identity, ip_identity, model,
      reserved_micros, input_price_micros_per_million,
      output_price_micros_per_million, tts_price_micros_per_million_chars,
      reserved_input_tokens, reserved_output_tokens, reserved_chars, status
    FROM mascot_cost_reservations
    WHERE request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0];
}

export async function reserveChatUsage(input: {
  visitorIdentity: string;
  ipIdentity: string;
  model: string;
  limits: MascotLimits;
  cost: MascotCostConfig;
  now?: number;
}): Promise<MascotReserveChatResult> {
  const now = input.now ?? Date.now();
  const day = shanghaiDayKey(now);
  const month = shanghaiMonthKey(now);
  const dayReset = nextShanghaiMidnight(now);
  const monthReset = nextShanghaiMonthStart(now);
  const requestId = crypto.randomUUID();
  const reservedMicros = maxChatReservationMicros(input.limits, input.cost);

  try {
    const reservation = await prisma.$transaction(async (tx) => {
      // 锁顺序：预算行 → 用量行。结算/释放事务先锁预留记录，
      // 再锁预算行与用量行；预留事务不会锁已有预留记录，因此不会
      // 与结算事务形成 usage ↔ budget 的死锁环。
      await reserveBudget(
        tx,
        "DAY",
        day,
        input.cost.dailyBudgetMicros,
        reservedMicros,
        retryAfterSeconds(dayReset, now),
      );
      await reserveBudget(
        tx,
        "MONTH",
        month,
        input.cost.monthlyBudgetMicros,
        reservedMicros,
        retryAfterSeconds(monthReset, now),
      );

      const visitorRows = await tx.$queryRaw<UsageChatRow[]>`
        INSERT INTO mascot_usage (scope, identity, "day", chat_count, updated_at)
        VALUES ('VISITOR', ${input.visitorIdentity}, ${day}, 1, NOW())
        ON CONFLICT (scope, identity, "day") DO UPDATE
          SET chat_count = mascot_usage.chat_count + 1,
              updated_at = NOW()
          WHERE mascot_usage.chat_count < ${input.limits.dailyRequestLimit}
        RETURNING chat_count
      `;
      if (!visitorRows.length) {
        throw new ReservationDenied(
          "visitor-daily",
          retryAfterSeconds(dayReset, now),
        );
      }

      const ipRows = await tx.$queryRaw<UsageChatRow[]>`
        INSERT INTO mascot_usage (scope, identity, "day", chat_count, updated_at)
        VALUES ('IP', ${input.ipIdentity}, ${day}, 1, NOW())
        ON CONFLICT (scope, identity, "day") DO UPDATE
          SET chat_count = mascot_usage.chat_count + 1,
              updated_at = NOW()
          WHERE mascot_usage.chat_count < ${input.limits.ipDailyRequestLimit}
        RETURNING chat_count
      `;
      if (!ipRows.length) {
        throw new ReservationDenied(
          "ip-daily",
          retryAfterSeconds(dayReset, now),
        );
      }

      await tx.$executeRaw`
        INSERT INTO mascot_cost_reservations (
          request_id, kind, day_key, month_key, visitor_identity, ip_identity,
          model, reserved_micros, actual_micros,
          input_price_micros_per_million, output_price_micros_per_million,
          tts_price_micros_per_million_chars,
          reserved_input_tokens, reserved_output_tokens, reserved_chars,
          status, created_at
        )
        VALUES (
          ${requestId}, 'CHAT', ${day}, ${month}, ${input.visitorIdentity},
          ${input.ipIdentity}, ${input.model}, ${reservedMicros}, 0,
          ${input.cost.inputPriceMicrosPerMillion},
          ${input.cost.outputPriceMicrosPerMillion},
          ${input.cost.ttsPriceMicrosPerMillionChars},
          ${input.limits.maxInputTokens}, ${input.limits.maxOutputTokens}, 0,
          'RESERVED', NOW()
        )
      `;

      return {
        requestId,
        remainingChats: Math.max(
          0,
          input.limits.dailyRequestLimit - visitorRows[0]!.chat_count,
        ),
        resetAt: resetAtIso(dayReset),
      } satisfies MascotChatUsageReservation;
    });

    return { allowed: true, reservation };
  } catch (error) {
    if (error instanceof ReservationDenied) {
      const result = denial(error, CHAT_DENIAL_REASONS);
      if (result) return result;
    } else if (error instanceof MascotQuotaStoreError) {
      throw error;
    }
    console.error("[mascot] reserve chat usage failed:", error);
    throw new MascotQuotaStoreError();
  }
}

export async function reserveTtsUsage(input: {
  visitorIdentity: string;
  ipIdentity: string;
  chars: number;
  model: string;
  limits: MascotLimits;
  cost: MascotCostConfig;
  now?: number;
}): Promise<MascotReserveTtsResult> {
  const now = input.now ?? Date.now();
  const day = shanghaiDayKey(now);
  const month = shanghaiMonthKey(now);
  const dayReset = nextShanghaiMidnight(now);
  const monthReset = nextShanghaiMonthStart(now);
  const requestId = crypto.randomUUID();
  const reservedMicros = microsForUnits(
    input.chars,
    input.cost.ttsPriceMicrosPerMillionChars,
  );

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 与聊天预留保持相同的锁顺序：预算行 → 用量行 → 预留记录。
      await reserveBudget(
        tx,
        "DAY",
        day,
        input.cost.dailyBudgetMicros,
        reservedMicros,
        retryAfterSeconds(dayReset, now),
      );
      await reserveBudget(
        tx,
        "MONTH",
        month,
        input.cost.monthlyBudgetMicros,
        reservedMicros,
        retryAfterSeconds(monthReset, now),
      );

      const rows = await tx.$queryRaw<UsageTtsRow[]>`
        INSERT INTO mascot_usage (scope, identity, "day", tts_chars, updated_at)
        VALUES ('VISITOR', ${input.visitorIdentity}, ${day}, ${input.chars}, NOW())
        ON CONFLICT (scope, identity, "day") DO UPDATE
          SET tts_chars = mascot_usage.tts_chars + ${input.chars},
              updated_at = NOW()
          WHERE mascot_usage.tts_chars + ${input.chars}
            <= ${input.limits.ttsDailyCharLimit}
        RETURNING tts_chars
      `;
      if (!rows.length) {
        throw new ReservationDenied(
          "tts-daily",
          retryAfterSeconds(dayReset, now),
        );
      }

      await tx.$executeRaw`
        INSERT INTO mascot_cost_reservations (
          request_id, kind, day_key, month_key, visitor_identity, ip_identity,
          model, reserved_micros, actual_micros,
          input_price_micros_per_million, output_price_micros_per_million,
          tts_price_micros_per_million_chars,
          reserved_input_tokens, reserved_output_tokens, reserved_chars,
          status, created_at
        )
        VALUES (
          ${requestId}, 'TTS', ${day}, ${month}, ${input.visitorIdentity},
          ${input.ipIdentity}, ${input.model}, ${reservedMicros}, 0,
          ${input.cost.inputPriceMicrosPerMillion},
          ${input.cost.outputPriceMicrosPerMillion},
          ${input.cost.ttsPriceMicrosPerMillionChars},
          0, 0, ${input.chars}, 'RESERVED', NOW()
        )
      `;

      return {
        requestId,
        remainingChars: Math.max(
          0,
          input.limits.ttsDailyCharLimit - rows[0]!.tts_chars,
        ),
        resetAt: resetAtIso(dayReset),
      };
    });

    return { allowed: true, ...result };
  } catch (error) {
    if (error instanceof ReservationDenied) {
      const result = denial(error, TTS_DENIAL_REASONS);
      if (result) return result;
    } else if (error instanceof MascotQuotaStoreError) {
      throw error;
    }
    console.error("[mascot] reserve tts usage failed:", error);
    throw new MascotQuotaStoreError();
  }
}

export async function settleChatUsage(
  requestId: string,
  usage: { inputTokens: number; outputTokens: number },
) {
  const inputTokens = Number.isFinite(usage.inputTokens)
    ? Math.max(0, Math.ceil(usage.inputTokens))
    : 0;
  const outputTokens = Number.isFinite(usage.outputTokens)
    ? Math.max(0, Math.ceil(usage.outputTokens))
    : 0;

  try {
    await prisma.$transaction(async (tx) => {
      const reservation = await lockReservation(tx, requestId);
      if (
        !reservation ||
        reservation.status !== "RESERVED" ||
        reservation.kind !== "CHAT"
      ) {
        return;
      }

      const actualMicros =
        microsForUnits(
          inputTokens,
          reservation.input_price_micros_per_million,
        ) +
        microsForUnits(
          outputTokens,
          reservation.output_price_micros_per_million,
        );

      await releaseReservedBudget(
        tx,
        "DAY",
        reservation.day_key,
        reservation.reserved_micros,
      );
      await releaseReservedBudget(
        tx,
        "MONTH",
        reservation.month_key,
        reservation.reserved_micros,
      );
      await addActualBudget(tx, "DAY", reservation.day_key, actualMicros);
      await addActualBudget(tx, "MONTH", reservation.month_key, actualMicros);

      await tx.$executeRaw`
        UPDATE mascot_usage
        SET input_tokens = input_tokens + ${inputTokens},
            output_tokens = output_tokens + ${outputTokens},
            updated_at = NOW()
        WHERE scope = 'VISITOR'
          AND identity = ${reservation.visitor_identity}
          AND "day" = ${reservation.day_key}
      `;
      await tx.$executeRaw`
        UPDATE mascot_usage
        SET input_tokens = input_tokens + ${inputTokens},
            output_tokens = output_tokens + ${outputTokens},
            updated_at = NOW()
        WHERE scope = 'IP'
          AND identity = ${reservation.ip_identity}
          AND "day" = ${reservation.day_key}
      `;
      await tx.$executeRaw`
        UPDATE mascot_cost_reservations
        SET status = 'SETTLED',
            actual_micros = ${actualMicros},
            settled_at = NOW()
        WHERE request_id = ${requestId}
          AND status = 'RESERVED'
      `;
    });
  } catch (error) {
    console.error("[mascot] settle chat usage failed:", error);
    throw new MascotQuotaStoreError();
  }
}

export async function settleTtsUsage(requestId: string, chars: number) {
  const actualChars = Number.isFinite(chars)
    ? Math.max(0, Math.ceil(chars))
    : 0;

  try {
    await prisma.$transaction(async (tx) => {
      const reservation = await lockReservation(tx, requestId);
      if (
        !reservation ||
        reservation.status !== "RESERVED" ||
        reservation.kind !== "TTS"
      ) {
        return;
      }

      const actualMicros = microsForUnits(
        actualChars,
        reservation.tts_price_micros_per_million_chars,
      );

      await releaseReservedBudget(
        tx,
        "DAY",
        reservation.day_key,
        reservation.reserved_micros,
      );
      await releaseReservedBudget(
        tx,
        "MONTH",
        reservation.month_key,
        reservation.reserved_micros,
      );
      await addActualBudget(tx, "DAY", reservation.day_key, actualMicros);
      await addActualBudget(tx, "MONTH", reservation.month_key, actualMicros);

      await tx.$executeRaw`
        UPDATE mascot_cost_reservations
        SET status = 'SETTLED',
            actual_micros = ${actualMicros},
            settled_at = NOW()
        WHERE request_id = ${requestId}
          AND status = 'RESERVED'
      `;
    });
  } catch (error) {
    console.error("[mascot] settle tts usage failed:", error);
    throw new MascotQuotaStoreError();
  }
}

export async function markUsageReservationUnknown(requestId: string) {
  try {
    await prisma.$transaction(async (tx) => {
      const reservation = await lockReservation(tx, requestId);
      if (!reservation || reservation.status !== "RESERVED") return;

      // 上游可能已计费但拿不到准确用量：保留已预留的预算，不做退款。
      // 具体核对方式见 MASCOT_QUOTA.md。
      await tx.$executeRaw`
        UPDATE mascot_cost_reservations
        SET status = 'UNKNOWN', settled_at = NOW()
        WHERE request_id = ${requestId}
          AND status = 'RESERVED'
      `;
    });
  } catch (error) {
    console.error("[mascot] mark unknown usage failed:", error);
    throw new MascotQuotaStoreError();
  }
}

/**
 * 仅在“确定没有向上游发出计费请求”时调用。
 * 同时退还每日次数和预算预留，状态变更保证幂等。
 */
export async function releaseUsageReservation(requestId: string) {
  try {
    await prisma.$transaction(async (tx) => {
      const reservation = await lockReservation(tx, requestId);
      if (!reservation || reservation.status !== "RESERVED") return;

      await releaseReservedBudget(
        tx,
        "DAY",
        reservation.day_key,
        reservation.reserved_micros,
      );
      await releaseReservedBudget(
        tx,
        "MONTH",
        reservation.month_key,
        reservation.reserved_micros,
      );

      if (reservation.kind === "CHAT") {
        await tx.$executeRaw`
          UPDATE mascot_usage
          SET chat_count = GREATEST(chat_count - 1, 0), updated_at = NOW()
          WHERE scope = 'VISITOR'
            AND identity = ${reservation.visitor_identity}
            AND "day" = ${reservation.day_key}
        `;
        await tx.$executeRaw`
          UPDATE mascot_usage
          SET chat_count = GREATEST(chat_count - 1, 0), updated_at = NOW()
          WHERE scope = 'IP'
            AND identity = ${reservation.ip_identity}
            AND "day" = ${reservation.day_key}
        `;
      } else {
        await tx.$executeRaw`
          UPDATE mascot_usage
          SET tts_chars = GREATEST(tts_chars - ${reservation.reserved_chars}, 0),
              updated_at = NOW()
          WHERE scope = 'VISITOR'
            AND identity = ${reservation.visitor_identity}
            AND "day" = ${reservation.day_key}
        `;
      }

      await tx.$executeRaw`
        UPDATE mascot_cost_reservations
        SET status = 'RELEASED', settled_at = NOW()
        WHERE request_id = ${requestId}
          AND status = 'RESERVED'
      `;
    });
  } catch (error) {
    console.error("[mascot] release usage reservation failed:", error);
    throw new MascotQuotaStoreError();
  }
}

export async function getMascotQuotaSnapshot(input: {
  visitorIdentity: string;
  limits: MascotLimits;
  cost: MascotCostConfig;
  now?: number;
}): Promise<MascotQuotaSnapshot> {
  const now = input.now ?? Date.now();
  const day = shanghaiDayKey(now);
  const month = shanghaiMonthKey(now);
  const dayReset = nextShanghaiMidnight(now);

  try {
    const usageRows = await prisma.$queryRaw<UsageSnapshotRow[]>`
      SELECT chat_count, tts_chars
      FROM mascot_usage
      WHERE scope = 'VISITOR'
        AND identity = ${input.visitorIdentity}
        AND "day" = ${day}
    `;
    const usage = usageRows[0];

    const budgetRows = await prisma.$queryRaw<
      Array<BudgetRow & { period_type: "DAY" | "MONTH"; period_key: string }>
    >`
      SELECT period_type, period_key, budget_micros, actual_micros, reserved_micros
      FROM mascot_budgets
      WHERE (period_type = 'DAY' AND period_key = ${day})
         OR (period_type = 'MONTH' AND period_key = ${month})
    `;

    const budgetUsed = (periodType: "DAY" | "MONTH", budgetMicros: bigint) => {
      if (budgetMicros <= BigInt(0)) return false;
      const row = budgetRows.find((entry) => entry.period_type === periodType);
      return row
        ? row.actual_micros + row.reserved_micros >= budgetMicros
        : false;
    };

    return {
      remainingChats: Math.max(
        0,
        input.limits.dailyRequestLimit - (usage?.chat_count ?? 0),
      ),
      dailyChatLimit: input.limits.dailyRequestLimit,
      ttsRemainingChars: Math.max(
        0,
        input.limits.ttsDailyCharLimit - (usage?.tts_chars ?? 0),
      ),
      ttsDailyCharLimit: input.limits.ttsDailyCharLimit,
      resetAt: resetAtIso(dayReset),
      budgetExhausted:
        budgetUsed("DAY", input.cost.dailyBudgetMicros) ||
        budgetUsed("MONTH", input.cost.monthlyBudgetMicros),
    };
  } catch (error) {
    console.error("[mascot] read quota snapshot failed:", error);
    throw new MascotQuotaStoreError();
  }
}
