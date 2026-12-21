import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { healthResponseSchema, type HealthResponse } from '@krikbuzz/shared';
import Fastify, { type FastifyInstance } from 'fastify';

export interface BuildAppOptions {
  logger?: boolean;
  serveStatic?: boolean;
  webDistDir?: string;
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
