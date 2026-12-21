import { randomUUID } from 'node:crypto';
import type { UserRole } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { QueryResult, QueryResultRow } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { verifyToken } from '../src/auth/jwt.js';
import { createAuthGuards } from '../src/auth/middleware.js';
import { hashPassword } from '../src/auth/password.js';
import type { QueryExecutor } from '../src/db/pool.js';

const TEST_JWT_SECRET = 'test-only-jwt-secret-value';

interface StoredUser {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
}

class InMemoryUserDb implements QueryExecutor {
  public readonly users = new Map<string, StoredUser>();

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: ReadonlyArray<unknown> = [],
  ): Promise<QueryResult<R>> {
    const normalized = text.replace(/\s+/g, ' ').trim().toUpperCase();

    if (normalized.startsWith('INSERT INTO USERS')) {
      const email = String(values[0]);
      const passwordHash = String(values[1]);
      const name = String(values[2]);
      const role: UserRole = values[3] === 'admin' ? 'admin' : 'fan';

      if (this.users.has(email)) {
        const error = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        error.code = '23505';
        throw error;
      }

      const record: StoredUser = {
        id: randomUUID(),
        email,
        password_hash: passwordHash,
        name,
        role,
      };
      this.users.set(email, record);

      return {
        command: 'INSERT',
        rowCount: 1,
        oid: 0,
        fields: [],
        rows: [
          {
            id: record.id,
            email: record.email,
            name: record.name,
            role: record.role,
          } as unknown as R,
        ],
      };
    }

    if (normalized.startsWith('SELECT ID, EMAIL, NAME, ROLE, PASSWORD_HASH FROM USERS')) {
      const email = String(values[0]);
      const record = this.users.get(email);
      return {
        command: 'SELECT',
        rowCount: record ? 1 : 0,
        oid: 0,
        fields: [],
        rows: record ? [record as unknown as R] : [],
      };
    }

    throw new Error(`Unexpected query in InMemoryUserDb: ${text}`);
  }
}

async function createTestApp(db: InMemoryUserDb): Promise<FastifyInstance> {
  const app = await buildApp({
    serveStatic: false,
    pool: db,
    jwtSecret: TEST_JWT_SECRET,
  });
  const guards = createAuthGuards(TEST_JWT_SECRET);

  app.get('/api/test/protected', { preHandler: [guards.requireAuth] }, async (request) => {
    return { user: request.user };
  });

  app.post(
    '/api/test/admin-only',
    { preHandler: [guards.requireAuth, guards.requireRole('admin')] },
    async (request) => {
      return { ok: true, role: request.user?.role };
    },
  );

  app.post(
    '/api/test/admin-standalone',
    { preHandler: [guards.requireRole('admin')] },
    async () => {
      return { ok: true };
    },
  );

  return app;
}

describe('auth routes and guards', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('signs up a new user as fan, hashes password, and returns 201 with valid JWT', async () => {
    const db = new InMemoryUserDb();
    app = await createTestApp(db);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: '  Priya@Example.com  ',
        password: 'test-password-123',
        name: 'Priya',
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<{
      token: string;
      user: { id: string; email: string; name: string; role: string };
    }>();
    expect(body.user.email).toBe('priya@example.com');
    expect(body.user.name).toBe('Priya');
    expect(body.user.role).toBe('fan');

    const stored = db.users.get('priya@example.com');
    expect(stored).toBeDefined();
    expect(stored?.password_hash).not.toBe('test-password-123');
    expect(stored?.password_hash.startsWith('$2')).toBe(true);

    const verified = verifyToken(body.token, TEST_JWT_SECRET);
    expect(verified).toEqual(body.user);
  });

  it('ignores role: "admin" in signup body and prevents role escalation', async () => {
    const db = new InMemoryUserDb();
    app = await createTestApp(db);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'attacker@example.com',
        password: 'test-password-123',
        name: 'Attacker',
        role: 'admin',
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<{ token: string; user: { role: string } }>();
    expect(body.user.role).toBe('fan');
    expect(verifyToken(body.token, TEST_JWT_SECRET).role).toBe('fan');

    const adminRes = await app.inject({
      method: 'POST',
      url: '/api/test/admin-only',
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(adminRes.statusCode).toBe(403);
  });

  it('returns 409 on duplicate email signup (case-insensitive)', async () => {
    const db = new InMemoryUserDb();
    app = await createTestApp(db);

    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'fan@example.com', password: 'test-password-123', name: 'Fan' },
    });
    expect(first.statusCode).toBe(201);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'FAN@example.com', password: 'other-password-456', name: 'Fan 2' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ error: 'Email already exists' });
  });

  it('returns 400 on invalid signup and login payloads', async () => {
    const db = new InMemoryUserDb();
    app = await createTestApp(db);

    const badSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'not-an-email', password: '123', name: '' },
    });
    expect(badSignup.statusCode).toBe(400);

    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(badLogin.statusCode).toBe(400);
  });

  it('logs in valid users with 200 and rejects invalid credentials with 401', async () => {
    const db = new InMemoryUserDb();
    const adminHash = await hashPassword('admin-test-pass');
    db.users.set('admin@krikbuzz.live', {
      id: randomUUID(),
      email: 'admin@krikbuzz.live',
      password_hash: adminHash,
      name: 'Admin',
      role: 'admin',
    });

    app = await createTestApp(db);

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ADMIN@krikbuzz.live', password: 'admin-test-pass' },
    });
    expect(okRes.statusCode).toBe(200);
    const body = okRes.json<{ token: string; user: { role: string } }>();
    expect(body.user.role).toBe('admin');
    expect(verifyToken(body.token, TEST_JWT_SECRET).role).toBe('admin');

    const wrongPass = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'admin@krikbuzz.live', password: 'wrong-password' },
    });
    expect(wrongPass.statusCode).toBe(401);

    const unknownEmail = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'nobody@krikbuzz.live', password: 'admin-test-pass' },
    });
    expect(unknownEmail.statusCode).toBe(401);
  });

  it('enforces 401 for missing/invalid tokens and 403 for wrong role', async () => {
    const db = new InMemoryUserDb();
    db.users.set('admin@krikbuzz.live', {
      id: randomUUID(),
      email: 'admin@krikbuzz.live',
      password_hash: await hashPassword('admin-test-pass'),
      name: 'Admin',
      role: 'admin',
    });

    app = await createTestApp(db);

    const noAuth = await app.inject({ method: 'GET', url: '/api/test/protected' });
    expect(noAuth.statusCode).toBe(401);

    const badScheme = await app.inject({
      method: 'GET',
      url: '/api/test/protected',
      headers: { authorization: 'Basic abc123' },
    });
    expect(badScheme.statusCode).toBe(401);

    const badToken = await app.inject({
      method: 'GET',
      url: '/api/test/protected',
      headers: { authorization: 'Bearer not-a-valid-jwt' },
    });
    expect(badToken.statusCode).toBe(401);

    const standaloneNoAuth = await app.inject({
      method: 'POST',
      url: '/api/test/admin-standalone',
    });
    expect(standaloneNoAuth.statusCode).toBe(401);

    const fanSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'fan@krikbuzz.live', password: 'fan-test-pass', name: 'Fan' },
    });
    const fanToken = fanSignup.json<{ token: string }>().token;

    const protectedOk = await app.inject({
      method: 'GET',
      url: '/api/test/protected',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    expect(protectedOk.statusCode).toBe(200);

    const fanForbidden = await app.inject({
      method: 'POST',
      url: '/api/test/admin-only',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    expect(fanForbidden.statusCode).toBe(403);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'admin@krikbuzz.live', password: 'admin-test-pass' },
    });
    const adminToken = adminLogin.json<{ token: string }>().token;

    const adminOk = await app.inject({
      method: 'POST',
      url: '/api/test/admin-only',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(adminOk.statusCode).toBe(200);
    expect(adminOk.json()).toEqual({ ok: true, role: 'admin' });
  });
});
