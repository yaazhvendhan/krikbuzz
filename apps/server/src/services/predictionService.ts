import type {
  CreatePredictionRequest,
  LeaderboardEntry,
  MatchStatus,
  Prediction,
  PredictionBucket,
} from '@krikbuzz/shared';
import { isPgErrorCode, type QueryExecutor, type TransactionalPool } from '../db/pool.js';

interface MatchLockRow {
  id: string;
  status: MatchStatus;
  current_cycle: number;
  current_innings: 1 | 2;
  overs_limit: number;
}

interface PredictionRow {
  id: string;
  match_id: string;
  cycle_id: number;
  user_id: string;
  innings: 1 | 2;
  over_num: number;
  bucket: PredictionBucket;
  points_awarded: number | null;
  created_at: Date | string;
}

interface LeaderboardRow {
  user_id: string;
  name: string;
  points: string | number;
  predictions_count: string | number;
  exact_hits: string | number;
}

export type SubmitPredictionResult =
  | { kind: 'created'; prediction: Prediction }
  | { kind: 'not_found' }
  | { kind: 'invalid_over'; message: string }
  | { kind: 'locked'; message: string }
  | { kind: 'duplicate'; message: string };

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function scoreOverPredictions(
  executor: QueryExecutor,
  matchId: string,
  cycleId: number,
  innings: 1 | 2,
  overNum: number,
): Promise<number> {
  const result = await executor.query<{ id: string }>(
    `WITH actual AS (
       SELECT COALESCE(SUM(runs_batter + runs_extras), 0)::int AS total_runs
       FROM balls
       WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_num = $4
     )
     UPDATE predictions p
     SET points_awarded = CASE
       WHEN ABS(
         (CASE WHEN actual.total_runs <= 5 THEN 0 WHEN actual.total_runs <= 10 THEN 1 ELSE 2 END) -
         (CASE p.bucket WHEN '0-5' THEN 0 WHEN '6-10' THEN 1 ELSE 2 END)
       ) = 0 THEN 10
       WHEN ABS(
         (CASE WHEN actual.total_runs <= 5 THEN 0 WHEN actual.total_runs <= 10 THEN 1 ELSE 2 END) -
         (CASE p.bucket WHEN '0-5' THEN 0 WHEN '6-10' THEN 1 ELSE 2 END)
       ) = 1 THEN 3
       ELSE 0
     END
     FROM actual
     WHERE p.match_id = $1
       AND p.cycle_id = $2
       AND p.innings = $3
       AND p.over_num = $4
       AND p.points_awarded IS NULL
     RETURNING p.id`,
    [matchId, cycleId, innings, overNum],
  );
  return result.rows.length;
}

export class PredictionService {
  constructor(private readonly pool: TransactionalPool) {}

  async submitPrediction(
    matchId: string,
    userId: string,
    input: CreatePredictionRequest,
  ): Promise<SubmitPredictionResult> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      const matchResult = await client.query<MatchLockRow>(
        `SELECT id, status, current_cycle, current_innings, overs_limit
         FROM matches
         WHERE id = $1
         FOR UPDATE`,
        [matchId],
      );
      const match = matchResult.rows[0];
      if (!match) {
        await client.query('ROLLBACK');
        return { kind: 'not_found' };
      }

      if (input.over > match.overs_limit) {
        await client.query('ROLLBACK');
        return {
          kind: 'invalid_over',
          message: `Over must be between 1 and ${match.overs_limit}`,
        };
      }

      if (match.status === 'completed' || input.innings < match.current_innings) {
        await client.query('ROLLBACK');
        return {
          kind: 'locked',
          message: 'Over has already started; predictions are locked.',
        };
      }

      const existingBallResult = await client.query<{ exists: number }>(
        `SELECT 1 AS exists
         FROM balls
         WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_num = $4
         LIMIT 1`,
        [matchId, match.current_cycle, input.innings, input.over],
      );
      if (existingBallResult.rows.length > 0) {
        await client.query('ROLLBACK');
        return {
          kind: 'locked',
          message: 'Over has already started; predictions are locked.',
        };
      }

      const insertResult = await client.query<PredictionRow>(
        `INSERT INTO predictions (match_id, cycle_id, user_id, innings, over_num, bucket)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, match_id, cycle_id, user_id, innings, over_num, bucket, points_awarded, created_at`,
        [matchId, match.current_cycle, userId, input.innings, input.over, input.bucket],
      );

      await client.query('COMMIT');

      const row = insertResult.rows[0];
      if (!row) {
        throw new Error('Failed to create prediction');
      }

      return {
        kind: 'created',
        prediction: {
          id: row.id,
          matchId: row.match_id,
          cycleId: row.cycle_id,
          userId: row.user_id,
          innings: row.innings,
          over: row.over_num,
          bucket: row.bucket,
          pointsAwarded: row.points_awarded,
          createdAt: toIsoString(row.created_at),
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      if (isPgErrorCode(err, '23505')) {
        return {
          kind: 'duplicate',
          message: 'You have already submitted a prediction for this over.',
        };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[] | null> {
    const matchResult = await this.pool.query<{ id: string }>(
      `SELECT id FROM matches WHERE id = $1`,
      [matchId],
    );
    if (matchResult.rows.length === 0) {
      return null;
    }

    const result = await this.pool.query<LeaderboardRow>(
      `SELECT
         p.user_id,
         u.name,
         COALESCE(SUM(p.points_awarded), 0)::int AS points,
         COUNT(p.id)::int AS predictions_count,
         COUNT(p.id) FILTER (WHERE p.points_awarded = 10)::int AS exact_hits
       FROM predictions p
       INNER JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY p.user_id, u.name
       ORDER BY points DESC, exact_hits DESC, u.name ASC`,
      [matchId],
    );

    return result.rows.map((row, idx) => ({
      rank: idx + 1,
      userId: row.user_id,
      name: row.name,
      points: Number(row.points),
      predictionsCount: Number(row.predictions_count),
      exactHits: Number(row.exact_hits),
    }));
  }
}
