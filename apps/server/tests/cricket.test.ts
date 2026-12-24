import { describe, expect, it } from 'vitest';
import {
  calculateRunRate,
  computeInningsState,
  CricketValidationError,
  formatOvers,
  isLegalDelivery,
  normalizeDeliveryInput,
  planNextDelivery,
  type BallRecord,
} from '../src/domain/cricket.js';

function legalBall(
  runsBatter: number,
  overNum: number,
  ballInOver: number,
  isWicket = false,
): BallRecord {
  return {
    innings: 1,
    overNum,
    ballInOver,
    isLegal: true,
    runsBatter,
    runsExtras: 0,
    extraType: 'none',
    isWicket,
    wicketType: isWicket ? 'bowled' : null,
  };
}

describe('cricket scoring helpers', () => {
  it('rejects invalid normal runs and fractional extras', () => {
    for (const runsBatter of [5, 7, -1, 1.5]) {
      expect(() => normalizeDeliveryInput({ runsBatter })).toThrow(CricketValidationError);
    }
    expect(() => normalizeDeliveryInput({ extraType: 'wide', runsExtras: 1.5 })).toThrow(
      CricketValidationError,
    );
    for (const runsBatter of [0, 1, 2, 3, 4, 6]) {
      expect(normalizeDeliveryInput({ runsBatter }).runsBatter).toBe(runsBatter);
    }
  });

  it('selects a new batter after each dismissal through the tenth wicket', () => {
    const match = {
      status: 'live' as const,
      currentCycle: 1,
      currentInnings: 1 as const,
      oversLimit: 5,
    };
    const balls = Array.from({ length: 9 }, (_, i) =>
      legalBall(0, 1 + Math.floor(i / 6), (i % 6) + 1, true),
    );
    const first = planNextDelivery(match, [], 0, { runsBatter: 0 });
    const tenth = planNextDelivery(match, balls, 0, { runsBatter: 0 });
    expect(tenth.batter).not.toBe(first.batter);
  });

  it('formats overs notation and run rate accurately', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(16)).toBe('2.4');

    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(12, 6)).toBe(12);
    expect(calculateRunRate(38, 16)).toBe(14.25);
  });

  it('distinguishes legal vs illegal deliveries and validates extras rules', () => {
    expect(isLegalDelivery('none')).toBe(true);
    expect(isLegalDelivery('bye')).toBe(true);
    expect(isLegalDelivery('legbye')).toBe(true);
    expect(isLegalDelivery('wide')).toBe(false);
    expect(isLegalDelivery('noball')).toBe(false);

    expect(normalizeDeliveryInput({ extraType: 'wide' })).toEqual({
      extraType: 'wide',
      isLegal: false,
      runsBatter: 0,
      runsExtras: 1,
      isWicket: false,
      wicketType: null,
    });

    expect(normalizeDeliveryInput({ extraType: 'noball', runsBatter: 4, runsExtras: 1 })).toEqual({
      extraType: 'noball',
      isLegal: false,
      runsBatter: 4,
      runsExtras: 1,
      isWicket: false,
      wicketType: null,
    });

    expect(() => normalizeDeliveryInput({ extraType: 'wide', runsBatter: 4 })).toThrow(
      CricketValidationError,
    );
    expect(() => normalizeDeliveryInput({ extraType: 'none', runsExtras: 1 })).toThrow(
      CricketValidationError,
    );
    expect(() => normalizeDeliveryInput({ extraType: 'bye', runsBatter: 2 })).toThrow(
      CricketValidationError,
    );
  });

  it('does not increment overs or ballInOver on wides and noballs', () => {
    const match = {
      status: 'live' as const,
      currentCycle: 1,
      currentInnings: 1 as const,
      oversLimit: 5,
    };

    const wideFirst = planNextDelivery(match, [], 0, { extraType: 'wide', runsExtras: 1 });
    expect(wideFirst.over).toBe(1);
    expect(wideFirst.ballInOver).toBe(0);
    expect(wideFirst.isLegal).toBe(false);
    expect(wideFirst.scoreboardAfter.overs).toBe('0.0');
    expect(wideFirst.scoreboardAfter.runs).toBe(1);

    const existing: BallRecord[] = [
      {
        innings: 1,
        overNum: 1,
        ballInOver: 0,
        isLegal: false,
        runsBatter: 0,
        runsExtras: 1,
        extraType: 'wide',
        isWicket: false,
        wicketType: null,
      },
      legalBall(4, 1, 1),
    ];

    const noballAfterOne = planNextDelivery(match, existing, 0, {
      extraType: 'noball',
      runsBatter: 6,
      runsExtras: 1,
    });
    expect(noballAfterOne.over).toBe(1);
    expect(noballAfterOne.ballInOver).toBe(1);
    expect(noballAfterOne.isLegal).toBe(false);
    expect(noballAfterOne.scoreboardAfter.overs).toBe('0.1');
    expect(noballAfterOne.scoreboardAfter.runs).toBe(12);

    const byeCountsAsLegal = planNextDelivery(match, existing, 0, {
      extraType: 'bye',
      runsExtras: 2,
    });
    expect(byeCountsAsLegal.ballInOver).toBe(2);
    expect(byeCountsAsLegal.isLegal).toBe(true);
    expect(byeCountsAsLegal.scoreboardAfter.overs).toBe('0.2');
    expect(byeCountsAsLegal.scoreboardAfter.runs).toBe(7);
  });

  it('transitions from innings 1 to innings 2 on overs limit and all-out', () => {
    const fiveLegal = [
      legalBall(1, 1, 1),
      legalBall(2, 1, 2),
      legalBall(4, 1, 3),
      legalBall(0, 1, 4),
      legalBall(6, 1, 5),
    ];
    const oneOverMatch = {
      status: 'live' as const,
      currentCycle: 1,
      currentInnings: 1 as const,
      oversLimit: 1,
    };

    const endOfInn1 = planNextDelivery(oneOverMatch, fiveLegal, 0, { runsBatter: 1 });
    expect(endOfInn1.isOverComplete).toBe(true);
    expect(endOfInn1.isInningsComplete).toBe(true);
    expect(endOfInn1.isMatchComplete).toBe(false);
    expect(endOfInn1.nextInnings).toBe(2);
    expect(endOfInn1.nextStatus).toBe('live');
    expect(endOfInn1.scoreboardAfter.overs).toBe('1.0');
    expect(endOfInn1.scoreboardAfter.runs).toBe(14);

    const nineWickets = Array.from({ length: 9 }, (_, i) =>
      legalBall(0, 1 + Math.floor(i / 6), (i % 6) + 1, true),
    );
    const allOut = planNextDelivery(
      { status: 'live', currentCycle: 1, currentInnings: 1, oversLimit: 5 },
      nineWickets,
      0,
      { isWicket: true, wicketType: 'caught' },
    );
    expect(allOut.isInningsComplete).toBe(true);
    expect(allOut.nextInnings).toBe(2);
    expect(allOut.scoreboardAfter.wickets).toBe(10);
  });

  it('completes match on target chase and resets cleanly to next cycle', () => {
    const inn2Match = {
      status: 'live' as const,
      currentCycle: 1,
      currentInnings: 2 as const,
      oversLimit: 5,
    };

    const chasingBalls: BallRecord[] = [
      { ...legalBall(6, 1, 1), innings: 2 },
      { ...legalBall(4, 1, 2), innings: 2 },
    ];
    const winningBall = planNextDelivery(inn2Match, chasingBalls, 12, { runsBatter: 4 });
    expect(winningBall.isInningsComplete).toBe(true);
    expect(winningBall.isMatchComplete).toBe(true);
    expect(winningBall.nextStatus).toBe('completed');
    expect(winningBall.scoreboardAfter.target).toBe(13);
    expect(winningBall.scoreboardAfter.runs).toBe(14);

    const nextCycleBall = planNextDelivery(
      { status: 'completed', currentCycle: 1, currentInnings: 2, oversLimit: 5 },
      chasingBalls,
      12,
      { runsBatter: 1 },
    );
    expect(nextCycleBall.didResetCycle).toBe(true);
    expect(nextCycleBall.cycleId).toBe(2);
    expect(nextCycleBall.nextCycle).toBe(2);
    expect(nextCycleBall.innings).toBe(1);
    expect(nextCycleBall.nextInnings).toBe(1);
    expect(nextCycleBall.nextStatus).toBe('live');
    expect(nextCycleBall.over).toBe(1);
    expect(nextCycleBall.ballInOver).toBe(1);
    expect(nextCycleBall.scoreboardAfter.runs).toBe(1);
    expect(nextCycleBall.scoreboardAfter.target).toBeNull();
  });

  it('reports isOverComplete only when a legal 6th ball finishes the over', () => {
    const sixLegal = [
      legalBall(1, 1, 1),
      legalBall(1, 1, 2),
      legalBall(1, 1, 3),
      legalBall(1, 1, 4),
      legalBall(1, 1, 5),
      legalBall(1, 1, 6),
    ];
    expect(computeInningsState(sixLegal, 5, null).isOverComplete).toBe(true);

    const wideAfterSix: BallRecord[] = [
      ...sixLegal,
      {
        innings: 1,
        overNum: 2,
        ballInOver: 0,
        isLegal: false,
        runsBatter: 0,
        runsExtras: 1,
        extraType: 'wide',
        isWicket: false,
        wicketType: null,
      },
    ];
    expect(computeInningsState(wideAfterSix, 5, null).isOverComplete).toBe(false);
  });
});
