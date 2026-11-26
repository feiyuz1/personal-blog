import assert from "node:assert/strict";

import {
  getMascotCostConfig,
  maxChatReservationMicros,
  microsForUnits,
} from "../src/features/mascot/core/cost";
import {
  getMascotLimits,
  type MascotLimits,
} from "../src/features/mascot/core/limits";
import {
  nextShanghaiMidnight,
  nextShanghaiMonthStart,
  shanghaiDayKey,
  shanghaiMonthKey,
} from "../src/features/mascot/core/time";
import {
  estimatePromptTokens,
  estimateTokens,
} from "../src/features/mascot/core/tokens";
import { mascotUsageLimiter } from "../src/features/mascot/server/usage-limiter";
import {
  getMascotClientIp,
  identityForIp,
  resolveMascotVisitor,
} from "../src/features/mascot/server/visitor";

process.env.MASCOT_IDENTITY_SECRET = "mascot-quota-core-test-secret";
process.env.MASCOT_TRUST_PROXY_HEADERS = "true";

function checkShanghaiWindows() {
  const beforeMidnight = Date.UTC(2026, 10, 23, 15, 59, 59);
  const atMidnight = Date.UTC(2026, 10, 23, 16, 0, 0);
  assert.equal(shanghaiDayKey(beforeMidnight), "2026-11-23");
  assert.equal(shanghaiDayKey(atMidnight), "2026-11-24");
  assert.equal(shanghaiMonthKey(atMidnight), "2026-11");
  assert.equal(nextShanghaiMidnight(beforeMidnight), atMidnight);
  assert.equal(
    nextShanghaiMonthStart(atMidnight),
    Date.UTC(2026, 10, 30, 16, 0, 0),
  );
}

function checkCostAccounting() {
  process.env.MASCOT_INPUT_PRICE_PER_MILLION = "0.15";
  process.env.MASCOT_OUTPUT_PRICE_PER_MILLION = "1.25";
  process.env.MASCOT_TTS_PRICE_PER_MILLION_CHARS = "2.5";
  process.env.MASCOT_DAILY_BUDGET = "1.5";
  process.env.MASCOT_MONTHLY_BUDGET = "30.000001";

  const cost = getMascotCostConfig();
  assert.equal(cost.inputPriceMicrosPerMillion, BigInt(150_000));
  assert.equal(cost.outputPriceMicrosPerMillion, BigInt(1_250_000));
  assert.equal(cost.ttsPriceMicrosPerMillionChars, BigInt(2_500_000));
  assert.equal(cost.dailyBudgetMicros, BigInt(1_500_000));
  assert.equal(cost.monthlyBudgetMicros, BigInt(30_000_001));
  assert.equal(microsForUnits(1, BigInt(1)), BigInt(1));
  assert.equal(microsForUnits(1_000_000, BigInt(1)), BigInt(1));
  assert.equal(microsForUnits(0, BigInt(1)), BigInt(0));
  assert.equal(
    maxChatReservationMicros(
      { maxInputTokens: 4_000, maxOutputTokens: 384 },
      cost,
    ),
    BigInt(1_080),
  );
}

function checkTokenEstimation() {
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("你好"), 2);
  const estimate = estimatePromptTokens("系统", [
    { role: "user", content: "abcd" },
    { role: "assistant", content: "你好" },
  ]);
  assert.equal(estimate, 5);
}

function checkVisitorIdentity() {
  const first = resolveMascotVisitor(
    new Request("https://blog.example/api/mascot/chat"),
  );
  assert.equal(first.isNew, true);
  assert.ok(first.cookie);
  const cookiePair = first.cookie!.split(";")[0]!;
  assert.match(cookiePair, /^mascot_visitor=[0-9a-f-]+\.[A-Za-z0-9_-]+$/);

  const second = resolveMascotVisitor(
    new Request("https://blog.example/api/mascot/chat", {
      headers: { cookie: cookiePair },
    }),
  );
  assert.equal(second.id, first.id);
  assert.equal(second.isNew, false);
  assert.equal(second.cookie, undefined);

  const tampered = `${cookiePair.slice(0, -1)}${cookiePair.endsWith("a") ? "b" : "a"}`;
  const rejected = resolveMascotVisitor(
    new Request("https://blog.example/api/mascot/chat", {
      headers: { cookie: tampered },
    }),
  );
  assert.notEqual(rejected.id, first.id);
  assert.equal(rejected.isNew, true);
}

function checkTrustedProxyIp() {
  process.env.MASCOT_TRUST_PROXY_HEADERS = "true";
  const realIpRequest = new Request("https://blog.example", {
    headers: {
      "x-real-ip": "203.0.113.10",
      "x-forwarded-for": "198.51.100.1, 192.0.2.1",
    },
  });
  assert.equal(getMascotClientIp(realIpRequest), "203.0.113.10");

  const forwardedRequest = new Request("https://blog.example", {
    headers: { "x-forwarded-for": "198.51.100.1, 192.0.2.1, 203.0.113.11" },
  });
  assert.equal(getMascotClientIp(forwardedRequest), "203.0.113.11");
  assert.equal(identityForIp("203.0.113.11"), identityForIp("203.0.113.11"));
  assert.notEqual(identityForIp("203.0.113.11"), identityForIp("203.0.113.12"));

  process.env.MASCOT_TRUST_PROXY_HEADERS = "false";
  assert.equal(getMascotClientIp(realIpRequest), "unknown");
  process.env.MASCOT_TRUST_PROXY_HEADERS = "true";
}

function limits(overrides: Partial<MascotLimits> = {}): MascotLimits {
  return {
    ...getMascotLimits(),
    requestsPerMinute: 100,
    ipRequestsPerMinute: 100,
    ttsRequestsPerMinute: 100,
    maxConcurrentPerVisitor: 10,
    maxConcurrentPerIp: 20,
    globalMaxConcurrent: 50,
    ...overrides,
  };
}

function checkMemoryRateLimits() {
  const now = Date.UTC(2026, 10, 26, 4, 0, 0);

  const minuteLimits = limits({ requestsPerMinute: 2 });
  for (let index = 0; index < 2; index += 1) {
    const decision = mascotUsageLimiter.beginChat(
      "core-minute-visitor",
      "core-minute-ip",
      minuteLimits,
      now,
    );
    assert.equal(decision.allowed, true);
    if (decision.allowed) mascotUsageLimiter.releaseChat(decision.lease.id);
  }
  const minuteDenied = mascotUsageLimiter.beginChat(
    "core-minute-visitor",
    "core-minute-ip",
    minuteLimits,
    now + 1,
  );
  assert.equal(minuteDenied.allowed, false);
  if (!minuteDenied.allowed) assert.equal(minuteDenied.reason, "minute");

  const concurrentLimits = limits({ maxConcurrentPerVisitor: 1 });
  const active = mascotUsageLimiter.beginChat(
    "core-concurrent-visitor",
    "core-concurrent-ip",
    concurrentLimits,
    now,
  );
  assert.equal(active.allowed, true);
  const concurrentDenied = mascotUsageLimiter.beginChat(
    "core-concurrent-visitor",
    "core-concurrent-ip",
    concurrentLimits,
    now + 1,
  );
  assert.equal(concurrentDenied.allowed, false);
  if (!concurrentDenied.allowed) {
    assert.equal(concurrentDenied.reason, "concurrent");
  }
  if (active.allowed) mascotUsageLimiter.releaseChat(active.lease.id);
  const afterRelease = mascotUsageLimiter.beginChat(
    "core-concurrent-visitor",
    "core-concurrent-ip",
    concurrentLimits,
    now + 2,
  );
  assert.equal(afterRelease.allowed, true);
  if (afterRelease.allowed) {
    mascotUsageLimiter.releaseChat(afterRelease.lease.id);
  }

  const ipLimits = limits({ maxConcurrentPerIp: 2 });
  const ipLeases: string[] = [];
  for (const visitor of ["core-ip-a", "core-ip-b"]) {
    const decision = mascotUsageLimiter.beginChat(
      visitor,
      "core-shared-ip",
      ipLimits,
      now,
    );
    assert.equal(decision.allowed, true);
    if (decision.allowed) ipLeases.push(decision.lease.id);
  }
  const ipDenied = mascotUsageLimiter.beginChat(
    "core-ip-c",
    "core-shared-ip",
    ipLimits,
    now,
  );
  assert.equal(ipDenied.allowed, false);
  ipLeases.forEach((lease) => mascotUsageLimiter.releaseChat(lease));

  const globalLimits = limits({ globalMaxConcurrent: 2 });
  const globalLeases: string[] = [];
  for (const visitor of ["core-global-a", "core-global-b"]) {
    const decision = mascotUsageLimiter.beginChat(
      visitor,
      `core-ip-${visitor}`,
      globalLimits,
      now,
    );
    assert.equal(decision.allowed, true);
    if (decision.allowed) globalLeases.push(decision.lease.id);
  }
  const globalDenied = mascotUsageLimiter.beginChat(
    "core-global-c",
    "core-global-c-ip",
    globalLimits,
    now,
  );
  assert.equal(globalDenied.allowed, false);
  globalLeases.forEach((lease) => mascotUsageLimiter.releaseChat(lease));

  const expiring = mascotUsageLimiter.beginChat(
    "core-expiring-visitor",
    "core-expiring-ip",
    limits({ maxConcurrentPerVisitor: 1 }),
    now,
  );
  assert.equal(expiring.allowed, true);
  const afterExpiry = mascotUsageLimiter.beginChat(
    "core-expiring-visitor",
    "core-expiring-ip",
    limits({ maxConcurrentPerVisitor: 1 }),
    now + 90_001,
  );
  assert.equal(afterExpiry.allowed, true);
  if (afterExpiry.allowed) {
    mascotUsageLimiter.releaseChat(afterExpiry.lease.id);
  }
}

function checkEnvironmentAliases() {
  process.env.AI_MAX_OUTPUT_TOKENS = "384";
  process.env.MASCOT_MAX_OUTPUT_TOKENS = "256";
  process.env.MASCOT_TTS_DAILY_CHAR_LIMIT = "5000";
  process.env.MASCOT_DAILY_TTS_CHAR_LIMIT = "2500";
  const configured = getMascotLimits();
  assert.equal(configured.maxOutputTokens, 256);
  assert.equal(configured.ttsDailyCharLimit, 2_500);
}

checkShanghaiWindows();
checkCostAccounting();
checkTokenEstimation();
checkVisitorIdentity();
checkTrustedProxyIp();
checkMemoryRateLimits();
checkEnvironmentAliases();

console.log(
  "看板娘额度核心回归通过：Shanghai 日/月窗口、整数成本、Token 估算、签名访客、可信 IP、分钟/并发/租约与环境变量兼容。",
);
