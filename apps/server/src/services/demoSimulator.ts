import { randomUUID } from 'node:crypto';
import type { BallPayload } from '@krikbuzz/shared';
import type { Redis } from 'ioredis';

export const SIM_DEMO_LOCK_KEY = 'sim:demo:lock';
export const SIM_DEMO_LOCK_TTL_MS = 4500;
export const DEFAULT_DEMO_BALL_INTERVAL_MS = 3000;
export const DEFAULT_DEMO_CYCLE_PAUSE_MS = 6000;

const RENEW_LOCK_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_LOCK_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export interface DistributedLockClient {
  acquire(key: string, ownerId: string, ttlMs: number): Promise<boolean>;
  renew(key: string, ownerId: string, ttlMs: number): Promise<boolean>;
  release(key: string, ownerId: string): Promise<void>;
}

export function createRedisLockClient(redis: Redis): DistributedLockClient {
  return {
    async acquire(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
      const result = await redis.set(key, ownerId, 'PX', ttlMs, 'NX');
      return result === 'OK';
    },
    async renew(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
      const result = await redis.eval(RENEW_LOCK_SCRIPT, 1, key, ownerId, String(ttlMs));
      return Number(result) === 1;
    },
    async release(key: string, ownerId: string): Promise<void> {
      await redis.eval(RELEASE_LOCK_SCRIPT, 1, key, ownerId);
    },
  };
}

export interface DemoSimulatorDeps {
  lockClient: DistributedLockClient;
  ingestNextDelivery: (matchId: string) => Promise<BallPayload | null>;
  logger?: {
    info: (obj: Record<string, unknown>, msg: string) => void;
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export interface DemoSimulatorOptions {
  matchId?: string;
  instanceId?: string;
  intervalMs?: number;
  cyclePauseMs?: number;
  lockKey?: string;
  lockTtlMs?: number;
  now?: () => number;
}

export class DemoSimulator {
  private readonly matchId: string;
  private readonly instanceId: string;
  private readonly intervalMs: number;
  private readonly cyclePauseMs: number;
  private readonly lockKey: string;
  private readonly lockTtlMs: number;
  private readonly now: () => number;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private holdsLock = false;
  private resumeAtMs: number | null = null;

  constructor(
    private readonly deps: DemoSimulatorDeps,
    options: DemoSimulatorOptions = {},
  ) {
    this.matchId = options.matchId ?? 'demo';
    this.instanceId = options.instanceId ?? randomUUID();
    this.intervalMs = options.intervalMs ?? DEFAULT_DEMO_BALL_INTERVAL_MS;
    this.cyclePauseMs = options.cyclePauseMs ?? DEFAULT_DEMO_CYCLE_PAUSE_MS;
    this.lockKey = options.lockKey ?? SIM_DEMO_LOCK_KEY;
    this.lockTtlMs = options.lockTtlMs ?? SIM_DEMO_LOCK_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.holdsLock) {
      this.holdsLock = false;
      try {
        await this.deps.lockClient.release(this.lockKey, this.instanceId);
      } catch (err) {
        this.deps.logger?.warn({ err, instanceId: this.instanceId }, 'Failed to release sim lock');
      }
    }
  }

  async tick(): Promise<boolean> {
    if (this.ticking) {
      return false;
    }
    this.ticking = true;

    try {
      if (this.holdsLock) {
        const renewed = await this.deps.lockClient.renew(
          this.lockKey,
          this.instanceId,
          this.lockTtlMs,
        );
        if (!renewed) {
          this.holdsLock = false;
          this.resumeAtMs = null;
        }
      }

      if (!this.holdsLock) {
        const acquired = await this.deps.lockClient.acquire(
          this.lockKey,
          this.instanceId,
          this.lockTtlMs,
        );
        if (!acquired) {
          return false;
        }
        this.holdsLock = true;
      }

      if (this.resumeAtMs !== null && this.now() < this.resumeAtMs) {
        return false;
      }
      this.resumeAtMs = null;

      const ball = await this.deps.ingestNextDelivery(this.matchId);
      if (!ball) {
        this.deps.logger?.warn({ matchId: this.matchId }, 'Demo match missing; skipping tick');
        return false;
      }

      return true;
    } catch (err) {
      this.deps.logger?.error({ err, matchId: this.matchId }, 'Demo simulator tick failed');
      return false;
    } finally {
      this.ticking = false;
    }
  }

  get isLeader(): boolean {
    return this.holdsLock;
  }

  scheduleCyclePause(): void {
    this.resumeAtMs = this.now() + this.cyclePauseMs;
  }
}
