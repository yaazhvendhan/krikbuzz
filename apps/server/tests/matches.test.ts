import type { BallPayload, ExtraType, MatchStatus } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/jwt.js';
import type { TransactionalPool } from '../src/db/pool.js';
import { DemoSimulator, type DistributedLockClient } from '../src/services/demoSimulator.js';
import { MatchService } from '../src/services/matchService.js';

const TEST_JWT_SECRET = 'test-only-matches-jwt-secret';

interface StoredMatch {
  id: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  current_cycle: number;
  current_innings: 1 | 2;
  overs_limit: number;
}

interface StoredBall {
  seq: number;
  match_id: string;
  cycle_id: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_batter: number;
  runs_extras: number;
  extra_type: ExtraType;
  is_wicket: boolean;
  wicket_type: string | null;
  batter: string;
  bowler: string;
  commentary: string | null;
  created_at: Date;
}

function makeResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { command: '', rowCount: rows.length, oid: 0, fields: [], rows };
}

class InMemoryMatchDb implements TransactionalPool {
  public readonly matches = new Map<string, StoredMatch>();
  public readonly balls: StoredBall[] = [];
  private nextSeq = 1;
  public cyclePauseActive = false;

  constructor(initialMatch?: StoredMatch) {
    if (initialMatch) {
      this.matches.set(initialMatch.id, { ...initialMatch });
    }
  }

  async connect(): Promise<PoolClient> {
    return {
      query: <R extends QueryResultRow = QueryResultRow>(
        text: string,
        values?: ReadonlyArray<unknown>,
      ) => this.query<R>(text, values),
      release: () => {
        // no-op
      },
    } as unknown as PoolClient;
  }

  async end(): Promise<void> {
    // no-op
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: ReadonlyArray<unknown> = [],
  ): Promise<QueryResult<R>> {
    const sql = text.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('BEGIN') || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return makeResult<R>([]);
    }

    if (sql.includes('FROM matches ORDER BY id ASC')) {
      const rows = Array.from(this.matches.values()).sort((a, b) => a.id.localeCompare(b.id));
      return makeResult(rows as unknown as R[]);
    }

    if (sql.startsWith('SELECT id FROM matches WHERE id = $1')) {
      const match = this.matches.get(String(values[0]));
      return makeResult(match ? ([{ id: match.id }] as unknown as R[]) : []);
    }

    if (sql.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
      const match = this.matches.get(String(values[0]));
      return makeResult(
        match ? ([{ ...match, cycle_pause_active: this.cyclePauseActive }] as unknown as R[]) : [],
      );
    }

    if (sql.startsWith('SELECT status FROM matches WHERE id = $1')) {
      const match = this.matches.get(String(values[0]));
      return makeResult(match ? ([{ status: match.status }] as unknown as R[]) : []);
    }

    if (sql.startsWith('SELECT MAX(seq) AS latest_seq FROM balls WHERE match_id = $1')) {
      const matchId = String(values[0]);
      const matching = this.balls.filter((b) => b.match_id === matchId);
      const maxSeq = matching.length > 0 ? Math.max(...matching.map((b) => b.seq)) : null;
      return makeResult([{ latest_seq: maxSeq } as unknown as R]);
    }

    if (sql.includes('FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC')) {
      const matchId = String(values[0]);
      const since = Number(values[1]);
      const rows = this.balls
        .filter((b) => b.match_id === matchId && b.seq > since)
        .sort((a, b) => a.seq - b.seq);
      return makeResult(rows as unknown as R[]);
    }

    if (sql.includes('FROM balls WHERE match_id = $1 AND cycle_id = $2 ORDER BY seq ASC')) {
      const matchId = String(values[0]);
      const cycleId = Number(values[1]);
      const rows = this.balls
        .filter((b) => b.match_id === matchId && b.cycle_id === cycleId)
        .sort((a, b) => a.seq - b.seq);
      return makeResult(rows as unknown as R[]);
    }

    if (
      sql.includes('FROM balls WHERE match_id = $1 AND cycle_id = ANY($2::int[]) ORDER BY seq ASC')
    ) {
      const matchId = String(values[0]);
      const cycles = new Set(values[1] as number[]);
      const rows = this.balls
        .filter((b) => b.match_id === matchId && cycles.has(b.cycle_id))
        .sort((a, b) => a.seq - b.seq);
      return makeResult(rows as unknown as R[]);
    }

    if (sql.startsWith('INSERT INTO balls')) {
      const row: StoredBall = {
        seq: this.nextSeq++,
        match_id: String(values[0]),
        cycle_id: Number(values[1]),
        innings: Number(values[2]) as 1 | 2,
        over_num: Number(values[3]),
        ball_in_over: Number(values[4]),
        is_legal: Boolean(values[5]),
        runs_batter: Number(values[6]),
        runs_extras: Number(values[7]),
        extra_type: values[8] as ExtraType,
        is_wicket: Boolean(values[9]),
        wicket_type: values[10] === null ? null : String(values[10]),
        batter: String(values[11]),
        bowler: String(values[12]),
        commentary: null,
        created_at: new Date(),
      };
      this.balls.push(row);
      return makeResult([{ ...row, seq: String(row.seq) } as unknown as R]);
    }

    if (sql.startsWith('UPDATE matches')) {
      const match = this.matches.get(String(values[3]));
      if (match) {
        match.status = values[0] as MatchStatus;
        match.current_cycle = Number(values[1]);
        match.current_innings = Number(values[2]) as 1 | 2;
      }
      return makeResult<R>([]);
    }

    if (sql.startsWith('WITH actual AS')) {
      return makeResult<R>([]);
    }

    throw new Error(`Unexpected query: ${sql}`);
  }
}

class InMemoryLockClient implements DistributedLockClient {
  private owner: string | null = null;
  public acquireCalls: Array<{ key: string; ownerId: string; ttlMs: number }> = [];

  async acquire(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
    this.acquireCalls.push({ key, ownerId, ttlMs });
    if (this.owner === null) {
      this.owner = ownerId;
      return true;
    }
    return false;
  }

  async renew(_key: string, ownerId: string, _ttlMs: number): Promise<boolean> {
    return this.owner === ownerId;
  }

  async release(_key: string, ownerId: string): Promise<void> {
    if (this.owner === ownerId) {
      this.owner = null;
    }
  }
}

describe('matches REST routes and monotonic seq looping', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  const adminToken = signToken(
    {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'admin@krikbuzz.live',
      name: 'Admin',
      role: 'admin',
    },
    TEST_JWT_SECRET,
  );
  const fanToken = signToken(
    {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'fan@krikbuzz.live',
      name: 'Fan',
      role: 'fan',
    },
    TEST_JWT_SECRET,
  );

  it('waits for the persisted cycle pause after a simulator handoff', async () => {
    const db = new InMemoryMatchDb({
      id: 'demo',
      team_a: 'Mumbai Mavericks',
      team_b: 'Bengaluru Blazers',
      status: 'completed',
      current_cycle: 1,
      current_innings: 2,
      overs_limit: 1,
    });
    const service = new MatchService(db);
    db.cyclePauseActive = true;
    expect(
      await service.ingestNextDelivery('demo', { runsBatter: 1 }, Math.random, 6000),
    ).toBeNull();
    expect(db.balls).toHaveLength(0);
    db.cyclePauseActive = false;
    const ball = await service.ingestNextDelivery('demo', { runsBatter: 1 }, Math.random, 6000);
    expect(ball?.cycleId).toBe(2);
    expect(ball?.seq).toBe(1);
  });

  it('enforces 401/403 on POST /api/matches/:id/simulate and allows admin', async () => {
    const db = new InMemoryMatchDb({
      id: 'demo',
      team_a: 'Mumbai Mavericks',
      team_b: 'Bengaluru Blazers',
      status: 'live',
      current_cycle: 1,
      current_innings: 1,
      overs_limit: 1,
    });
    const service = new MatchService(db);
    app = await buildApp({ serveStatic: false, matchService: service, jwtSecret: TEST_JWT_SECRET });

    const unauth = await app.inject({ method: 'POST', url: '/api/matches/demo/simulate' });
    expect(unauth.statusCode).toBe(401);

    const fanRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    expect(fanRes.statusCode).toBe(403);

    const adminRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { runsBatter: 4 },
    });
    expect(adminRes.statusCode).toBe(201);
    const body = adminRes.json<{ ball: BallPayload }>();
    expect(body.ball.seq).toBe(1);
    expect(body.ball.runsBatter).toBe(4);
    expect(body.ball.scoreboard.overs).toBe('0.1');

    const badOverride = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { extraType: 'wide', runsBatter: 4 },
    });
    expect(badOverride.statusCode).toBe(400);

    const missingMatch = await app.inject({
      method: 'POST',
      url: '/api/matches/unknown/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(missingMatch.statusCode).toBe(404);
  });

  it('lists matches, loops across cycles with strictly monotonic seq, and filters ?since=', async () => {
    const db = new InMemoryMatchDb({
      id: 'demo',
      team_a: 'Mumbai Mavericks',
      team_b: 'Bengaluru Blazers',
      status: 'live',
      current_cycle: 1,
      current_innings: 1,
      overs_limit: 1,
    });
    const service = new MatchService(db);
    const emittedSeqs: number[] = [];
    const emittedResets: number[] = [];
    service.events.onBall((ball) => emittedSeqs.push(ball.seq));
    service.events.onMatchReset((evt) => emittedResets.push(evt.cycleId));

    app = await buildApp({ serveStatic: false, matchService: service, jwtSecret: TEST_JWT_SECRET });

    // Innings 1: 6 legal balls (6 x 1 = 6 runs, target = 7)
    for (let i = 0; i < 6; i += 1) {
      await service.ingestNextDelivery('demo', { runsBatter: 1 });
    }
    // Innings 2: chase target in 2 balls (4 + 4 = 8 >= 7) -> match completed
    await service.ingestNextDelivery('demo', { runsBatter: 4 });
    const matchEndBall = await service.ingestNextDelivery('demo', { runsBatter: 4 });
    expect(matchEndBall?.scoreboard.runs).toBe(8);
    expect(matchEndBall?.scoreboard.target).toBe(7);

    // Next delivery loops into cycle 2 without resetting seq
    const cycle2Ball = await service.ingestNextDelivery('demo', { runsBatter: 6 });
    expect(cycle2Ball?.cycleId).toBe(2);
    expect(cycle2Ball?.innings).toBe(1);
    expect(cycle2Ball?.seq).toBe(9);
    expect(cycle2Ball?.scoreboard.runs).toBe(6);
    expect(cycle2Ball?.scoreboard.target).toBeNull();
    expect(emittedSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(emittedResets).toEqual([2]);

    const matchesRes = await app.inject({ method: 'GET', url: '/api/matches' });
    expect(matchesRes.statusCode).toBe(200);
    const matchesBody = matchesRes.json<{
      matches: Array<{
        id: string;
        currentCycle: number;
        latestSeq: number;
        scoreboard: { runs: number };
      }>;
    }>();
    expect(matchesBody.matches[0]?.id).toBe('demo');
    expect(matchesBody.matches[0]?.currentCycle).toBe(2);
    expect(matchesBody.matches[0]?.latestSeq).toBe(9);
    expect(matchesBody.matches[0]?.scoreboard.runs).toBe(6);

    const sinceRes = await app.inject({ method: 'GET', url: '/api/matches/demo/balls?since=6' });
    expect(sinceRes.statusCode).toBe(200);
    const sinceBody = sinceRes.json<{ balls: BallPayload[] }>();
    expect(sinceBody.balls.map((b) => b.seq)).toEqual([7, 8, 9]);
    expect(sinceBody.balls.map((b) => b.cycleId)).toEqual([1, 1, 2]);
    expect(sinceBody.balls[0]?.scoreboard.target).toBe(7);
    expect(sinceBody.balls[2]?.scoreboard.target).toBeNull();

    const badSince = await app.inject({ method: 'GET', url: '/api/matches/demo/balls?since=-1' });
    expect(badSince.statusCode).toBe(400);

    const missingMatch = await app.inject({
      method: 'GET',
      url: '/api/matches/nope/balls?since=0',
    });
    expect(missingMatch.statusCode).toBe(404);
  });
});

describe('demo simulator Redis distributed lock', () => {
  it('ensures only the lock holder bowls balls and fails over on release', async () => {
    const db = new InMemoryMatchDb({
      id: 'demo',
      team_a: 'Mumbai Mavericks',
      team_b: 'Bengaluru Blazers',
      status: 'live',
      current_cycle: 1,
      current_innings: 1,
      overs_limit: 5,
    });
    const service = new MatchService(db);
    const lockClient = new InMemoryLockClient();

    let currentTime = 0;
    const sim1 = new DemoSimulator(
      {
        lockClient,
        ingestNextDelivery: (id) => service.ingestNextDelivery(id, { runsBatter: 1 }),
      },
      { instanceId: 'inst-1', cyclePauseMs: 6000, now: () => currentTime },
    );
    const sim2 = new DemoSimulator(
      {
        lockClient,
        ingestNextDelivery: (id) => service.ingestNextDelivery(id, { runsBatter: 2 }),
      },
      { instanceId: 'inst-2', cyclePauseMs: 6000, now: () => currentTime },
    );

    expect(await sim1.tick()).toBe(true);
    expect(lockClient.acquireCalls[0]).toEqual({
      key: 'sim:demo:lock',
      ownerId: 'inst-1',
      ttlMs: 4500,
    });
    expect(await sim2.tick()).toBe(false);
    expect(db.balls).toHaveLength(1);
    expect(db.balls[0]?.runs_batter).toBe(1);

    // Pause for 6s after match completion skips ticks until pause elapses
    sim1.scheduleCyclePause();
    currentTime = 3000;
    expect(await sim1.tick()).toBe(false);
    expect(db.balls).toHaveLength(1);
    currentTime = 6000;
    expect(await sim1.tick()).toBe(true);
    expect(db.balls).toHaveLength(2);

    // Failover: when sim1 stops and releases the lock, sim2 takes over
    await sim1.stop();
    expect(await sim2.tick()).toBe(true);
    expect(db.balls).toHaveLength(3);
    expect(db.balls[2]?.runs_batter).toBe(2);
    expect(db.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
  });
});
