import type { ExtraType, MatchStatus } from '@krikbuzz/shared';
import type { QueryExecutor } from '../db/pool.js';
import { calculateRunRate, formatOvers } from '../domain/cricket.js';

interface MatchMetaRow {
  id: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  current_cycle: number;
  current_innings: 1 | 2;
  overs_limit: number;
}

interface SnapshotBallRow {
  seq: string | number;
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
}

export interface ExtrasBreakdown {
  wide: number;
  noball: number;
  bye: number;
  legbye: number;
  total: number;
}

export interface InningsSnapshot {
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  extrasBreakdown: ExtrasBreakdown;
}

export interface BatterSnapshot {
  innings: 1 | 2;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  wicketType: string | null;
  dismissedBy: string | null;
}

export interface BowlerSnapshot {
  innings: 1 | 2;
  name: string;
  overs: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
  economy: number;
  wides: number;
  noballs: number;
}

export interface OverSnapshot {
  innings: 1 | 2;
  over: number;
  runs: number;
  wickets: number;
}

export interface FallOfWicketSnapshot {
  innings: 1 | 2;
  wicketNumber: number;
  runs: number;
  over: number;
  ballInOver: number;
  batter: string;
  wicketType: string | null;
  bowler: string;
}

export interface RecentBallSnapshot {
  seq: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  bowler: string;
}

export interface MatchStatsSnapshot {
  matchId: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  cycleId: number;
  currentInnings: 1 | 2;
  oversLimit: number;
  innings: InningsSnapshot[];
  batters: BatterSnapshot[];
  bowlers: BowlerSnapshot[];
  overs: OverSnapshot[];
  fallOfWickets: FallOfWicketSnapshot[];
  last12Balls: RecentBallSnapshot[];
}

export function buildMatchStatsSnapshotFromRows(
  match: MatchMetaRow,
  rows: ReadonlyArray<SnapshotBallRow>,
  filterInnings?: 1 | 2,
): MatchStatsSnapshot {
  const scopedRows =
    filterInnings === undefined ? rows : rows.filter((r) => r.innings === filterInnings);

  const inningsMap = new Map<
    1 | 2,
    {
      runs: number;
      wickets: number;
      legalBalls: number;
      extras: ExtrasBreakdown;
    }
  >();
  const batterMap = new Map<string, BatterSnapshot>();
  const bowlerMap = new Map<string, BowlerSnapshot>();
  const overMap = new Map<string, OverSnapshot>();
  const fallOfWickets: FallOfWicketSnapshot[] = [];

  for (const row of scopedRows) {
    let inn = inningsMap.get(row.innings);
    if (!inn) {
      inn = {
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        extras: { wide: 0, noball: 0, bye: 0, legbye: 0, total: 0 },
      };
      inningsMap.set(row.innings, inn);
    }

    const totalBallRuns = row.runs_batter + row.runs_extras;
    inn.runs += totalBallRuns;
    if (row.is_legal) {
      inn.legalBalls += 1;
    }
    if (row.extra_type !== 'none') {
      inn.extras[row.extra_type] += row.runs_extras;
      inn.extras.total += row.runs_extras;
    }

    // Batter aggregates (wides do not count as balls faced)
    const batterKey = `${row.innings}:${row.batter}`;
    let batter = batterMap.get(batterKey);
    if (!batter) {
      batter = {
        innings: row.innings,
        name: row.batter,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        wicketType: null,
        dismissedBy: null,
      };
      batterMap.set(batterKey, batter);
    }
    batter.runs += row.runs_batter;
    if (row.extra_type !== 'wide') {
      batter.balls += 1;
    }
    if (row.runs_batter === 4) {
      batter.fours += 1;
    } else if (row.runs_batter === 6) {
      batter.sixes += 1;
    }

    // Bowler aggregates (byes/legbyes not charged to bowler; run_out not credited as bowler wicket)
    const bowlerKey = `${row.innings}:${row.bowler}`;
    let bowler = bowlerMap.get(bowlerKey);
    if (!bowler) {
      bowler = {
        innings: row.innings,
        name: row.bowler,
        overs: '0.0',
        legalBalls: 0,
        runsConceded: 0,
        wickets: 0,
        economy: 0,
        wides: 0,
        noballs: 0,
      };
      bowlerMap.set(bowlerKey, bowler);
    }
    if (row.is_legal) {
      bowler.legalBalls += 1;
    }
    if (row.extra_type === 'wide') {
      bowler.wides += 1;
      bowler.runsConceded += row.runs_extras;
    } else if (row.extra_type === 'noball') {
      bowler.noballs += 1;
      bowler.runsConceded += row.runs_batter + row.runs_extras;
    } else if (row.extra_type === 'none') {
      bowler.runsConceded += row.runs_batter;
    }

    // Over-by-over totals
    const overKey = `${row.innings}:${row.over_num}`;
    let over = overMap.get(overKey);
    if (!over) {
      over = { innings: row.innings, over: row.over_num, runs: 0, wickets: 0 };
      overMap.set(overKey, over);
    }
    over.runs += totalBallRuns;

    if (row.is_wicket) {
      inn.wickets += 1;
      over.wickets += 1;
      batter.isOut = true;
      batter.wicketType = row.wicket_type;
      batter.dismissedBy = row.bowler;
      if (row.wicket_type !== 'run_out') {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        innings: row.innings,
        wicketNumber: inn.wickets,
        runs: inn.runs,
        over: row.over_num,
        ballInOver: row.ball_in_over,
        batter: row.batter,
        wicketType: row.wicket_type,
        bowler: row.bowler,
      });
    }
  }

  const innings1Runs = inningsMap.get(1)?.runs ?? null;
  const innings: InningsSnapshot[] = [];
  for (const innNum of [1, 2] as const) {
    const data = inningsMap.get(innNum);
    if (!data) {
      continue;
    }
    innings.push({
      innings: innNum,
      runs: data.runs,
      wickets: data.wickets,
      legalBalls: data.legalBalls,
      overs: formatOvers(data.legalBalls),
      runRate: calculateRunRate(data.runs, data.legalBalls),
      target: innNum === 2 && innings1Runs !== null ? innings1Runs + 1 : null,
      extrasBreakdown: data.extras,
    });
  }

  const batters = Array.from(batterMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls === 0 ? 0 : Number(((b.runs / b.balls) * 100).toFixed(2)),
  }));

  const bowlers = Array.from(bowlerMap.values()).map((b) => ({
    ...b,
    overs: formatOvers(b.legalBalls),
    economy: calculateRunRate(b.runsConceded, b.legalBalls),
  }));

  const overs = Array.from(overMap.values()).sort((a, b) =>
    a.innings !== b.innings ? a.innings - b.innings : a.over - b.over,
  );

  const last12Balls: RecentBallSnapshot[] = scopedRows.slice(-12).map((row) => ({
    seq: Number(row.seq),
    innings: row.innings,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    runsBatter: row.runs_batter,
    runsExtras: row.runs_extras,
    extraType: row.extra_type,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
    batter: row.batter,
    bowler: row.bowler,
  }));

  return {
    matchId: match.id,
    teamA: match.team_a,
    teamB: match.team_b,
    status: match.status,
    cycleId: match.current_cycle,
    currentInnings: match.current_innings,
    oversLimit: match.overs_limit,
    innings,
    batters,
    bowlers,
    overs,
    fallOfWickets,
    last12Balls,
  };
}

export async function computeMatchStatsSnapshot(
  pool: QueryExecutor,
  matchId: string,
  options?: { cycleId?: number; innings?: 1 | 2 },
): Promise<MatchStatsSnapshot | null> {
  const matchResult = await pool.query<MatchMetaRow>(
    `SELECT id, team_a, team_b, status, current_cycle, current_innings, overs_limit
     FROM matches
     WHERE id = $1`,
    [matchId],
  );
  const match = matchResult.rows[0];
  if (!match) {
    return null;
  }

  const targetCycle = options?.cycleId ?? match.current_cycle;
  const ballsResult = await pool.query<SnapshotBallRow>(
    `SELECT seq, innings, over_num, ball_in_over, is_legal, runs_batter, runs_extras,
            extra_type, is_wicket, wicket_type, batter, bowler
     FROM balls
     WHERE match_id = $1 AND cycle_id = $2
     ORDER BY seq ASC`,
    [matchId, targetCycle],
  );

  return buildMatchStatsSnapshotFromRows(
    { ...match, current_cycle: targetCycle },
    ballsResult.rows,
    options?.innings,
  );
}
