import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { ChatService } from './services/chatService.js';
import { createRedisLockClient, DemoSimulator } from './services/demoSimulator.js';
import { MatchService } from './services/matchService.js';
import { createLlmModerator, createModerationService } from './services/moderationService.js';
import { PredictionService } from './services/predictionService.js';
import { createRedisRateLimiter } from './services/rateLimiter.js';
import { WsHub } from './ws/hub.js';
import { createRedisPubSub, type WsPubSub } from './ws/pubsub.js';

async function main(): Promise<void> {
  const env = loadEnv();

  if (env.DATABASE_URL && !env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required when DATABASE_URL is configured');
  }

  const pool = env.DATABASE_URL ? createPool(env.DATABASE_URL) : undefined;
  const matchService = pool ? new MatchService(pool) : undefined;
  const predictionService = pool ? new PredictionService(pool) : undefined;
  const chatService = pool ? new ChatService(pool) : undefined;

  let redis: Redis | undefined;
  let redisSub: Redis | undefined;
  let pubSub: WsPubSub | undefined;
  let wsHub: WsHub | undefined;
  let simulator: DemoSimulator | undefined;

  if (matchService && env.REDIS_URL) {
    redis = new Redis(env.REDIS_URL);
    redisSub = redis.duplicate();
    pubSub = createRedisPubSub(redis, redisSub);
  }

  const chatRateLimiter = redis ? createRedisRateLimiter(redis) : undefined;
  const llmModerator = env.LLM_API_KEY
    ? createLlmModerator({
        provider: env.LLM_PROVIDER,
        apiKey: env.LLM_API_KEY,
        model: env.LLM_MODEL_FAST,
        timeoutMs: env.LLM_TIMEOUT_MS,
      })
    : undefined;
  const moderationService = createModerationService({
    llmModerator,
    timeoutMs: env.LLM_TIMEOUT_MS,
  });

  const app = await buildApp({
    logger: env.NODE_ENV !== 'test',
    serveStatic: env.NODE_ENV === 'production',
    webDistDir: env.WEB_DIST_DIR,
    pool,
    jwtSecret: env.JWT_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN,
    matchService,
    predictionService,
    chatService,
    chatRateLimiter,
    moderationService,
    publishChatFrame: async (matchId, frame) => {
      await wsHub?.publish(matchId, frame);
    },
  });

  if (matchService && redis && pubSub) {
    wsHub = new WsHub({
      server: app.server,
      pubSub,
      loadBallsSince: (matchId, since) => matchService.getMatchBalls(matchId, since),
      logger: app.log,
    });
    await wsHub.start();

    matchService.events.onBall((ball) => {
      void wsHub?.publish(ball.matchId, ball).catch((err: unknown) => {
        app.log.error(
          { err, matchId: ball.matchId, seq: ball.seq },
          'Failed to publish ball frame',
        );
      });
    });

    matchService.events.onMatchReset((event) => {
      void wsHub
        ?.publish(event.matchId, {
          type: 'match_reset',
          matchId: event.matchId,
          cycleId: event.cycleId,
        })
        .catch((err: unknown) => {
          app.log.error(
            { err, matchId: event.matchId, cycleId: event.cycleId },
            'Failed to publish match_reset frame',
          );
        });
    });

    matchService.events.onLeaderboardUpdate((event) => {
      void wsHub
        ?.publish(event.matchId, {
          type: 'leaderboard_update',
          matchId: event.matchId,
          innings: event.innings,
          over: event.over,
        })
        .catch((err: unknown) => {
          app.log.error(
            { err, matchId: event.matchId, innings: event.innings, over: event.over },
            'Failed to publish leaderboard_update frame',
          );
        });
    });

    if (env.DEMO_SIMULATOR_ENABLED) {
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
    }
  } else if (matchService && !env.REDIS_URL) {
    app.log.warn(
      'REDIS_URL not set; skipping WebSocket pub/sub hub and demo simulator to avoid non-distributed runs',
    );
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down server');
    if (simulator) {
      await simulator.stop();
    }
    if (wsHub) {
      await wsHub.close();
    }
    if (pubSub) {
      await pubSub.close();
    }
    if (redisSub) {
      await redisSub.quit();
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
