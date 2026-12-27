import type { Redis } from 'ioredis';

export const MATCH_ACTIVE_TTL_SECONDS = 60;

export function matchActiveKey(matchId: string): string {
  return `match:active:${matchId}`;
}

export interface AudienceRedisClient {
  set: Pick<Redis, 'set'>['set'];
  exists: Pick<Redis, 'exists'>['exists'];
}

export interface AudienceTracker {
  markMatchActive(matchId: string): Promise<void>;
  hasActiveAudience(matchId: string): Promise<boolean>;
}

export interface AudienceTrackerOptions {
  redis?: AudienceRedisClient;
  ttlSeconds?: number;
  now?: () => number;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export function createAudienceTracker(options: AudienceTrackerOptions = {}): AudienceTracker {
  const { redis, logger } = options;
  const ttlSeconds = options.ttlSeconds ?? MATCH_ACTIVE_TTL_SECONDS;
  const now = options.now ?? Date.now;
  const localActiveUntil = new Map<string, number>();

  const isLocallyActive = (matchId: string): boolean => {
    const expiresAt = localActiveUntil.get(matchId);
    if (expiresAt === undefined) {
      return false;
    }
    if (expiresAt <= now()) {
      localActiveUntil.delete(matchId);
      return false;
    }
    return true;
  };

  return {
    async markMatchActive(matchId: string): Promise<void> {
      localActiveUntil.set(matchId, now() + ttlSeconds * 1000);

      if (!redis) {
        return;
      }

      try {
        await redis.set(matchActiveKey(matchId), '1', 'EX', ttlSeconds);
      } catch (err) {
        logger?.warn(
          { err, matchId },
          'Failed to mark match active in Redis; using local memory fallback',
        );
      }
    },

    async hasActiveAudience(matchId: string): Promise<boolean> {
      if (!redis) {
        return isLocallyActive(matchId);
      }

      try {
        const count = await redis.exists(matchActiveKey(matchId));
        return Number(count) > 0;
      } catch (err) {
        logger?.warn(
          { err, matchId },
          'Failed to check active audience in Redis; using local memory fallback',
        );
        return isLocallyActive(matchId);
      }
    },
  };
}
