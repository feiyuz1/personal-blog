import assert from "node:assert/strict";

import { prisma } from "../src/lib/prisma";
import type { MascotCostConfig } from "../src/features/mascot/core/cost";
import type { MascotLimits } from "../src/features/mascot/core/limits";
import {
  shanghaiDayKey,
  shanghaiMonthKey,
} from "../src/features/mascot/core/time";
import {
  getMascotQuotaSnapshot,
  markUsageReservationUnknown,
  releaseUsageReservation,
  reserveChatUsage,
  reserveTtsUsage,
  settleChatUsage,
  type MascotReserveChatResult,
} from "../src/features/mascot/server/usage-store";

if (process.env.MASCOT_QUOTA_TEST_DATABASE !== "1") {
  throw new Error(
    "仅在隔离测试数据库运行：请显式设置 MASCOT_QUOTA_TEST_DATABASE=1。",
  );
}

const prefix = `quota-test-${crypto.randomUUID()}`;
const periodKeys = new Set<string>();
const baseLimits: MascotLimits = {
  maxInputChars: 600,
  historyTurns: 4,
  maxHistoryChars: 1_600,
  maxInputTokens: 1_000,
  maxOutputTokens: 1_000,
  requestsPerMinute: 100,
  ipRequestsPerMinute: 100,
  dailyRequestLimit: 10,
  ipDailyRequestLimit: 10,
  maxConcurrentPerVisitor: 1,
  maxConcurrentPerIp: 2,
  globalMaxConcurrent: 5,
  ttsRequestsPerMinute: 100,
  ttsMaxChars: 500,
  ttsDailyCharLimit: 10,
};
const zeroCost: MascotCostConfig = {
  inputPriceMicrosPerMillion: BigInt(0),
  outputPriceMicrosPerMillion: BigInt(0),
  ttsPriceMicrosPerMillionChars: BigInt(0),
  dailyBudgetMicros: BigInt(0),
  monthlyBudgetMicros: BigInt(0),
};
const budgetCost: MascotCostConfig = {
  inputPriceMicrosPerMillion: BigInt(1_000_000),
  outputPriceMicrosPerMillion: BigInt(1_000_000),
  ttsPriceMicrosPerMillionChars: BigInt(0),
  dailyBudgetMicros: BigInt(5_000),
  monthlyBudgetMicros: BigInt(7_000),
};

type UsageRow = {
  chat_count: number;
  tts_chars: number;
  input_tokens: bigint;
  output_tokens: bigint;
};
type BudgetRow = {
  actual_micros: bigint;
  reserved_micros: bigint;
};
type ReservationRow = { status: string; actual_micros: bigint };

function identity(name: string) {
  return `${prefix}-${name}`;
}

function chatInput(
  visitorIdentity: string,
  ipIdentity: string,
  now: number,
  limits: MascotLimits,
  cost: MascotCostConfig,
) {
  periodKeys.add(shanghaiDayKey(now));
  periodKeys.add(shanghaiMonthKey(now));
  return {
    visitorIdentity,
    ipIdentity,
    model: "quota-test-model",
    limits,
    cost,
    now,
  };
}

function ttsInput(
  visitorIdentity: string,
  ipIdentity: string,
  chars: number,
  now: number,
  limits: MascotLimits,
) {
  periodKeys.add(shanghaiDayKey(now));
  periodKeys.add(shanghaiMonthKey(now));
  return {
    visitorIdentity,
    ipIdentity,
    chars,
    model: "quota-test-tts-model",
    limits,
    cost: zeroCost,
    now,
  };
}

function allowedChat(result: MascotReserveChatResult) {
  if (!result.allowed) throw new Error(`Unexpected denial: ${result.reason}`);
  return result.reservation;
}

async function usage(scope: "VISITOR" | "IP", id: string, day: string) {
  const rows = await prisma.$queryRaw<UsageRow[]>`
    SELECT chat_count, tts_chars, input_tokens, output_tokens
    FROM mascot_usage
    WHERE scope = ${scope}::"MascotUsageScope"
      AND identity = ${id}
      AND "day" = ${day}
  `;
  return rows[0];
}

async function budget(periodType: "DAY" | "MONTH", periodKey: string) {
  const rows = await prisma.$queryRaw<BudgetRow[]>`
    SELECT actual_micros, reserved_micros
    FROM mascot_budgets
    WHERE period_type = ${periodType}::"MascotBudgetPeriod"
      AND period_key = ${periodKey}
  `;
  return rows[0];
}

async function reservation(requestId: string) {
  const rows = await prisma.$queryRaw<ReservationRow[]>`
    SELECT status, actual_micros
    FROM mascot_cost_reservations
    WHERE request_id = ${requestId}
  `;
  return rows[0];
}

async function checkDailyQuotaRollback() {
  const now = Date.UTC(2040, 4, 6, 4, 0, 0);
  const day = shanghaiDayKey(now);
  const ip = identity("daily-ip");
  const visitor = identity("daily-visitor");
  const limits = {
    ...baseLimits,
    dailyRequestLimit: 2,
    ipDailyRequestLimit: 3,
  };

  const first = await reserveChatUsage(
    chatInput(visitor, ip, now, limits, zeroCost),
  );
  assert.equal(allowedChat(first).remainingChats, 1);
  const second = await reserveChatUsage(
    chatInput(visitor, ip, now, limits, zeroCost),
  );
  assert.equal(allowedChat(second).remainingChats, 0);

  const visitorDenied = await reserveChatUsage(
    chatInput(visitor, ip, now, limits, zeroCost),
  );
  assert.equal(visitorDenied.allowed, false);
  if (!visitorDenied.allowed)
    assert.equal(visitorDenied.reason, "visitor-daily");
  assert.equal((await usage("IP", ip, day))?.chat_count, 2);

  const secondVisitor = identity("daily-second-visitor");
  allowedChat(
    await reserveChatUsage(chatInput(secondVisitor, ip, now, limits, zeroCost)),
  );
  const thirdVisitor = identity("daily-third-visitor");
  const ipDenied = await reserveChatUsage(
    chatInput(thirdVisitor, ip, now, limits, zeroCost),
  );
  assert.equal(ipDenied.allowed, false);
  if (!ipDenied.allowed) assert.equal(ipDenied.reason, "ip-daily");
  assert.equal(await usage("VISITOR", thirdVisitor, day), undefined);
  assert.equal((await usage("IP", ip, day))?.chat_count, 3);

  const snapshot = await getMascotQuotaSnapshot({
    visitorIdentity: visitor,
    limits,
    cost: zeroCost,
    now,
  });
  assert.equal(snapshot.remainingChats, 0);
  assert.equal(snapshot.dailyChatLimit, 2);
}

async function checkConcurrentDailyQuota() {
  const now = Date.UTC(2040, 4, 6, 5, 0, 0);
  const day = shanghaiDayKey(now);
  const visitor = identity("concurrent-quota-visitor");
  const ip = identity("concurrent-quota-ip");
  const limits = {
    ...baseLimits,
    dailyRequestLimit: 5,
    ipDailyRequestLimit: 5,
  };

  const results = await Promise.all(
    Array.from({ length: 12 }, () =>
      reserveChatUsage(chatInput(visitor, ip, now, limits, zeroCost)),
    ),
  );
  assert.equal(results.filter((result) => result.allowed).length, 5);
  assert.equal(results.filter((result) => !result.allowed).length, 7);
  assert.equal((await usage("VISITOR", visitor, day))?.chat_count, 5);
  assert.equal((await usage("IP", ip, day))?.chat_count, 5);
}

async function checkTtsQuota() {
  const now = Date.UTC(2040, 4, 6, 6, 0, 0);
  const day = shanghaiDayKey(now);
  const visitor = identity("tts-visitor");
  const ip = identity("tts-ip");

  const first = await reserveTtsUsage(
    ttsInput(visitor, ip, 6, now, baseLimits),
  );
  assert.equal(first.allowed, true);
  if (first.allowed) assert.equal(first.remainingChars, 4);
  const denied = await reserveTtsUsage(
    ttsInput(visitor, ip, 5, now, baseLimits),
  );
  assert.equal(denied.allowed, false);
  if (!denied.allowed) assert.equal(denied.reason, "tts-daily");
  assert.equal((await usage("VISITOR", visitor, day))?.tts_chars, 6);

  const concurrentVisitor = identity("tts-concurrent-visitor");
  const concurrentIp = identity("tts-concurrent-ip");
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      reserveTtsUsage(
        ttsInput(concurrentVisitor, concurrentIp, 2, now, baseLimits),
      ),
    ),
  );
  assert.equal(results.filter((result) => result.allowed).length, 5);
  assert.equal((await usage("VISITOR", concurrentVisitor, day))?.tts_chars, 10);
}

async function checkBudgetSettlement() {
  const now = Date.UTC(2040, 5, 10, 4, 0, 0);
  const day = shanghaiDayKey(now);
  const month = shanghaiMonthKey(now);
  const visitor = identity("budget-visitor");
  const ip = identity("budget-ip");
  const input = chatInput(visitor, ip, now, baseLimits, budgetCost);

  const first = allowedChat(await reserveChatUsage(input));
  const second = allowedChat(await reserveChatUsage(input));
  const denied = await reserveChatUsage(input);
  assert.equal(denied.allowed, false);
  if (!denied.allowed) assert.equal(denied.reason, "budget");
  assert.equal((await usage("VISITOR", visitor, day))?.chat_count, 2);

  await settleChatUsage(first.requestId, {
    inputTokens: 1_000,
    outputTokens: 500,
  });
  await settleChatUsage(second.requestId, {
    inputTokens: 1_000,
    outputTokens: 500,
  });
  await settleChatUsage(first.requestId, {
    inputTokens: 1_000,
    outputTokens: 500,
  });
  await settleChatUsage(second.requestId, {
    inputTokens: 1_000,
    outputTokens: 500,
  });

  const dayBudget = await budget("DAY", day);
  assert.equal(dayBudget?.actual_micros, BigInt(3_000));
  assert.equal(dayBudget?.reserved_micros, BigInt(0));
  const monthBudget = await budget("MONTH", month);
  assert.equal(monthBudget?.actual_micros, BigInt(3_000));
  assert.equal(monthBudget?.reserved_micros, BigInt(0));
  assert.equal((await reservation(first.requestId))?.status, "SETTLED");
  assert.equal(
    (await reservation(first.requestId))?.actual_micros,
    BigInt(1_500),
  );
  assert.equal(
    (await usage("VISITOR", visitor, day))?.input_tokens,
    BigInt(2_000),
  );
  assert.equal(
    (await usage("VISITOR", visitor, day))?.output_tokens,
    BigInt(1_000),
  );
  assert.equal((await usage("IP", ip, day))?.input_tokens, BigInt(2_000));
}

async function checkReleaseAndUnknown() {
  const now = Date.UTC(2040, 6, 1, 4, 0, 0);
  const day = shanghaiDayKey(now);
  const month = shanghaiMonthKey(now);
  const visitor = identity("release-visitor");
  const ip = identity("release-ip");
  const input = chatInput(visitor, ip, now, baseLimits, budgetCost);

  const released = allowedChat(await reserveChatUsage(input));
  await releaseUsageReservation(released.requestId);
  await releaseUsageReservation(released.requestId);
  assert.equal((await reservation(released.requestId))?.status, "RELEASED");
  assert.equal((await usage("VISITOR", visitor, day))?.chat_count, 0);
  assert.equal((await usage("IP", ip, day))?.chat_count, 0);
  assert.equal((await budget("DAY", day))?.reserved_micros, BigInt(0));

  const unknown = allowedChat(await reserveChatUsage(input));
  await markUsageReservationUnknown(unknown.requestId);
  await markUsageReservationUnknown(unknown.requestId);
  await settleChatUsage(unknown.requestId, {
    inputTokens: 100,
    outputTokens: 100,
  });
  assert.equal((await reservation(unknown.requestId))?.status, "UNKNOWN");
  assert.equal(
    (await reservation(unknown.requestId))?.actual_micros,
    BigInt(0),
  );
  assert.equal((await budget("DAY", day))?.reserved_micros, BigInt(2_000));
  assert.equal((await budget("DAY", day))?.actual_micros, BigInt(0));
  assert.equal((await budget("MONTH", month))?.reserved_micros, BigInt(2_000));
}

async function checkConcurrentBudget() {
  const now = Date.UTC(2040, 7, 1, 4, 0, 0);
  const day = shanghaiDayKey(now);
  const visitor = identity("concurrent-budget-visitor");
  const ip = identity("concurrent-budget-ip");
  const input = chatInput(visitor, ip, now, baseLimits, budgetCost);

  const results = await Promise.all(
    Array.from({ length: 10 }, () => reserveChatUsage(input)),
  );
  const successful = results.filter((result) => result.allowed);
  assert.equal(successful.length, 2);
  assert.equal((await usage("VISITOR", visitor, day))?.chat_count, 2);
  assert.equal((await budget("DAY", day))?.reserved_micros, BigInt(4_000));

  await Promise.all(
    successful.map((result) => {
      if (!result.allowed) throw new Error("Expected successful reservation");
      return settleChatUsage(result.reservation.requestId, {
        inputTokens: 500,
        outputTokens: 500,
      });
    }),
  );
  assert.equal((await budget("DAY", day))?.reserved_micros, BigInt(0));
  assert.equal((await budget("DAY", day))?.actual_micros, BigInt(2_000));
}

async function cleanup() {
  await prisma.$executeRaw`
    DELETE FROM mascot_cost_reservations
    WHERE visitor_identity LIKE ${`${prefix}-%`}
  `;
  await prisma.$executeRaw`
    DELETE FROM mascot_usage
    WHERE identity LIKE ${`${prefix}-%`}
  `;
  for (const periodKey of periodKeys) {
    await prisma.$executeRaw`
      DELETE FROM mascot_budgets WHERE period_key = ${periodKey}
    `;
  }
}

async function main() {
  try {
    await checkDailyQuotaRollback();
    await checkConcurrentDailyQuota();
    await checkTtsQuota();
    await checkBudgetSettlement();
    await checkReleaseAndUnknown();
    await checkConcurrentBudget();
    console.log(
      "看板娘数据库回归通过：迁移表可用、访客/IP 原子扣减与回滚、TTS 字符、并发额度/预算、实际结算、退款、UNKNOWN 与幂等。",
    );
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
