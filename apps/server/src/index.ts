import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { createRedisLockClient, DemoSimulator } from './services/demoSimulator.js';
import { MatchService } from './services/matchService.js';

async function main(): Promise<void> {
  const env = loadEnv();

  if (env.DATABASE_URL && !env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required when DATABASE_URL is configured');
  }

  const pool = env.DATABASE_URL ? createPool(env.DATABASE_URL) : undefined;
  const matchService = pool ? new MatchService(pool) : undefined;

  const app = await buildApp({
    logger: env.NODE_ENV !== 'test',
    serveStatic: env.NODE_ENV === 'production',
    webDistDir: env.WEB_DIST_DIR,
    pool,
    jwtSecret: env.JWT_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN,
    matchService,
  });

  let redis: Redis | undefined;
  let simulator: DemoSimulator | undefined;

  if (matchService && env.DEMO_SIMULATOR_ENABLED) {
    if (env.REDIS_URL) {
      redis = new Redis(env.REDIS_URL);
      simulator = new DemoSimulator(
        {
          lockClient: createRedisLockClient(redis),
          ingestNextDelivery: (matchId) =>
            matchService.ingestNextDelivery(
              matchId,
              undefined,
              Math.random,
              env.DEMO_CYCLE_PAUSE_MS,
            ),
          logger: app.log,
        },
        {
          matchId: 'demo',
          intervalMs: env.DEMO_BALL_INTERVAL_MS,
          cyclePauseMs: env.DEMO_CYCLE_PAUSE_MS,
        },
      );
      matchService.events.onBall((ball, context) => {
        if (ball.matchId === 'demo' && context.isMatchComplete) {
          simulator?.scheduleCyclePause();
        }
      });
    } else {
      app.log.warn(
        'REDIS_URL not set; skipping demo simulator to avoid unlocked multi-instance runs',
      );
    }
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down server');
    if (simulator) {
      await simulator.stop();
    }
    if (redis) {
      await redis.quit();
    }
    await app.close();
    if (pool) {
      await pool.end();
    }
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.listen({ port: env.PORT, host: env.HOST });
  simulator?.start();
}

main().catch((err: unknown) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
