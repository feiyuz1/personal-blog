import type { MascotLimits } from "../core/limits";

type Counter = { amount: number; resetAt: number };
type ActiveChat = {
  leaseId: string;
  visitorId: string;
  ipIdentity: string;
  expiresAt: number;
};

export type MascotChatLease = {
  id: string;
};

export type MascotChatLimitDecision =
  | { allowed: true; lease: MascotChatLease }
  | {
      allowed: false;
      reason: "minute" | "concurrent";
      retryAfterSeconds: number;
    };

export type MascotTtsLimitDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: "minute";
      retryAfterSeconds: number;
    };

const MINUTE_MS = 60_000;
const CHAT_LEASE_MS = 90_000;
const MAX_TRACKED_KEYS = 5_000;

function retryAfter(resetAt: number, now: number) {
  return Math.max(1, Math.ceil((resetAt - now) / 1_000));
}

/**
 * 进程内短窗口限流：分钟计数、并发租约与全局并发。
 *
 * 每日额度、TTS 字符额度和成本预算在 PostgreSQL 中持久化，
 * 见 usage-store.ts。这里的数据在进程重启后丢失是有意的：
 * 分钟窗口和进行中的租约本来就不需要跨重启保留。
 */
class MascotUsageLimiter {
  private readonly minuteCounters = new Map<string, Counter>();
  private readonly activeChats = new Map<string, ActiveChat>();
  private leaseCounter = 0;

  beginChat(
    visitorId: string,
    ipIdentity: string,
    limits: MascotLimits,
    now = Date.now(),
  ): MascotChatLimitDecision {
    this.prune(now);

    if (
      this.countActiveByVisitor(visitorId) >= limits.maxConcurrentPerVisitor
    ) {
      return {
        allowed: false,
        reason: "concurrent",
        retryAfterSeconds: this.nextCapacityRelease(now, { visitorId }),
      };
    }

    if (this.countActiveByIp(ipIdentity) >= limits.maxConcurrentPerIp) {
      return {
        allowed: false,
        reason: "concurrent",
        retryAfterSeconds: this.nextCapacityRelease(now, { ipIdentity }),
      };
    }

    if (this.activeChats.size >= limits.globalMaxConcurrent) {
      return {
        allowed: false,
        reason: "concurrent",
        retryAfterSeconds: this.nextCapacityRelease(now),
      };
    }

    const minuteKeys = [
      { key: `chat:visitor:${visitorId}`, limit: limits.requestsPerMinute },
      { key: `chat:ip:${ipIdentity}`, limit: limits.ipRequestsPerMinute },
    ];
    for (const entry of minuteKeys) {
      const counter = this.currentCounter(
        this.minuteCounters,
        entry.key,
        now + MINUTE_MS,
        now,
      );
      if (counter.amount >= entry.limit) {
        return {
          allowed: false,
          reason: "minute",
          retryAfterSeconds: retryAfter(counter.resetAt, now),
        };
      }
    }

    for (const entry of minuteKeys) {
      this.increment(this.minuteCounters, entry.key, now + MINUTE_MS, 1, now);
    }

    this.leaseCounter += 1;
    const leaseId = `${visitorId}:${this.leaseCounter}`;
    this.activeChats.set(leaseId, {
      leaseId,
      visitorId,
      ipIdentity,
      expiresAt: now + CHAT_LEASE_MS,
    });
    return { allowed: true, lease: { id: leaseId } };
  }

  releaseChat(leaseId: string) {
    this.activeChats.delete(leaseId);
  }

  consumeTts(
    visitorId: string,
    ipIdentity: string,
    limits: MascotLimits,
    now = Date.now(),
  ): MascotTtsLimitDecision {
    this.prune(now);
    const minuteKeys = [
      { key: `tts:visitor:${visitorId}`, limit: limits.ttsRequestsPerMinute },
      { key: `tts:ip:${ipIdentity}`, limit: limits.ttsRequestsPerMinute },
    ];
    for (const entry of minuteKeys) {
      const counter = this.currentCounter(
        this.minuteCounters,
        entry.key,
        now + MINUTE_MS,
        now,
      );
      if (counter.amount >= entry.limit) {
        return {
          allowed: false,
          reason: "minute",
          retryAfterSeconds: retryAfter(counter.resetAt, now),
        };
      }
    }

    for (const entry of minuteKeys) {
      this.increment(this.minuteCounters, entry.key, now + MINUTE_MS, 1, now);
    }
    return { allowed: true };
  }

  private countActiveByVisitor(visitorId: string) {
    let count = 0;
    for (const active of this.activeChats.values()) {
      if (active.visitorId === visitorId) count += 1;
    }
    return count;
  }

  private countActiveByIp(ipIdentity: string) {
    let count = 0;
    for (const active of this.activeChats.values()) {
      if (active.ipIdentity === ipIdentity) count += 1;
    }
    return count;
  }

  private nextCapacityRelease(
    now: number,
    filter?: { visitorId?: string; ipIdentity?: string },
  ) {
    let earliest = Number.POSITIVE_INFINITY;
    for (const active of this.activeChats.values()) {
      if (filter?.visitorId && active.visitorId !== filter.visitorId) continue;
      if (filter?.ipIdentity && active.ipIdentity !== filter.ipIdentity) {
        continue;
      }
      if (active.expiresAt > now)
        earliest = Math.min(earliest, active.expiresAt);
    }
    return retryAfter(
      Number.isFinite(earliest) ? earliest : now + MINUTE_MS,
      now,
    );
  }

  private currentCounter(
    map: Map<string, Counter>,
    key: string,
    resetAt: number,
    now: number,
  ) {
    const current = map.get(key);
    if (!current || current.resetAt <= now) {
      return { amount: 0, resetAt };
    }
    return current;
  }

  private increment(
    map: Map<string, Counter>,
    key: string,
    resetAt: number,
    amount: number,
    now: number,
  ) {
    const current = this.currentCounter(map, key, resetAt, now);
    map.set(key, {
      amount: current.amount + amount,
      resetAt: current.resetAt,
    });
  }

  private prune(now: number) {
    for (const [leaseId, active] of this.activeChats) {
      if (active.expiresAt <= now) this.activeChats.delete(leaseId);
    }

    if (this.minuteCounters.size < MAX_TRACKED_KEYS) return;
    for (const [key, counter] of this.minuteCounters) {
      if (counter.resetAt <= now) this.minuteCounters.delete(key);
    }
  }
}

const mascotGlobal = globalThis as typeof globalThis & {
  __mascotUsageLimiter?: MascotUsageLimiter;
};

export const mascotUsageLimiter =
  mascotGlobal.__mascotUsageLimiter ?? new MascotUsageLimiter();

mascotGlobal.__mascotUsageLimiter = mascotUsageLimiter;
