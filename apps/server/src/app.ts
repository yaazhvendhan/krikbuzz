import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { ChatFrame } from '@krikbuzz/shared';
import { healthResponseSchema, type HealthResponse } from '@krikbuzz/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { QueryExecutor } from './db/pool.js';
import { registerAskRoutes } from './routes/ask.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerMatchRoutes } from './routes/matches.js';
import { registerPredictionRoutes } from './routes/predictions.js';
import { registerPushRoutes } from './routes/push.js';
import type { AskService } from './services/askService.js';
import type { ChatService } from './services/chatService.js';
import type { MatchService } from './services/matchService.js';
import type { ModerationService } from './services/moderationService.js';
import type { PredictionService } from './services/predictionService.js';
import type { PushService } from './services/pushService.js';
import type { SlidingWindowRateLimiter } from './services/rateLimiter.js';

export interface BuildAppOptions {
  logger?: boolean;
  serveStatic?: boolean;
  webDistDir?: string;
  pool?: QueryExecutor;
  jwtSecret?: string;
  jwtExpiresIn?: string;
  matchService?: MatchService;
  predictionService?: PredictionService;
  chatService?: ChatService;
  chatRateLimiter?: SlidingWindowRateLimiter;
  moderationService?: ModerationService;
  publishChatFrame?: (matchId: string, frame: ChatFrame) => Promise<void>;
  askService?: AskService;
  pushService?: PushService;
  onMatchActive?: (matchId: string) => void | Promise<void>;
}

const DEFAULT_WEB_DIST_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url));

function isReservedPath(url: string): boolean {
  const pathname = url.split('?')[0] ?? url;
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/ws' ||
    pathname.startsWith('/ws/')
  );
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
  });

  app.get<{ Reply: HealthResponse }>('/api/health', async () => {
    return healthResponseSchema.parse({ status: 'ok' });
  });

  if (options.pool && options.jwtSecret) {
    await registerAuthRoutes(app, {
      pool: options.pool,
      jwtSecret: options.jwtSecret,
      jwtExpiresIn: options.jwtExpiresIn,
    });
  }

  if (options.matchService && options.jwtSecret) {
    await registerMatchRoutes(app, {
      matchService: options.matchService,
      jwtSecret: options.jwtSecret,
      onMatchActive: options.onMatchActive,
    });
  }

  if (options.predictionService && options.jwtSecret) {
    await registerPredictionRoutes(app, {
      predictionService: options.predictionService,
      jwtSecret: options.jwtSecret,
    });
  }

  if (
    options.chatService &&
    options.chatRateLimiter &&
    options.moderationService &&
    options.jwtSecret
  ) {
    await registerChatRoutes(app, {
      chatService: options.chatService,
      rateLimiter: options.chatRateLimiter,
      moderationService: options.moderationService,
      jwtSecret: options.jwtSecret,
      publishChatFrame: options.publishChatFrame,
      onMatchActive: options.onMatchActive,
    });
  }

  if (options.askService) {
    await registerAskRoutes(app, {
      askService: options.askService,
      onMatchActive: options.onMatchActive,
    });
  }

  if (options.pushService) {
    await registerPushRoutes(app, {
      pushService: options.pushService,
      jwtSecret: options.jwtSecret,
    });
  }

  const webDistDir = options.webDistDir ?? DEFAULT_WEB_DIST_DIR;
  const shouldServeStatic = options.serveStatic ?? process.env['NODE_ENV'] === 'production';
  const indexHtmlPath = join(webDistDir, 'index.html');
  const canServeStatic = shouldServeStatic && existsSync(indexHtmlPath);

  if (canServeStatic) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    if (isReservedPath(request.url)) {
      return reply.code(404).send({ error: 'Not Found' });
    }

    if (canServeStatic && (request.method === 'GET' || request.method === 'HEAD')) {
      return reply.sendFile('index.html');
    }

    return reply.code(404).send({ error: 'Not Found' });
  });

  return app;
}
