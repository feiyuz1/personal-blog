/**
 * 看板娘额度统一使用 Asia/Shanghai 自然日。
 * 中国不使用夏令时，固定 UTC+8 比依赖运行环境时区更稳定。
 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

export function shanghaiDayKey(now = Date.now()): string {
  return new Date(now + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function shanghaiMonthKey(now = Date.now()): string {
  return new Date(now + SHANGHAI_OFFSET_MS).toISOString().slice(0, 7);
}

export function nextShanghaiMidnight(now = Date.now()): number {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS);
  return (
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate() + 1,
    ) - SHANGHAI_OFFSET_MS
  );
}

export function nextShanghaiMonthStart(now = Date.now()): number {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS);
  return (
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) -
    SHANGHAI_OFFSET_MS
  );
}

export function resetAtIso(nextResetMs: number): string {
  return new Date(nextResetMs).toISOString();
}

export function retryAfterSeconds(untilMs: number, now = Date.now()): number {
  return Math.max(1, Math.ceil((untilMs - now) / 1_000));
}

/**
 * 供测试使用的日窗口边界。
 * 仅用于纯函数校验，不参与运行期逻辑。
 */
export function shanghaiDayBounds(now = Date.now()) {
  const start = nextShanghaiMidnight(now - DAY_MS);
  return { start, end: nextShanghaiMidnight(now) };
}
