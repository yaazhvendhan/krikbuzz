import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

export const CHAT_RATE_LIMIT_MAX = 5;
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;

export function chatRateLimitKey(matchId: string, userId: string): string {
  return `rl:chat:${matchId}:${userId}`;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface SlidingWindowRateLimiter {
  check(key: string): Promise<RateLimitResult>;
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_requests = tonumber(ARGV[3])
local member = ARGV[4]

redis.call("ZREMRANGEBYSCORE", key, 0, now - window_ms)
local count = redis.call("ZCARD", key)

if count >= max_requests then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
  local oldest_score = tonumber(oldest[2]) or now
  local retry_after_ms = math.max(1, (oldest_score + window_ms) - now)
  return { 0, count, retry_after_ms }
end

redis.call("ZADD", key, now, member)
redis.call("PEXPIRE", key, window_ms)
return { 1, count + 1, 0 }
`;

export interface RedisRateLimiterOptions {
  maxRequests?: number;
  windowMs?: number;
  now?: () => number;
}

export function createRedisRateLimiter(
  redis: Pick<Redis, 'eval'>,
  options: RedisRateLimiterOptions = {},
): SlidingWindowRateLimiter {
  const maxRequests = options.maxRequests ?? CHAT_RATE_LIMIT_MAX;
  const windowMs = options.windowMs ?? CHAT_RATE_LIMIT_WINDOW_MS;
  const nowFn = options.now ?? Date.now;

  return {
    async check(key: string): Promise<RateLimitResult> {
      const now = nowFn();
      const member = `${now}-${randomUUID()}`;
      const raw = (await redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        String(now),
        String(windowMs),
        String(maxRequests),
        member,
      )) as [number | string, number | string, number | string];

      const allowed = Number(raw[0]) === 1;
      const count = Number(raw[1]);
      const retryAfterMs = Number(raw[2]);

      return {
        allowed,
        remaining: Math.max(0, maxRequests - count),
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    },
  };
}
