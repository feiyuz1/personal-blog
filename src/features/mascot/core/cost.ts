import { randomBytes } from "node:crypto";

import type { MascotLimits } from "./limits";

/**
 * 金额统一使用整数微单位：1 微单位 = 1/1,000,000 货币单位。
 * 价格按“每百万 Token / 每百万字符”的货币单位配置，例如 15 表示
 * 每百万 Token 15 个货币单位；预算 1.5 表示 1.5 个货币单位。
 * 所有价格和预算必须使用同一种货币，项目不负责汇率换算。
 */
export type MascotCostConfig = {
  inputPriceMicrosPerMillion: bigint;
  outputPriceMicrosPerMillion: bigint;
  ttsPriceMicrosPerMillionChars: bigint;
  dailyBudgetMicros: bigint;
  monthlyBudgetMicros: bigint;
};

function parseDecimalToMicros(value: string | undefined): bigint {
  const trimmed = value?.trim();
  if (!trimmed) return BigInt(0);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    console.warn(`[mascot] 无法解析金额配置 "${trimmed}"，按 0 处理。`);
    return BigInt(0);
  }
  const fraction = (match[2] ?? "").padEnd(6, "0").slice(0, 6);
  return BigInt(match[1]!) * BigInt(1_000_000) + BigInt(fraction);
}

let cachedIdentitySecret: string | undefined;

/**
 * 访客 Cookie 签名与 IP 哈希使用独立密钥。
 * 未配置时回退 SESSION_SECRET，保证现有部署升级后不会中断；
 * 两者都没有时退化为进程级随机密钥，仅用于开发环境。
 */
export function getMascotIdentitySecret(): string {
  if (cachedIdentitySecret) return cachedIdentitySecret;
  const configured =
    process.env.MASCOT_IDENTITY_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim();
  if (configured) {
    cachedIdentitySecret = configured;
    return configured;
  }
  cachedIdentitySecret = randomBytes(32).toString("hex");
  console.warn(
    "[mascot] MASCOT_IDENTITY_SECRET 与 SESSION_SECRET 均未配置，" +
      "访客身份将使用进程级随机密钥，重启后 Cookie 会失效。",
  );
  return cachedIdentitySecret;
}

export function getMascotCostConfig(): MascotCostConfig {
  return {
    inputPriceMicrosPerMillion: parseDecimalToMicros(
      process.env.MASCOT_INPUT_PRICE_PER_MILLION,
    ),
    outputPriceMicrosPerMillion: parseDecimalToMicros(
      process.env.MASCOT_OUTPUT_PRICE_PER_MILLION,
    ),
    ttsPriceMicrosPerMillionChars: parseDecimalToMicros(
      process.env.MASCOT_TTS_PRICE_PER_MILLION_CHARS,
    ),
    dailyBudgetMicros: parseDecimalToMicros(process.env.MASCOT_DAILY_BUDGET),
    monthlyBudgetMicros: parseDecimalToMicros(
      process.env.MASCOT_MONTHLY_BUDGET,
    ),
  };
}

export function microsForUnits(units: number, pricePerMillion: bigint): bigint {
  if (!Number.isFinite(units) || units <= 0 || pricePerMillion <= BigInt(0)) {
    return BigInt(0);
  }
  const numerator = BigInt(Math.ceil(units)) * pricePerMillion;
  return (numerator + BigInt(999_999)) / BigInt(1_000_000);
}

export function maxChatReservationMicros(
  limits: Pick<MascotLimits, "maxInputTokens" | "maxOutputTokens">,
  cost: MascotCostConfig,
): bigint {
  return (
    microsForUnits(limits.maxInputTokens, cost.inputPriceMicrosPerMillion) +
    microsForUnits(limits.maxOutputTokens, cost.outputPriceMicrosPerMillion)
  );
}
