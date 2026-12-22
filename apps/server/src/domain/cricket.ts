import type { ExtraType, MatchStatus, Scoreboard } from '@krikbuzz/shared';

export class CricketValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CricketValidationError';
  }
}

export interface BallRecord {
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
}

export interface DeliveryInput {
  extraType?: ExtraType;
  runsBatter?: number;
  runsExtras?: number;
  isWicket?: boolean;
  wicketType?: string | null;
  batter?: string;
  bowler?: string;
}

export interface NormalizedDelivery {
  extraType: ExtraType;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  isWicket: boolean;
  wicketType: string | null;
}

export interface InningsState {
  runs: number;
  wickets: number;
  legalBalls: number;
  isOverComplete: boolean;
  isInningsComplete: boolean;
  scoreboard: Scoreboard;
}

export interface MatchStateInput {
  status: MatchStatus;
  currentCycle: number;
  currentInnings: 1 | 2;
  oversLimit: number;
}

export interface PlannedDelivery extends NormalizedDelivery {
  cycleId: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  batter: string;
  bowler: string;
  scoreboardAfter: Scoreboard;
  isOverComplete: boolean;
  isInningsComplete: boolean;
  isMatchComplete: boolean;
  didResetCycle: boolean;
  nextStatus: MatchStatus;
  nextInnings: 1 | 2;
  nextCycle: number;
}

const BATTERS_BY_INNINGS: Readonly<Record<1 | 2, ReadonlyArray<string>>> = {
  1: [
    'R. Sharma',
    'S. Gill',
    'S. Yadav',
    'H. Pandya',
    'T. Varma',
    'I. Kishan',
    'R. Jadeja',
    'A. Patel',
    'J. Bumrah',
    'M. Shami',
    'M. Siraj',
  ],
  2: [
    'V. Kohli',
    'F. du Plessis',
    'R. Patidar',
    'G. Maxwell',
    'D. Karthik',
    'M. Lomror',
    'S. Dube',
    'R. Khan',
    'P. Chawla',
    'T. Boult',
    'M. Starc',
  ],
};

const BOWLERS_BY_INNINGS: Readonly<Record<1 | 2, ReadonlyArray<string>>> = {
  1: ['M. Starc', 'M. Siraj', 'Y. Dayal', 'K. Pandya', 'G. Maxwell'],
  2: ['J. Bumrah', 'T. Boult', 'G. Coetzee', 'P. Chawla', 'H. Pandya'],
};

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'run_out'] as const;

export function isLegalDelivery(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.trunc(legalBalls));
  return `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;
}

export function calculateRunRate(totalRuns: number, legalBalls: number): number {
  if (legalBalls <= 0) {
    return 0;
  }
  return Number((totalRuns / (legalBalls / 6)).toFixed(2));
}

export function normalizeDeliveryInput(input: DeliveryInput = {}): NormalizedDelivery {
  const extraType: ExtraType = input.extraType ?? 'none';
  const isLegal = isLegalDelivery(extraType);
  const isWicket = input.isWicket ?? false;

  let runsBatter: number;
  let runsExtras: number;

  switch (extraType) {
    case 'none': {
      runsBatter = input.runsBatter ?? 0;
      runsExtras = input.runsExtras ?? 0;
      if (![0, 1, 2, 3, 4, 6].includes(runsBatter)) {
        throw new CricketValidationError(
          'Normal deliveries must have 0, 1, 2, 3, 4 or 6 batter runs',
        );
      }
      if (runsExtras !== 0) {
        throw new CricketValidationError('Normal deliveries cannot have extra runs');
      }
      break;
    }
    case 'bye':
    case 'legbye': {
      runsBatter = input.runsBatter ?? 0;
      runsExtras = input.runsExtras ?? 1;
      if (runsBatter !== 0) {
        throw new CricketValidationError(`${extraType} deliveries must have runsBatter = 0`);
      }
      if (runsExtras < 1) {
        throw new CricketValidationError(`${extraType} deliveries must have runsExtras >= 1`);
      }
      break;
    }
    case 'wide': {
      runsBatter = input.runsBatter ?? 0;
      runsExtras = input.runsExtras ?? 1;
      if (runsBatter !== 0) {
        throw new CricketValidationError('Wide deliveries must have runsBatter = 0');
      }
      if (runsExtras < 1) {
        throw new CricketValidationError('Wide deliveries must have runsExtras >= 1');
      }
      break;
    }
    case 'noball': {
      runsBatter = input.runsBatter ?? 0;
      runsExtras = input.runsExtras ?? 1;
      if (runsExtras < 1) {
        throw new CricketValidationError('No-ball deliveries must have runsExtras >= 1');
      }
      break;
    }
  }

  if (
    !Number.isSafeInteger(runsBatter) ||
    !Number.isSafeInteger(runsExtras) ||
    runsBatter < 0 ||
    runsExtras < 0
  ) {
    throw new CricketValidationError('Runs must be nonnegative integers');
  }

  const wicketType = isWicket ? (input.wicketType ?? 'caught') : null;

  return {
    extraType,
    isLegal,
    runsBatter,
    runsExtras,
    isWicket,
    wicketType,
  };
}

export function computeInningsState(
  balls: ReadonlyArray<BallRecord>,
  oversLimit: number,
  target: number | null,
): InningsState {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    runs += ball.runsBatter + ball.runsExtras;
    if (ball.isWicket) {
      wickets += 1;
    }
    if (ball.isLegal) {
      legalBalls += 1;
    }
  }

  const maxLegalBalls = oversLimit * 6;
  const chased = target !== null && runs >= target;
  const isInningsComplete = wickets >= 10 || legalBalls >= maxLegalBalls || chased;
  const lastBall = balls.at(-1);
  const isOverComplete =
    lastBall !== undefined && lastBall.isLegal && legalBalls > 0 && legalBalls % 6 === 0;

  return {
    runs,
    wickets,
    legalBalls,
    isOverComplete,
    isInningsComplete,
    scoreboard: {
      runs,
      wickets,
      overs: formatOvers(legalBalls),
      runRate: calculateRunRate(runs, legalBalls),
      target,
    },
  };
}

export function computeScoreboard(
  balls: ReadonlyArray<BallRecord>,
  target: number | null,
): Scoreboard {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    runs += ball.runsBatter + ball.runsExtras;
    if (ball.isWicket) {
      wickets += 1;
    }
    if (ball.isLegal) {
      legalBalls += 1;
    }
  }

  return {
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    target,
  };
}

export function generateRealisticDelivery(rng: () => number = Math.random): NormalizedDelivery {
  const roll = rng();

  if (roll < 0.05) {
    const wicketIdx = Math.floor(rng() * WICKET_TYPES.length);
    return {
      extraType: 'none',
      isLegal: true,
      runsBatter: 0,
      runsExtras: 0,
      isWicket: true,
      wicketType: WICKET_TYPES[wicketIdx] ?? 'caught',
    };
  }
  if (roll < 0.09) {
    return {
      extraType: 'wide',
      isLegal: false,
      runsBatter: 0,
      runsExtras: 1,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.12) {
    const batterRuns = rng() < 0.4 ? 1 : rng() < 0.7 ? 4 : 0;
    return {
      extraType: 'noball',
      isLegal: false,
      runsBatter: batterRuns,
      runsExtras: 1,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.14) {
    return {
      extraType: 'legbye',
      isLegal: true,
      runsBatter: 0,
      runsExtras: 1,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.15) {
    return {
      extraType: 'bye',
      isLegal: true,
      runsBatter: 0,
      runsExtras: 1,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.36) {
    return {
      extraType: 'none',
      isLegal: true,
      runsBatter: 0,
      runsExtras: 0,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.64) {
    return {
      extraType: 'none',
      isLegal: true,
      runsBatter: 1,
      runsExtras: 0,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.77) {
    return {
      extraType: 'none',
      isLegal: true,
      runsBatter: 2,
      runsExtras: 0,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.79) {
    return {
      extraType: 'none',
      isLegal: true,
      runsBatter: 3,
      runsExtras: 0,
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.91) {
    return {
      extraType: 'none',
      isLegal: true,
      runsBatter: 4,
      runsExtras: 0,
      isWicket: false,
      wicketType: null,
    };
  }
  return {
    extraType: 'none',
    isLegal: true,
    runsBatter: 6,
    runsExtras: 0,
    isWicket: false,
    wicketType: null,
  };
}

function pickPlayers(
  innings: 1 | 2,
  overNum: number,
  wicketsBefore: number,
): { batter: string; bowler: string } {
  const batters = BATTERS_BY_INNINGS[innings];
  const bowlers = BOWLERS_BY_INNINGS[innings];
  const batter = batters[wicketsBefore % batters.length] ?? 'Batter';
  const bowler = bowlers[(overNum - 1) % bowlers.length] ?? 'Bowler';
  return { batter, bowler };
}

function hasOverride(override: DeliveryInput | undefined): boolean {
  if (!override) {
    return false;
  }
  return (
    override.extraType !== undefined ||
    override.runsBatter !== undefined ||
    override.runsExtras !== undefined ||
    override.isWicket !== undefined ||
    override.wicketType !== undefined
  );
}

export function planNextDelivery(
  match: MatchStateInput,
  currentInningsBalls: ReadonlyArray<BallRecord>,
  innings1Runs: number,
  override?: DeliveryInput,
  rng: () => number = Math.random,
): PlannedDelivery {
  const shouldStartNewCycle = match.status === 'completed';
  const cycleId = shouldStartNewCycle ? match.currentCycle + 1 : match.currentCycle;
  const innings: 1 | 2 = shouldStartNewCycle ? 1 : match.currentInnings;
  const effectiveBalls = shouldStartNewCycle ? [] : currentInningsBalls;
  const target = innings === 2 ? innings1Runs + 1 : null;

  const stateBefore = computeInningsState(effectiveBalls, match.oversLimit, target);
  const delivery = hasOverride(override)
    ? normalizeDeliveryInput(override)
    : generateRealisticDelivery(rng);

  const over = Math.floor(stateBefore.legalBalls / 6) + 1;
  const ballInOver = delivery.isLegal
    ? (stateBefore.legalBalls % 6) + 1
    : stateBefore.legalBalls % 6;

  const defaults = pickPlayers(innings, over, stateBefore.wickets);
  const batter = override?.batter ?? defaults.batter;
  const bowler = override?.bowler ?? defaults.bowler;

  const nextBallRecord: BallRecord = {
    innings,
    overNum: over,
    ballInOver,
    isLegal: delivery.isLegal,
    runsBatter: delivery.runsBatter,
    runsExtras: delivery.runsExtras,
    extraType: delivery.extraType,
    isWicket: delivery.isWicket,
    wicketType: delivery.wicketType,
  };

  const stateAfter = computeInningsState(
    [...effectiveBalls, nextBallRecord],
    match.oversLimit,
    target,
  );

  let nextStatus: MatchStatus = 'live';
  let nextInnings: 1 | 2 = innings;
  let isMatchComplete = false;

  if (stateAfter.isInningsComplete) {
    if (innings === 1) {
      nextInnings = 2;
      nextStatus = 'live';
    } else {
      nextStatus = 'completed';
      isMatchComplete = true;
    }
  }

  return {
    ...delivery,
    cycleId,
    innings,
    over,
    ballInOver,
    batter,
    bowler,
    scoreboardAfter: stateAfter.scoreboard,
    isOverComplete: stateAfter.isOverComplete,
    isInningsComplete: stateAfter.isInningsComplete,
    isMatchComplete,
    didResetCycle: shouldStartNewCycle,
    nextStatus,
    nextInnings,
    nextCycle: cycleId,
  };
}
