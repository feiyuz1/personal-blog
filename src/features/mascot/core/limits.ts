type MascotLimits = {
  maxInputChars: number;
  historyTurns: number;
  maxHistoryChars: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  requestsPerMinute: number;
  ipRequestsPerMinute: number;
  dailyRequestLimit: number;
  ipDailyRequestLimit: number;
  maxConcurrentPerVisitor: number;
  maxConcurrentPerIp: number;
  globalMaxConcurrent: number;
  ttsRequestsPerMinute: number;
  ttsMaxChars: number;
  ttsDailyCharLimit: number;
};

function integerFromEnv(
  names: string | string[],
  fallback: number,
  minimum: number,
  maximum: number,
) {
  for (const name of Array.isArray(names) ? names : [names]) {
    const value = Number.parseInt(process.env[name] ?? "", 10);
    if (Number.isFinite(value)) {
      return Math.min(maximum, Math.max(minimum, value));
    }
  }
  return fallback;
}

export function getMascotLimits(): MascotLimits {
  return {
    maxInputChars: integerFromEnv("MASCOT_MAX_INPUT_CHARS", 600, 1, 4_000),
    historyTurns: integerFromEnv("MASCOT_HISTORY_TURNS", 4, 0, 12),
    maxHistoryChars: integerFromEnv(
      "MASCOT_MAX_HISTORY_CHARS",
      1_600,
      0,
      12_000,
    ),
    maxInputTokens: integerFromEnv(
      "MASCOT_MAX_INPUT_TOKENS",
      4_000,
      1,
      128_000,
    ),
    maxOutputTokens: integerFromEnv(
      ["MASCOT_MAX_OUTPUT_TOKENS", "AI_MAX_OUTPUT_TOKENS"],
      384,
      1,
      4_096,
    ),
    requestsPerMinute: integerFromEnv("MASCOT_REQUESTS_PER_MINUTE", 8, 1, 120),
    ipRequestsPerMinute: integerFromEnv(
      "MASCOT_IP_REQUESTS_PER_MINUTE",
      12,
      1,
      120,
    ),
    dailyRequestLimit: integerFromEnv(
      "MASCOT_DAILY_REQUEST_LIMIT",
      30,
      1,
      10_000,
    ),
    ipDailyRequestLimit: integerFromEnv(
      "MASCOT_IP_DAILY_REQUEST_LIMIT",
      100,
      1,
      10_000,
    ),
    maxConcurrentPerVisitor: integerFromEnv(
      "MASCOT_MAX_CONCURRENT_PER_VISITOR",
      1,
      1,
      10,
    ),
    maxConcurrentPerIp: integerFromEnv(
      "MASCOT_MAX_CONCURRENT_PER_IP",
      2,
      1,
      50,
    ),
    globalMaxConcurrent: integerFromEnv(
      "MASCOT_GLOBAL_MAX_CONCURRENT",
      5,
      1,
      100,
    ),
    ttsRequestsPerMinute: integerFromEnv(
      "MASCOT_TTS_REQUESTS_PER_MINUTE",
      24,
      1,
      240,
    ),
    ttsMaxChars: integerFromEnv("MASCOT_TTS_MAX_CHARS", 500, 1, 2_000),
    ttsDailyCharLimit: integerFromEnv(
      ["MASCOT_DAILY_TTS_CHAR_LIMIT", "MASCOT_TTS_DAILY_CHAR_LIMIT"],
      5_000,
      1,
      100_000,
    ),
  };
}

export type { MascotLimits };
