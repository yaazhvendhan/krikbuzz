import { randomUUID } from 'node:crypto';
import type {
  ExtraType,
  LeaderboardResponse,
  MatchStatus,
  PredictionBucket,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/jwt.js';
import type { TransactionalPool } from '../src/db/pool.js';
import { calculatePredictionPoints, runsToBucket } from '../src/domain/predictions.js';
import { MatchService } from '../src/services/matchService.js';
import { PredictionService } from '../src/services/predictionService.js';

const TEST_JWT_SECRET = 'test-only-predictions-jwt-secret';

interface StoredUser {
  id: string;
  name: string;
}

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

interface StoredPrediction {
  id: string;
  match_id: string;
  cycle_id: number;
  user_id: string;
  innings: 1 | 2;
  over_num: number;
  bucket: PredictionBucket;
  points_awarded: number | null;
  created_at: Date;
}

function makeResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { command: '', rowCount: rows.length, oid: 0, fields: [], rows };
}

class InMemoryPredictionDb implements TransactionalPool {
  public readonly users = new Map<string, StoredUser>();
  public readonly matches = new Map<string, StoredMatch>();
  public readonly balls: StoredBall[] = [];
  public readonly predictions: StoredPrediction[] = [];
  private nextSeq = 1;

  constructor(match: StoredMatch, users: StoredUser[]) {
    this.matches.set(match.id, { ...match });
    for (const user of users) {
      this.users.set(user.id, user);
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

    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return makeResult<R>([]);
    }

    if (sql.startsWith('SELECT id FROM matches WHERE id = $1')) {
      const match = this.matches.get(String(values[0]));
      return makeResult(match ? ([{ id: match.id }] as unknown as R[]) : []);
    }

    if (sql.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
      const match = this.matches.get(String(values[0]));
      return makeResult(match ? ([{ ...match, cycle_pause_active: false }] as unknown as R[]) : []);
    }

    if (sql.startsWith('SELECT 1 AS exists FROM balls')) {
      const [matchId, cycleId, innings, overNum] = values;
      const found = this.balls.some(
        (b) =>
          b.match_id === String(matchId) &&
          b.cycle_id === Number(cycleId) &&
          b.innings === Number(innings) &&
          b.over_num === Number(overNum),
      );
      return makeResult(found ? ([{ exists: 1 }] as unknown as R[]) : []);
    }

    if (sql.startsWith('INSERT INTO predictions')) {
      const matchId = String(values[0]);
      const cycleId = Number(values[1]);
      const userId = String(values[2]);
      const innings = Number(values[3]) as 1 | 2;
      const overNum = Number(values[4]);
      const bucket = values[5] as PredictionBucket;

      const duplicate = this.predictions.some(
        (p) =>
          p.match_id === matchId &&
          p.cycle_id === cycleId &&
          p.user_id === userId &&
          p.innings === innings &&
          p.over_num === overNum,
      );
      if (duplicate) {
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        err.code = '23505';
        throw err;
      }

      const row: StoredPrediction = {
        id: randomUUID(),
        match_id: matchId,
        cycle_id: cycleId,
        user_id: userId,
        innings,
        over_num: overNum,
        bucket,
        points_awarded: null,
        created_at: new Date(),
      };
      this.predictions.push(row);
      return makeResult([row as unknown as R]);
    }

    if (sql.startsWith('WITH actual AS')) {
      const matchId = String(values[0]);
      const cycleId = Number(values[1]);
      const innings = Number(values[2]) as 1 | 2;
      const overNum = Number(values[3]);

      const totalRuns = this.balls
        .filter(
          (b) =>
            b.match_id === matchId &&
            b.cycle_id === cycleId &&
            b.innings === innings &&
            b.over_num === overNum,
        )
        .reduce((sum, b) => sum + b.runs_batter + b.runs_extras, 0);

      const updated: Array<{ id: string }> = [];
      for (const pred of this.predictions) {
        if (
          pred.match_id === matchId &&
          pred.cycle_id === cycleId &&
          pred.innings === innings &&
          pred.over_num === overNum &&
          pred.points_awarded === null
        ) {
          pred.points_awarded = calculatePredictionPoints(totalRuns, pred.bucket);
          updated.push({ id: pred.id });
        }
      }
      return makeResult(updated as unknown as R[]);
    }

    if (sql.includes('FROM predictions p INNER JOIN users u')) {
      const matchId = String(values[0]);
      const byUser = new Map<
        string,
        {
          user_id: string;
          name: string;
          points: number;
          predictions_count: number;
          exact_hits: number;
        }
      >();

      for (const pred of this.predictions) {
        if (pred.match_id !== matchId) {
          continue;
        }
        const user = this.users.get(pred.user_id);
        if (!user) {
          continue;
        }
        let agg = byUser.get(pred.user_id);
        if (!agg) {
          agg = {
            user_id: user.id,
            name: user.name,
            points: 0,
            predictions_count: 0,
            exact_hits: 0,
          };
          byUser.set(pred.user_id, agg);
        }
        agg.points += pred.points_awarded ?? 0;
        agg.predictions_count += 1;
        if (pred.points_awarded === 10) {
          agg.exact_hits += 1;
        }
      }

      const rows = Array.from(byUser.values()).sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        if (b.exact_hits !== a.exact_hits) return b.exact_hits - a.exact_hits;
        return a.name.localeCompare(b.name);
      });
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

    throw new Error(`Unexpected query: ${sql}`);
  }
}

describe('prediction bucket scoring unit tests', () => {
  it('maps runs to buckets and awards 10/3/0 points correctly', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');
    expect(runsToBucket(36)).toBe('11+');

    expect(calculatePredictionPoints(4, '0-5')).toBe(10);
    expect(calculatePredictionPoints(4, '6-10')).toBe(3);
    expect(calculatePredictionPoints(4, '11+')).toBe(0);

    expect(calculatePredictionPoints(8, '6-10')).toBe(10);
    expect(calculatePredictionPoints(8, '0-5')).toBe(3);
    expect(calculatePredictionPoints(8, '11+')).toBe(3);

    expect(calculatePredictionPoints(15, '11+')).toBe(10);
    expect(calculatePredictionPoints(15, '6-10')).toBe(3);
    expect(calculatePredictionPoints(15, '0-5')).toBe(0);
  });
});

describe('predictions routes, locking, concurrency, and leaderboard', () => {
  let app: FastifyInstance | undefined;

  const priya = { id: '11111111-1111-4111-8111-111111111111', name: 'Priya' };
  const arjun = { id: '22222222-2222-4222-8222-222222222222', name: 'Arjun' };
  const kavya = { id: '33333333-3333-4333-8333-333333333333', name: 'Kavya' };

  const tokenFor = (u: StoredUser) =>
    signToken(
      { id: u.id, email: `${u.name.toLowerCase()}@example.com`, name: u.name, role: 'fan' },
      TEST_JWT_SECRET,
    );

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('allows 1 and returns 409 for the other 4 when 5 predictions fire in parallel', async () => {
    const db = new InMemoryPredictionDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 5,
      },
      [priya],
    );
    const matchService = new MatchService(db);
    const predictionService = new PredictionService(db);
    app = await buildApp({
      serveStatic: false,
      matchService,
      predictionService,
      jwtSecret: TEST_JWT_SECRET,
    });

    const token = tokenFor(priya);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app!.inject({
          method: 'POST',
          url: '/api/matches/demo/predictions',
          headers: { authorization: `Bearer ${token}` },
          payload: { innings: 1, over: 1, bucket: '6-10' },
        }),
      ),
    );

    const statusCodes = responses.map((r) => r.statusCode);
    expect(statusCodes.filter((c) => c === 201)).toHaveLength(1);
    expect(statusCodes.filter((c) => c === 409)).toHaveLength(4);
    expect(db.predictions).toHaveLength(1);
  });

  it('enforces auth, validation, over locking (even on extras), and past innings locking', async () => {
    const db = new InMemoryPredictionDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 1,
      },
      [priya],
    );
    const matchService = new MatchService(db);
    const predictionService = new PredictionService(db);
    app = await buildApp({
      serveStatic: false,
      matchService,
      predictionService,
      jwtSecret: TEST_JWT_SECRET,
    });

    const token = tokenFor(priya);

    const unauth = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      payload: { innings: 1, over: 1, bucket: '0-5' },
    });
    expect(unauth.statusCode).toBe(401);

    const badBucket = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${token}` },
      payload: { innings: 1, over: 1, bucket: '20+' },
    });
    expect(badBucket.statusCode).toBe(400);

    const overOutOfRange = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${token}` },
      payload: { innings: 1, over: 2, bucket: '0-5' },
    });
    expect(overOutOfRange.statusCode).toBe(400);

    const missingMatch = await app.inject({
      method: 'POST',
      url: '/api/matches/nope/predictions',
      headers: { authorization: `Bearer ${token}` },
      payload: { innings: 1, over: 1, bucket: '0-5' },
    });
    expect(missingMatch.statusCode).toBe(404);

    // Bowling a wide locks over 1 immediately even though legalBalls is still 0
    await matchService.ingestNextDelivery('demo', { extraType: 'wide', runsExtras: 1 });
    const lockedRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${token}` },
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    expect(lockedRes.statusCode).toBe(409);

    // Finish innings 1 -> innings 1 predictions stay locked, innings 2 over 1 is open
    for (let i = 0; i < 6; i += 1) {
      await matchService.ingestNextDelivery('demo', { runsBatter: 1 });
    }
    const pastInningsRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${token}` },
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    expect(pastInningsRes.statusCode).toBe(409);

    const inn2OpenRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${token}` },
      payload: { innings: 2, over: 1, bucket: '6-10' },
    });
    expect(inn2OpenRes.statusCode).toBe(201);
  });

  it('scores predictions atomically at over end and mid-over innings end and publishes leaderboard_update', async () => {
    const db = new InMemoryPredictionDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 1,
      },
      [priya, arjun, kavya],
    );
    const matchService = new MatchService(db);
    const predictionService = new PredictionService(db);
    const updates: Array<{ matchId: string; innings: number; over: number }> = [];
    matchService.events.onLeaderboardUpdate((evt) => updates.push(evt));

    app = await buildApp({
      serveStatic: false,
      matchService,
      predictionService,
      jwtSecret: TEST_JWT_SECRET,
    });

    // Submit predictions for innings 1, over 1
    await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${tokenFor(priya)}` },
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${tokenFor(arjun)}` },
      payload: { innings: 1, over: 1, bucket: '0-5' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${tokenFor(kavya)}` },
      payload: { innings: 1, over: 1, bucket: '11+' },
    });

    // Bowl 1 wide + 5 legal singles = 6 runs so far (not scored yet)
    await matchService.ingestNextDelivery('demo', { extraType: 'wide', runsExtras: 1 });
    for (let i = 0; i < 5; i += 1) {
      await matchService.ingestNextDelivery('demo', { runsBatter: 1 });
    }
    expect(updates).toHaveLength(0);
    expect(db.predictions.every((p) => p.points_awarded === null)).toBe(true);

    // 6th legal ball: 2 runs -> total 8 runs ('6-10')
    await matchService.ingestNextDelivery('demo', { runsBatter: 2 });
    expect(updates).toEqual([{ matchId: 'demo', innings: 1, over: 1 }]);

    const lb1Res = await app.inject({ method: 'GET', url: '/api/matches/demo/leaderboard' });
    expect(lb1Res.statusCode).toBe(200);
    const lb1 = lb1Res.json<LeaderboardResponse>();
    expect(lb1.matchId).toBe('demo');
    expect(lb1.leaderboard).toEqual([
      { rank: 1, userId: priya.id, name: 'Priya', points: 10, predictionsCount: 1, exactHits: 1 },
      { rank: 2, userId: arjun.id, name: 'Arjun', points: 3, predictionsCount: 1, exactHits: 0 },
      { rank: 3, userId: kavya.id, name: 'Kavya', points: 3, predictionsCount: 1, exactHits: 0 },
    ]);

    // Innings 2, over 1: kavya predicts '11+' and innings ends mid-over on target chase (6 + 6 = 12 >= 9)
    await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${tokenFor(kavya)}` },
      payload: { innings: 2, over: 1, bucket: '11+' },
    });
    await matchService.ingestNextDelivery('demo', { runsBatter: 6 });
    await matchService.ingestNextDelivery('demo', { runsBatter: 6 });

    expect(updates).toEqual([
      { matchId: 'demo', innings: 1, over: 1 },
      { matchId: 'demo', innings: 2, over: 1 },
    ]);

    const lb2Res = await app.inject({ method: 'GET', url: '/api/matches/demo/leaderboard' });
    const lb2 = lb2Res.json<LeaderboardResponse>();
    expect(lb2.leaderboard[0]).toEqual({
      rank: 1,
      userId: kavya.id,
      name: 'Kavya',
      points: 13,
      predictionsCount: 2,
      exactHits: 1,
    });

    const missingLb = await app.inject({ method: 'GET', url: '/api/matches/nope/leaderboard' });
    expect(missingLb.statusCode).toBe(404);
  });
});
