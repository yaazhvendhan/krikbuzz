import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';

async function main(): Promise<void> {
  const env = loadEnv();

  if (env.DATABASE_URL && !env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required when DATABASE_URL is configured');
  }

  const pool = env.DATABASE_URL ? createPool(env.DATABASE_URL) : undefined;
  const app = await buildApp({
    logger: env.NODE_ENV !== 'test',
    serveStatic: env.NODE_ENV === 'production',
    webDistDir: env.WEB_DIST_DIR,
    pool,
    jwtSecret: env.JWT_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN,
  });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down server');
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
}

main().catch((err: unknown) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
