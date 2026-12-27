import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { AskService, createLlmAskFn } from './services/askService.js';
import { createAudienceTracker } from './services/audienceTracker.js';
import { ChatService } from './services/chatService.js';
import { CommentaryService, createLlmCommentaryGenerator } from './services/commentaryService.js';
import { createRedisLockClient, DemoSimulator } from './services/demoSimulator.js';
import {
  createLlmSummaryGenerator,
  InningsSummaryService,
} from './services/inningsSummaryService.js';
import { MatchService } from './services/matchService.js';
import { createLlmModerator, createModerationService } from './services/moderationService.js';
import { PredictionService } from './services/predictionService.js';
import { PushService } from './services/pushService.js';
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
    redisSub = redis.duplicate({ enableReadyCheck: false });
    pubSub = createRedisPubSub(redis, redisSub);
  }

  const fallbackProvider =
    env.LLM_FALLBACK_PROVIDER && env.LLM_FALLBACK_API_KEY && env.LLM_FALLBACK_MODEL
      ? {
          provider: env.LLM_FALLBACK_PROVIDER,
          apiKey: env.LLM_FALLBACK_API_KEY,
          model: env.LLM_FALLBACK_MODEL,
        }
      : undefined;

  const audienceTracker = createAudienceTracker({ redis });
  const markMatchActive = (matchId: string): Promise<void> =>
    audienceTracker.markMatchActive(matchId);

  const chatRateLimiter = redis ? createRedisRateLimiter(redis) : undefined;
  const llmModerator = env.LLM_API_KEY
    ? createLlmModerator({
        provider: env.LLM_PROVIDER,
        apiKey: env.LLM_API_KEY,
        model: env.LLM_MODEL_FAST,
        timeoutMs: env.LLM_TIMEOUT_MS,
        fallbackModels: env.LLM_FALLBACK_MODELS,
        fallbackProvider,
      })
    : undefined;
  const moderationService = createModerationService({
    llmModerator,
    timeoutMs: env.LLM_TIMEOUT_MS,
  });

  const llmAsk = env.LLM_API_KEY
    ? createLlmAskFn({
        provider: env.LLM_PROVIDER,
        apiKey: env.LLM_API_KEY,
        model: env.LLM_MODEL_ASK,
        fallbackModels: env.LLM_FALLBACK_MODELS,
        fallbackProvider,
      })
    : undefined;
  const askService = pool ? new AskService({ pool, llmAsk }) : undefined;
  const pushService = pool
    ? new PushService({
        pool,
        vapidSubject: env.VAPID_SUBJECT,
        vapidPublicKey: env.VAPID_PUBLIC_KEY,
        vapidPrivateKey: env.VAPID_PRIVATE_KEY,
      })
    : undefined;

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
    askService,
    pushService,
    onMatchActive: markMatchActive,
  });

  if (matchService && redis && pubSub) {
    wsHub = new WsHub({
      server: app.server,
      pubSub,
      loadBallsSince: (matchId, since) => matchService.getMatchBalls(matchId, since),
      onMatchActive: markMatchActive,
      logger: app.log,
    });
    await wsHub.start();

    const commentaryGenerator = env.LLM_API_KEY
      ? createLlmCommentaryGenerator({
          provider: env.LLM_PROVIDER,
          apiKey: env.LLM_API_KEY,
          model: env.LLM_MODEL_FAST,
          timeoutMs: 3000,
          fallbackModels: env.LLM_FALLBACK_MODELS,
          fallbackProvider,
          logger: app.log,
        })
      : undefined;
    const commentaryService = pool
      ? new CommentaryService({
          pool,
          generator: commentaryGenerator,
          publishCommentary: async (frame) => {
            await wsHub?.publish(frame.matchId, frame);
          },
          hasActiveAudience: (matchId) => audienceTracker.hasActiveAudience(matchId),
          timeoutMs: 3000,
          logger: app.log,
        })
      : undefined;

    const summaryGenerator = env.LLM_API_KEY
      ? createLlmSummaryGenerator({
          provider: env.LLM_PROVIDER,
          apiKey: env.LLM_API_KEY,
          model: env.LLM_MODEL_ASK,
          fallbackModels: env.LLM_FALLBACK_MODELS,
          fallbackProvider,
          logger: app.log,
        })
      : undefined;
    const inningsSummaryService = pool
      ? new InningsSummaryService({
          pool,
          generator: summaryGenerator,
          publishSummary: async (frame) => {
            await wsHub?.publish(frame.matchId, frame);
          },
          logger: app.log,
        })
      : undefined;

    matchService.events.onBall((ball, context) => {
      // Publish ball immediately BEFORE kicking off any async AI work.
      void wsHub?.publish(ball.matchId, ball).catch((err: unknown) => {
        app.log.error(
          { err, matchId: ball.matchId, seq: ball.seq },
          'Failed to publish ball frame',
        );
      });

      commentaryService?.trigger(ball);
      pushService?.triggerWicketPush(ball);

      if (context.isInningsComplete) {
        inningsSummaryService?.trigger(ball.matchId, ball.cycleId, ball.innings);
      }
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

      if (event.matchId === 'demo') {
        void matchService
          .pruneStaleCycles('demo', event.cycleId)
          .then((deletedCount) => {
            if (deletedCount > 0) {
              app.log.info(
                { matchId: event.matchId, cycleId: event.cycleId, deletedCount },
                'Pruned stale demo ball cycles',
              );
            }
          })
          .catch((err: unknown) => {
            app.log.error(
              { err, matchId: event.matchId, cycleId: event.cycleId },
              'Failed to prune stale demo ball cycles',
            );
          });
      }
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
