import { Redis } from "ioredis";

export interface RateLimiter {
  /** Sliding-window limit. Returns true if the call is allowed (and counts it). */
  hit(key: string, limit: number, windowMs: number): Promise<boolean>;
  /** Short exclusive lock (idempotency races). Returns a release function or null if held. */
  lock(key: string, ttlMs: number): Promise<(() => Promise<void>) | null>;
  close(): Promise<void>;
}

const SLIDING_WINDOW = `
local key, now, window, limit, member = KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
if redis.call('ZCARD', key) >= limit then return 0 end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return 1`;

export function redisRateLimiter(url: string): RateLimiter {
  const redis = new Redis(url, { maxRetriesPerRequest: 2, lazyConnect: false });
  let seq = 0;
  return {
    async hit(key, limit, windowMs) {
      const now = Date.now();
      const member = `${now}-${process.pid}-${seq++}`;
      const r = await redis.eval(SLIDING_WINDOW, 1, `rl:${key}`, now, windowMs, limit, member);
      return r === 1;
    },
    async lock(key, ttlMs) {
      const token = `${process.pid}-${Date.now()}-${seq++}`;
      const ok = await redis.set(`lock:${key}`, token, "PX", ttlMs, "NX");
      if (ok !== "OK") return null;
      return async () => {
        await redis.eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
          1,
          `lock:${key}`,
          token,
        );
      };
    },
    async close() {
      redis.disconnect();
    },
  };
}

/** In-memory limiter for tests and local runs without Redis. */
export function memoryRateLimiter(): RateLimiter {
  const hits = new Map<string, number[]>();
  const locks = new Set<string>();
  return {
    async hit(key, limit, windowMs) {
      const now = Date.now();
      const arr = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (arr.length >= limit) {
        hits.set(key, arr);
        return false;
      }
      arr.push(now);
      hits.set(key, arr);
      return true;
    },
    async lock(key) {
      if (locks.has(key)) return null;
      locks.add(key);
      return async () => void locks.delete(key);
    },
    async close() {},
  };
}
