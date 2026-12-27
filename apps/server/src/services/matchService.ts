import { EventEmitter } from 'node:events';
import type { BallPayload, ExtraType, MatchStatus, MatchSummary } from '@krikbuzz/shared';
import type { TransactionalPool } from '../db/pool.js';
import {
  computeScoreboard,
  planNextDelivery,
  type BallRecord,
  type DeliveryInput,
} from '../domain/cricket.js';
import { scoreOverPredictions } from './predictionService.js';

export const DEFAULT_RETAINED_CYCLES = 3;

export interface BallEmittedContext {
  isOverComplete: boolean;
  isInningsComplete: boolean;
  isMatchComplete: boolean;
}

export interface MatchResetEvent {
  matchId: string;
  cycleId: number;
}

export interface LeaderboardUpdateEvent {
  matchId: string;
  innings: 1 | 2;
  over: number;
}

export interface MatchRow {
  id: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  current_cycle: number;
  current_innings: 1 | 2;
  overs_limit: number;
  cycle_pause_active?: boolean | null;
}

export interface BallRow {
  seq: string | number;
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
  created_at: Date | string;
}

function toBallRecord(row: BallRow): BallRecord {
  return {
    innings: row.innings,
    overNum: row.over_num,
    ballInOver: row.ball_in_over,
    isLegal: row.is_legal,
    runsBatter: row.runs_batter,
    runsExtras: row.runs_extras,
    extraType: row.extra_type,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
  };
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function sumRuns(balls: ReadonlyArray<BallRecord>): number {
  let total = 0;
  for (const ball of balls) {
    total += ball.runsBatter + ball.runsExtras;
  }
  return total;
}

export class MatchEvents extends EventEmitter {
  onBall(listener: (ball: BallPayload, context: BallEmittedContext) => void): this {
    return this.on('ball', listener);
  }

  emitBall(ball: BallPayload, context: BallEmittedContext): boolean {
    return this.emit('ball', ball, context);
  }

  onMatchReset(listener: (event: MatchResetEvent) => void): this {
    return this.on('match_reset', listener);
  }

  emitMatchReset(event: MatchResetEvent): boolean {
    return this.emit('match_reset', event);
  }

  onLeaderboardUpdate(listener: (event: LeaderboardUpdateEvent) => void): this {
    return this.on('leaderboard_update', listener);
  }

  emitLeaderboardUpdate(event: LeaderboardUpdateEvent): boolean {
    return this.emit('leaderboard_update', event);
  }
}

export class MatchService {
  public readonly events: MatchEvents;

  constructor(
    private readonly pool: TransactionalPool,
    events: MatchEvents = new MatchEvents(),
  ) {
    this.events = events;
  }

  async listMatches(): Promise<MatchSummary[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const matchResult = await client.query<MatchRow>(
        `SELECT id, team_a, team_b, status, current_cycle, current_innings, overs_limit
       FROM matches
       ORDER BY id ASC`,
      );

      const summaries: MatchSummary[] = [];

      for (const match of matchResult.rows) {
        const latestSeqResult = await client.query<{ latest_seq: string | number | null }>(
          `SELECT MAX(seq) AS latest_seq FROM balls WHERE match_id = $1`,
          [match.id],
        );
        const latestSeqRaw = latestSeqResult.rows[0]?.latest_seq;
        const latestSeq = latestSeqRaw ? Number(latestSeqRaw) : 0;

        const cycleBallsResult = await client.query<BallRow>(
          `SELECT seq, match_id, cycle_id, innings, over_num, ball_in_over, is_legal,
                runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
                batter, bowler, commentary, created_at
         FROM balls
         WHERE match_id = $1 AND cycle_id = $2
         ORDER BY seq ASC`,
          [match.id, match.current_cycle],
        );

        const innings1Records: BallRecord[] = [];
        const innings2Records: BallRecord[] = [];
        for (const row of cycleBallsResult.rows) {
          const record = toBallRecord(row);
          if (row.innings === 1) {
            innings1Records.push(record);
          } else {
            innings2Records.push(record);
          }
        }

        const scoreboard =
          match.current_innings === 2 && innings2Records.length > 0
            ? computeScoreboard(innings2Records, sumRuns(innings1Records) + 1)
            : match.current_innings === 2 && innings1Records.length > 0 && match.status === 'live'
              ? computeScoreboard(innings2Records, sumRuns(innings1Records) + 1)
              : computeScoreboard(innings1Records, null);

        summaries.push({
          id: match.id,
          teamA: match.team_a,
          teamB: match.team_b,
          status: match.status,
          currentCycle: match.current_cycle,
          currentInnings: match.current_innings,
          oversLimit: match.overs_limit,
          scoreboard,
          latestSeq,
        });
      }

      await client.query('COMMIT');
      return summaries;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getMatchBalls(matchId: string, since: number): Promise<BallPayload[] | null> {
    const matchResult = await this.pool.query<{ id: string }>(
      `SELECT id FROM matches WHERE id = $1`,
      [matchId],
    );
    if (matchResult.rows.length === 0) {
      return null;
    }

    const newRowsResult = await this.pool.query<BallRow>(
      `SELECT seq, match_id, cycle_id, innings, over_num, ball_in_over, is_legal,
              runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
              batter, bowler, commentary, created_at
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, since],
    );

    if (newRowsResult.rows.length === 0) {
      return [];
    }

    const cycleIds = Array.from(new Set(newRowsResult.rows.map((row) => row.cycle_id)));
    const historyResult = await this.pool.query<BallRow>(
      `SELECT seq, match_id, cycle_id, innings, over_num, ball_in_over, is_legal,
              runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
              batter, bowler, commentary, created_at
       FROM balls
       WHERE match_id = $1 AND cycle_id = ANY($2::int[])
       ORDER BY seq ASC`,
      [matchId, cycleIds],
    );

    const runningByCycle = new Map<number, { inn1: BallRecord[]; inn2: BallRecord[] }>();
    const payloads: BallPayload[] = [];

    for (const row of historyResult.rows) {
      let bucket = runningByCycle.get(row.cycle_id);
      if (!bucket) {
        bucket = { inn1: [], inn2: [] };
        runningByCycle.set(row.cycle_id, bucket);
      }

      const record = toBallRecord(row);
      const isInn1 = row.innings === 1;
      if (isInn1) {
        bucket.inn1.push(record);
      } else {
        bucket.inn2.push(record);
      }

      const seq = Number(row.seq);
      if (seq > since) {
        const scoreboard = isInn1
          ? computeScoreboard(bucket.inn1, null)
          : computeScoreboard(bucket.inn2, sumRuns(bucket.inn1) + 1);

        payloads.push({
          type: 'ball',
          seq,
          matchId: row.match_id,
          cycleId: row.cycle_id,
          innings: row.innings,
          over: row.over_num,
          ballInOver: row.ball_in_over,
          isLegal: row.is_legal,
          runsBatter: row.runs_batter,
          runsExtras: row.runs_extras,
          extraType: row.extra_type,
          isWicket: row.is_wicket,
          wicketType: row.wicket_type,
          batter: row.batter,
          bowler: row.bowler,
          commentary: row.commentary,
          scoreboard,
          createdAt: toIsoString(row.created_at),
        });
      }
    }

    return payloads;
  }

  async getMatchStatus(matchId: string): Promise<MatchStatus | null> {
    const result = await this.pool.query<{ status: MatchStatus }>(
      `SELECT status FROM matches WHERE id = $1`,
      [matchId],
    );
    return result.rows[0]?.status ?? null;
  }

  async pruneStaleCycles(
    matchId: string,
    newCycleId: number,
    keepCycles: number = DEFAULT_RETAINED_CYCLES,
  ): Promise<number> {
    const cutoffCycle = newCycleId - keepCycles;
    if (cutoffCycle <= 0) {
      return 0;
    }
    const result = await this.pool.query(
      `DELETE FROM balls WHERE match_id = $1 AND cycle_id < $2`,
      [matchId, cutoffCycle],
    );
    return result.rowCount ?? 0;
  }

  async ingestNextDelivery(
    matchId: string,
    override?: DeliveryInput,
    rng: () => number = Math.random,
    cyclePauseMs = 0,
  ): Promise<BallPayload | null> {
    const client = await this.pool.connect();
    let payload: BallPayload;
    let context: BallEmittedContext;
    let resetEvent: MatchResetEvent | null = null;
    let leaderboardUpdateEvent: LeaderboardUpdateEvent | null = null;

    try {
      await client.query('BEGIN');

      const matchResult = await client.query<MatchRow>(
        `SELECT id, team_a, team_b, status, current_cycle, current_innings, overs_limit,
                (EXTRACT(EPOCH FROM (clock_timestamp() - completed_at)) * 1000 < $2) AS cycle_pause_active
         FROM matches
         WHERE id = $1
         FOR UPDATE`,
        [matchId, cyclePauseMs],
      );
      const match = matchResult.rows[0];
      if (!match) {
        await client.query('ROLLBACK');
        return null;
      }
      if (match.status === 'completed' && match.cycle_pause_active) {
        await client.query('ROLLBACK');
        return null;
      }

      const cycleBallsResult = await client.query<BallRow>(
        `SELECT seq, match_id, cycle_id, innings, over_num, ball_in_over, is_legal,
                runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
                batter, bowler, commentary, created_at
         FROM balls
         WHERE match_id = $1 AND cycle_id = $2
         ORDER BY seq ASC`,
        [match.id, match.current_cycle],
      );

      const innings1Records: BallRecord[] = [];
      const currentInningsRecords: BallRecord[] = [];
      for (const row of cycleBallsResult.rows) {
        const record = toBallRecord(row);
        if (row.innings === 1) {
          innings1Records.push(record);
        }
        if (row.innings === match.current_innings) {
          currentInningsRecords.push(record);
        }
      }

      const planned = planNextDelivery(
        {
          status: match.status,
          currentCycle: match.current_cycle,
          currentInnings: match.current_innings,
          oversLimit: match.overs_limit,
        },
        currentInningsRecords,
        sumRuns(innings1Records),
        override,
        rng,
      );

      const insertResult = await client.query<BallRow>(
        `INSERT INTO balls (
          match_id, cycle_id, innings, over_num, ball_in_over, is_legal,
          runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
          batter, bowler, commentary
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL)
        RETURNING seq, match_id, cycle_id, innings, over_num, ball_in_over, is_legal,
                  runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
                  batter, bowler, commentary, created_at`,
        [
          match.id,
          planned.cycleId,
          planned.innings,
          planned.over,
          planned.ballInOver,
          planned.isLegal,
          planned.runsBatter,
          planned.runsExtras,
          planned.extraType,
          planned.isWicket,
          planned.wicketType,
          planned.batter,
          planned.bowler,
        ],
      );

      const inserted = insertResult.rows[0];
      if (!inserted) {
        throw new Error('Failed to insert ball');
      }

      await client.query(
        `UPDATE matches
         SET status = $1, current_cycle = $2, current_innings = $3,
             completed_at = CASE WHEN $1 = 'completed' THEN clock_timestamp() ELSE NULL END
         WHERE id = $4`,
        [planned.nextStatus, planned.nextCycle, planned.nextInnings, match.id],
      );

      if (planned.isOverComplete || planned.isInningsComplete) {
        await scoreOverPredictions(
          client,
          match.id,
          planned.cycleId,
          planned.innings,
          planned.over,
        );
        leaderboardUpdateEvent = {
          matchId: match.id,
          innings: planned.innings,
          over: planned.over,
        };
      }

      await client.query('COMMIT');

      payload = {
        type: 'ball',
        seq: Number(inserted.seq),
        matchId: inserted.match_id,
        cycleId: inserted.cycle_id,
        innings: inserted.innings,
        over: inserted.over_num,
        ballInOver: inserted.ball_in_over,
        isLegal: inserted.is_legal,
        runsBatter: inserted.runs_batter,
        runsExtras: inserted.runs_extras,
        extraType: inserted.extra_type,
        isWicket: inserted.is_wicket,
        wicketType: inserted.wicket_type,
        batter: inserted.batter,
        bowler: inserted.bowler,
        commentary: inserted.commentary,
        scoreboard: planned.scoreboardAfter,
        createdAt: toIsoString(inserted.created_at),
      };

      context = {
        isOverComplete: planned.isOverComplete,
        isInningsComplete: planned.isInningsComplete,
        isMatchComplete: planned.isMatchComplete,
      };

      if (planned.didResetCycle) {
        resetEvent = { matchId: match.id, cycleId: planned.cycleId };
      }
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (resetEvent) {
      this.events.emitMatchReset(resetEvent);
    }
    this.events.emitBall(payload, context);
    if (leaderboardUpdateEvent) {
      this.events.emitLeaderboardUpdate(leaderboardUpdateEvent);
    }

    return payload;
  }
}
