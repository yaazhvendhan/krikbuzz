import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('GET /api/health', () => {
  it('returns 200 with { status: "ok" }', async () => {
    const app = await buildApp({ serveStatic: false });

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/health',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });
});

describe('static SPA serving and fallback exclusions', () => {
  let staticDir: string;

  beforeAll(() => {
    staticDir = mkdtempSync(join(tmpdir(), 'krikbuzz-web-dist-'));
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><body>Krikbuzz SPA</body></html>',
    );
    writeFileSync(join(staticDir, 'app.js'), 'console.log("krikbuzz");');
  });

  afterAll(() => {
    rmSync(staticDir, { recursive: true, force: true });
  });

  it('serves static files and falls back to index.html for client routes while excluding /api/* and /ws', async () => {
    const app = await buildApp({
      serveStatic: true,
      webDistDir: staticDir,
    });

    try {
      const assetRes = await app.inject({ method: 'GET', url: '/app.js' });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.body).toContain('console.log("krikbuzz")');

      const spaRes = await app.inject({ method: 'GET', url: '/matches/demo' });
      expect(spaRes.statusCode).toBe(200);
      expect(spaRes.body).toContain('Krikbuzz SPA');

      const apiNotFound = await app.inject({ method: 'GET', url: '/api/does-not-exist' });
      expect(apiNotFound.statusCode).toBe(404);
      expect(apiNotFound.json()).toEqual({ error: 'Not Found' });

      const wsNotFound = await app.inject({ method: 'GET', url: '/ws?matchId=demo' });
      expect(wsNotFound.statusCode).toBe(404);
      expect(wsNotFound.json()).toEqual({ error: 'Not Found' });
    } finally {
      await app.close();
    }
  });
});
