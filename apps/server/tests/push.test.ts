import type { BallPayload } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { QueryResult, QueryResultRow } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/jwt.js';
import type { QueryExecutor } from '../src/db/pool.js';
import { MatchEvents } from '../src/services/matchService.js';
import { PushService, type PushSenderFn } from '../src/services/pushService.js';

const TEST_JWT_SECRET = 'test-only-push-jwt-secret';
const TEST_VAPID_PUBLIC_KEY = 'test-vapid-public-key-value';

interface StoredSub {
  user_id: string | null;
  match_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function makeResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { command: '', rowCount: rows.length, oid: 0, fields: [], rows };
}

class InMemoryPushDb implements QueryExecutor {
  public readonly matches = new Set<string>(['demo']);
  public readonly subs = new Map<string, StoredSub>();

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: ReadonlyArray<unknown> = [],
  ): Promise<QueryResult<R>> {
    const sql = text.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('SELECT id FROM matches WHERE id = $1')) {
      const id = String(values[0]);
      return makeResult(this.matches.has(id) ? ([{ id }] as unknown as R[]) : []);
    }

    if (sql.startsWith('INSERT INTO push_subscriptions')) {
      const record: StoredSub = {
        user_id: values[0] === null ? null : String(values[0]),
        match_id: String(values[1]),
        endpoint: String(values[2]),
        p256dh: String(values[3]),
        auth: String(values[4]),
      };
      this.subs.set(record.endpoint, record);
      return makeResult<R>([]);
    }

    if (sql.startsWith('SELECT endpoint, p256dh, auth FROM push_subscriptions')) {
      const matchId = String(values[0]);
      const rows = Array.from(this.subs.values())
        .filter((s) => s.match_id === matchId)
        .map(({ endpoint, p256dh, auth }) => ({ endpoint, p256dh, auth }));
      return makeResult(rows as unknown as R[]);
    }

    if (sql.startsWith('DELETE FROM push_subscriptions WHERE endpoint = $1')) {
      this.subs.delete(String(values[0]));
      return makeResult<R>([]);
    }

    throw new Error(`Unexpected query: ${sql}`);
  }
}

function makeBall(isWicket: boolean, seq = 1): BallPayload {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    cycleId: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    isLegal: true,
    runsBatter: isWicket ? 0 : 4,
    runsExtras: 0,
    extraType: 'none',
    isWicket,
    wicketType: isWicket ? 'bowled' : null,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    commentary: null,
    scoreboard: { runs: 4, wickets: isWicket ? 1 : 0, overs: '0.1', runRate: 24, target: null },
    createdAt: '2026-12-26T12:00:00.000Z',
  };
}

describe('VAPID Web Push endpoints and non-blocking wicket delivery', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('exposes VAPID public key and validates/upserts push subscriptions', async () => {
    const db = new InMemoryPushDb();
    const pushService = new PushService({
      pool: db,
      vapidPublicKey: TEST_VAPID_PUBLIC_KEY,
      sender: vi.fn<PushSenderFn>(async () => {}),
    });

    app = await buildApp({ serveStatic: false, pushService, jwtSecret: TEST_JWT_SECRET });

    const keyRes = await app.inject({ method: 'GET', url: '/api/push/vapid-public-key' });
    expect(keyRes.statusCode).toBe(200);
    expect(keyRes.json()).toEqual({ publicKey: TEST_VAPID_PUBLIC_KEY });

    const badRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/push-subscribe',
      payload: { endpoint: 'not-a-url', keys: { p256dh: '', auth: '' } },
    });
    expect(badRes.statusCode).toBe(400);

    const missingMatch = await app.inject({
      method: 'POST',
      url: '/api/matches/nope/push-subscribe',
      payload: {
        endpoint: 'https://push.example/sub/1',
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      },
    });
    expect(missingMatch.statusCode).toBe(404);

    // Anonymous subscription allowed (user_id null)
    const anonRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/push-subscribe',
      payload: {
        endpoint: 'https://push.example/sub/1',
        keys: { p256dh: 'p256dh-1', auth: 'auth-1' },
      },
    });
    expect(anonRes.statusCode).toBe(201);
    expect(anonRes.json()).toEqual({ subscribed: true });
    expect(db.subs.get('https://push.example/sub/1')?.user_id).toBeNull();

    // Authenticated re-subscribe upserts user_id cleanly
    const fanToken = signToken(
      {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'fan@example.com',
        name: 'Fan',
        role: 'fan',
      },
      TEST_JWT_SECRET,
    );
    const authRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/push-subscribe',
      headers: { authorization: `Bearer ${fanToken}` },
      payload: {
        endpoint: 'https://push.example/sub/1',
        keys: { p256dh: 'p256dh-2', auth: 'auth-2' },
      },
    });
    expect(authRes.statusCode).toBe(201);
    expect(db.subs.size).toBe(1);
    expect(db.subs.get('https://push.example/sub/1')?.user_id).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it('dispatches wicket pushes asynchronously without blocking ball broadcast and prunes 410 subscriptions', async () => {
    const db = new InMemoryPushDb();
    db.subs.set('https://push.example/active', {
      user_id: null,
      match_id: 'demo',
      endpoint: 'https://push.example/active',
      p256dh: 'key-a',
      auth: 'auth-a',
    });
    db.subs.set('https://push.example/stale', {
      user_id: null,
      match_id: 'demo',
      endpoint: 'https://push.example/stale',
      p256dh: 'key-b',
      auth: 'auth-b',
    });

    const delivered: Array<{ endpoint: string; payload: string }> = [];
    const sender = vi.fn<PushSenderFn>(async (sub, payload) => {
      await new Promise((r) => setTimeout(r, 80));
      if (sub.endpoint.endsWith('/stale')) {
        const err = new Error('Gone') as Error & { statusCode: number };
        err.statusCode = 410;
        throw err;
      }
      delivered.push({ endpoint: sub.endpoint, payload });
    });

    const pushService = new PushService({
      pool: db,
      vapidPublicKey: TEST_VAPID_PUBLIC_KEY,
      sender,
    });

    // Non-wicket ball does not trigger push
    expect(await pushService.sendWicketNotifications(makeBall(false, 1))).toEqual({
      sent: 0,
      pruned: 0,
    });
    expect(sender).not.toHaveBeenCalled();

    // triggerWicketPush returns immediately while slow sender runs in background
    const events = new MatchEvents();
    const broadcasted: number[] = [];
    events.onBall((ball) => {
      broadcasted.push(ball.seq);
      pushService.triggerWicketPush(ball);
    });

    const start = Date.now();
    events.emitBall(makeBall(true, 2), {
      isOverComplete: false,
      isInningsComplete: false,
      isMatchComplete: false,
    });
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(40);
    expect(broadcasted).toEqual([2]);
    expect(delivered).toHaveLength(0);

    // Wait for async dispatch to complete
    await new Promise((r) => setTimeout(r, 150));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.endpoint).toBe('https://push.example/active');
    expect(JSON.parse(delivered[0]?.payload ?? '{}')).toMatchObject({
      title: 'WICKET! R. Sharma is bowled',
      matchId: 'demo',
      seq: 2,
    });
    expect(db.subs.has('https://push.example/stale')).toBe(false);
    expect(db.subs.has('https://push.example/active')).toBe(true);
  });
});
