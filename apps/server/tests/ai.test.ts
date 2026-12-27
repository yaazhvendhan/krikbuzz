import type {
  BallPayload,
  CommentaryFrame,
  ExtraType,
  InningsSummaryFrame,
  InningsSummaryRecord,
  MatchStatus,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { QueryResult, QueryResultRow } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { QueryExecutor } from '../src/db/pool.js';
import {
  ASK_REFUSAL_MESSAGE,
  AskService,
  sanitizeAskAnswer,
  type AskLlmFn,
} from '../src/services/askService.js';
import {
  buildFallbackCommentary,
  CommentaryService,
  trimCommentaryWords,
  type SingleDeliveryInput,
} from '../src/services/commentaryService.js';
import { InningsSummaryService } from '../src/services/inningsSummaryService.js';
import { MatchEvents } from '../src/services/matchService.js';
import { computeMatchStatsSnapshot } from '../src/services/matchStats.js';

interface StoredMatch {
  id: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  current_cycle: number;
  current_innings: 1 | 2;
  overs_limit: number;
  innings_summary: InningsSummaryRecord[];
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
}

function makeResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { command: '', rowCount: rows.length, oid: 0, fields: [], rows };
}

class InMemoryAiDb implements QueryExecutor {
  public readonly matches = new Map<string, StoredMatch>();
  public readonly balls: StoredBall[] = [];

  constructor(match: StoredMatch, initialBalls: StoredBall[] = []) {
    this.matches.set(match.id, { ...match, innings_summary: [...match.innings_summary] });
    this.balls.push(...initialBalls);
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: ReadonlyArray<unknown> = [],
  ): Promise<QueryResult<R>> {
    const sql = text.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('UPDATE balls SET commentary = $1 WHERE seq = $2')) {
      const commentary = String(values[0]);
      const seq = Number(values[1]);
      const ball = this.balls.find((b) => b.seq === seq);
      if (ball) {
        ball.commentary = commentary;
      }
      return makeResult<R>([]);
    }

    if (sql.includes('FROM matches WHERE id = $1')) {
      const match = this.matches.get(String(values[0]));
      return makeResult(match ? ([{ ...match }] as unknown as R[]) : []);
    }

    if (sql.includes('FROM balls WHERE match_id = $1 AND cycle_id = $2 ORDER BY seq ASC')) {
      const matchId = String(values[0]);
      const cycleId = Number(values[1]);
      const rows = this.balls
        .filter((b) => b.match_id === matchId && b.cycle_id === cycleId)
        .sort((a, b) => a.seq - b.seq);
      return makeResult(rows as unknown as R[]);
    }

    if (sql.startsWith('UPDATE matches SET innings_summary =')) {
      const records = JSON.parse(String(values[0])) as InningsSummaryRecord[];
      const match = this.matches.get(String(values[1]));
      if (match) {
        match.innings_summary = [...match.innings_summary, ...records];
      }
      return makeResult<R>([]);
    }

    throw new Error(`Unexpected query: ${sql}`);
  }
}

function sampleBallPayload(seq = 1): BallPayload {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    cycleId: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    isLegal: true,
    runsBatter: 6,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    commentary: null,
    scoreboard: {
      runs: 6,
      wickets: 0,
      overs: '0.1',
      runRate: 36,
      target: null,
    },
    createdAt: '2026-12-26T10:00:00.000Z',
  };
}

function makeRichBalls(): StoredBall[] {
  return [
    {
      seq: 1,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 1,
      is_legal: true,
      runs_batter: 4,
      runs_extras: 0,
      extra_type: 'none',
      is_wicket: false,
      wicket_type: null,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 2,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 1,
      is_legal: false,
      runs_batter: 0,
      runs_extras: 1,
      extra_type: 'wide',
      is_wicket: false,
      wicket_type: null,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 3,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 2,
      is_legal: true,
      runs_batter: 6,
      runs_extras: 0,
      extra_type: 'none',
      is_wicket: false,
      wicket_type: null,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 4,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 3,
      is_legal: true,
      runs_batter: 0,
      runs_extras: 1,
      extra_type: 'bye',
      is_wicket: false,
      wicket_type: null,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 5,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 3,
      is_legal: false,
      runs_batter: 2,
      runs_extras: 1,
      extra_type: 'noball',
      is_wicket: false,
      wicket_type: null,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 6,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 4,
      is_legal: true,
      runs_batter: 0,
      runs_extras: 0,
      extra_type: 'none',
      is_wicket: true,
      wicket_type: 'bowled',
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 7,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 5,
      is_legal: true,
      runs_batter: 1,
      runs_extras: 0,
      extra_type: 'none',
      is_wicket: false,
      wicket_type: null,
      batter: 'S. Gill',
      bowler: 'M. Starc',
      commentary: null,
    },
    {
      seq: 8,
      match_id: 'demo',
      cycle_id: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 6,
      is_legal: true,
      runs_batter: 0,
      runs_extras: 0,
      extra_type: 'none',
      is_wicket: true,
      wicket_type: 'run_out',
      batter: 'S. Gill',
      bowler: 'M. Starc',
      commentary: null,
    },
  ];
}

describe('M6a: non-blocking async ball commentary', () => {
  it('never delays ball broadcast and persists/publishes single-delivery commentary asynchronously', async () => {
    const ball = sampleBallPayload(42);
    const db = new InMemoryAiDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 5,
        innings_summary: [],
      },
      [
        {
          seq: 42,
          match_id: 'demo',
          cycle_id: 1,
          innings: 1,
          over_num: 1,
          ball_in_over: 1,
          is_legal: true,
          runs_batter: 6,
          runs_extras: 0,
          extra_type: 'none',
          is_wicket: false,
          wicket_type: null,
          batter: 'R. Sharma',
          bowler: 'M. Starc',
          commentary: null,
        },
      ],
    );

    const publishedBalls: BallPayload[] = [];
    const publishedCommentary: CommentaryFrame[] = [];
    let commentaryInput: SingleDeliveryInput | undefined;
    let resolveCommentary!: () => void;
    const commentaryDone = new Promise<void>((resolve) => {
      resolveCommentary = resolve;
    });

    const commentaryService = new CommentaryService({
      pool: db,
      generator: async (delivery) => {
        commentaryInput = delivery;
        await new Promise((r) => setTimeout(r, 120));
        return 'Huge six launched over deep mid-wicket by R. Sharma!';
      },
      publishCommentary: async (frame) => {
        publishedCommentary.push(frame);
        resolveCommentary();
      },
      timeoutMs: 3000,
    });

    const events = new MatchEvents();
    events.onBall((emittedBall) => {
      publishedBalls.push(emittedBall);
      commentaryService.trigger(emittedBall);
    });

    const start = Date.now();
    events.emitBall(ball, {
      isOverComplete: false,
      isInningsComplete: false,
      isMatchComplete: false,
    });
    const ballBroadcastMs = Date.now() - start;

    // Ball frame is published immediately with commentary=null before slow LLM finishes
    expect(ballBroadcastMs).toBeLessThan(50);
    expect(publishedBalls).toHaveLength(1);
    expect(publishedBalls[0]?.commentary).toBeNull();
    expect(publishedCommentary).toHaveLength(0);

    await commentaryDone;

    // LLM received ONLY single delivery fields (no scoreboard, no history, no seq)
    expect(commentaryInput).toEqual({
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      runsBatter: 6,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
      over: 1,
      ballInOver: 1,
    });
    expect(db.balls[0]?.commentary).toBe('Huge six launched over deep mid-wicket by R. Sharma!');
    expect(publishedCommentary).toEqual([
      {
        type: 'commentary',
        seq: 42,
        matchId: 'demo',
        commentary: 'Huge six launched over deep mid-wicket by R. Sharma!',
      },
    ]);
  });

  it('falls back to deterministic template commentary on timeout and caps word length', async () => {
    const db = new InMemoryAiDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 5,
        innings_summary: [],
      },
      [
        {
          seq: 1,
          match_id: 'demo',
          cycle_id: 1,
          innings: 1,
          over_num: 1,
          ball_in_over: 1,
          is_legal: true,
          runs_batter: 0,
          runs_extras: 0,
          extra_type: 'none',
          is_wicket: true,
          wicket_type: 'bowled',
          batter: 'R. Sharma',
          bowler: 'M. Starc',
          commentary: null,
        },
      ],
    );

    const commentaryService = new CommentaryService({
      pool: db,
      generator: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve('too slow'), 200);
        }),
      timeoutMs: 25,
    });

    const ball: BallPayload = {
      ...sampleBallPayload(1),
      runsBatter: 0,
      isWicket: true,
      wicketType: 'bowled',
    };
    const result = await commentaryService.generatePersistAndPublish(ball);
    expect(result).toBe(
      buildFallbackCommentary(
        {
          batter: 'R. Sharma',
          bowler: 'M. Starc',
          runsBatter: 0,
          runsExtras: 0,
          extraType: 'none',
          isWicket: true,
          wicketType: 'bowled',
          over: 1,
          ballInOver: 1,
        },
        ball.seq,
      ),
    );

    const thirtyWords = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
    expect(trimCommentaryWords(thirtyWords).split(' ').length).toBe(22);
  });
});

describe('M6b: SQL-grounded Ask the Match', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('computes accurate MatchStatsSnapshot aggregates from PostgreSQL rows', async () => {
    const db = new InMemoryAiDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 2,
        overs_limit: 5,
        innings_summary: [],
      },
      makeRichBalls(),
    );

    const snapshot = await computeMatchStatsSnapshot(db, 'demo');
    expect(snapshot).not.toBeNull();
    // Total runs: 4 + 1(w) + 6 + 1(b) + 2+1(nb) + 0(W) + 1 + 0(W) = 16
    expect(snapshot?.innings[0]).toMatchObject({
      innings: 1,
      runs: 16,
      wickets: 2,
      legalBalls: 6,
      overs: '1.0',
      runRate: 16,
      extrasBreakdown: { wide: 1, noball: 1, bye: 1, legbye: 0, total: 3 },
    });

    const sharma = snapshot?.batters.find((b) => b.name === 'R. Sharma');
    // Faced: 4, 6, bye, noball(2), wicket -> 5 balls (wide NOT counted); runs: 4+6+2 = 12
    expect(sharma).toMatchObject({
      runs: 12,
      balls: 5,
      fours: 1,
      sixes: 1,
      strikeRate: 240,
      isOut: true,
      wicketType: 'bowled',
    });

    const starc = snapshot?.bowlers.find((b) => b.name === 'M. Starc');
    // Runs conceded: 16 - 1(bye) = 15; wickets: 1 (run_out NOT credited to bowler)
    expect(starc).toMatchObject({
      overs: '1.0',
      runsConceded: 15,
      wickets: 1,
      economy: 15,
      wides: 1,
      noballs: 1,
    });
    expect(snapshot?.overs).toEqual([{ innings: 1, over: 1, runs: 16, wickets: 2 }]);
    expect(snapshot?.fallOfWickets).toHaveLength(2);
    expect(snapshot?.last12Balls).toHaveLength(8);
  });

  it('answers factual Q&A strictly from snapshot and refuses out-of-scope questions', async () => {
    const db = new InMemoryAiDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 5,
        innings_summary: [],
      },
      makeRichBalls(),
    );

    const askService = new AskService({ pool: db });
    app = await buildApp({ serveStatic: false, askService });

    const topScorerRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'Who is the top scorer?' },
    });
    expect(topScorerRes.statusCode).toBe(200);
    expect(topScorerRes.json<{ answer: string }>().answer).toContain('R. Sharma');
    expect(topScorerRes.json<{ answer: string }>().answer).toContain('12 runs');

    const overWicketsRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'How many wickets fell in over 1?' },
    });
    expect(overWicketsRes.json<{ answer: string }>().answer).toContain('2 wicket(s)');

    const extrasRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'How many extras have been bowled?' },
    });
    expect(extrasRes.json<{ answer: string }>().answer).toContain('Extras total 3');

    for (const oos of [
      'What is the weather at the stadium?',
      'Who is the head coach of Mumbai Mavericks?',
      'What is Virat Kohli career ODI average?',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/matches/demo/ask',
        payload: { question: oos },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<{ answer: string }>().answer).toBe(ASK_REFUSAL_MESSAGE);
    }

    const badReq = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: '   ' },
    });
    expect(badReq.statusCode).toBe(400);

    const missingMatch = await app.inject({
      method: 'POST',
      url: '/api/matches/unknown/ask',
      payload: { question: 'Who is the top scorer?' },
    });
    expect(missingMatch.statusCode).toBe(404);
  });

  it('passes computed snapshot to configured LLM ask function', async () => {
    const db = new InMemoryAiDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 1,
        overs_limit: 5,
        innings_summary: [],
      },
      makeRichBalls(),
    );

    const llmAsk = vi.fn<AskLlmFn>(async (snapshot) => {
      return `Total score is ${snapshot.innings[0]?.runs}/${snapshot.innings[0]?.wickets}`;
    });
    const askService = new AskService({ pool: db, llmAsk });
    app = await buildApp({ serveStatic: false, askService });

    const res = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'What is the score?' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ answer: 'Total score is 16/2' });
    expect(llmAsk).toHaveBeenCalledTimes(1);
    expect(llmAsk.mock.calls[0]?.[0].innings[0]?.runs).toBe(16);

    // Strips leaked gpt-oss citation brackets and markdown formatting
    expect(
      sanitizeAskAnswer(
        'In over 1, **0 wickets** fell. 【{"path":"overs[?(@.over==1)].wickets"}】',
      ),
    ).toBe('In over 1, 0 wickets fell.');
  });
});

describe('G2: async 3-highlight innings summary', () => {
  it('persists exactly 3 highlights to matches.innings_summary and publishes innings_summary frame', async () => {
    const db = new InMemoryAiDb(
      {
        id: 'demo',
        team_a: 'Mumbai Mavericks',
        team_b: 'Bengaluru Blazers',
        status: 'live',
        current_cycle: 1,
        current_innings: 2,
        overs_limit: 1,
        innings_summary: [],
      },
      makeRichBalls(),
    );
    const published: InningsSummaryFrame[] = [];

    const summaryService = new InningsSummaryService({
      pool: db,
      generator: async () => [
        'Innings 1 ended at 16/2 in 1.0 overs.',
        'R. Sharma smashed 12 runs off 5 balls.',
        'M. Starc picked up 1 wicket for 15 runs.',
      ],
      publishSummary: async (frame) => {
        published.push(frame);
      },
    });

    const record = await summaryService.generatePersistAndPublish('demo', 1, 1);
    expect(record?.highlights).toHaveLength(3);
    expect(db.matches.get('demo')?.innings_summary).toHaveLength(1);
    expect(published).toEqual([
      {
        type: 'innings_summary',
        matchId: 'demo',
        cycleId: 1,
        innings: 1,
        highlights: [
          'Innings 1 ended at 16/2 in 1.0 overs.',
          'R. Sharma smashed 12 runs off 5 balls.',
          'M. Starc picked up 1 wicket for 15 runs.',
        ],
      },
    ]);

    // Malformed LLM output (only 2 items) safely falls back to 3 deterministic grounded highlights
    const fallbackService = new InningsSummaryService({
      pool: db,
      generator: async () => ['only one', 'only two'],
    });
    const fallbackRecord = await fallbackService.generatePersistAndPublish('demo', 1, 1);
    expect(fallbackRecord?.highlights).toHaveLength(3);
    expect(fallbackRecord?.highlights[0]).toContain('16/2');
    expect(fallbackRecord?.highlights[1]).toContain('R. Sharma');
    expect(fallbackRecord?.highlights[2]).toContain('M. Starc');
  });
});
