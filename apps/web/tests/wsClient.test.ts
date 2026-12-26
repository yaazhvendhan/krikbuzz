import type { BallPayload } from '@krikbuzz/shared';
import { describe, expect, it } from 'vitest';
import { parseApiError } from '../src/lib/api.js';
import { getDeliveryBadge } from '../src/lib/ballFormat.js';
import {
  buildWsUrl,
  calculateBackoffDelayMs,
  patchBallCommentary,
  upsertBallSorted,
} from '../src/lib/wsClient.js';

function makeBall(seq: number, overrides: Partial<BallPayload> = {}): BallPayload {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    cycleId: 1,
    innings: 1,
    over: 1,
    ballInOver: seq,
    isLegal: true,
    runsBatter: 1,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    commentary: null,
    scoreboard: {
      runs: seq,
      wickets: 0,
      overs: `0.${seq}`,
      runRate: 6,
      target: null,
    },
    createdAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  };
}

describe('WS client helpers', () => {
  it('computes exponential backoff with max cap', () => {
    expect(calculateBackoffDelayMs(0)).toBe(1000);
    expect(calculateBackoffDelayMs(1)).toBe(2000);
    expect(calculateBackoffDelayMs(2)).toBe(4000);
    expect(calculateBackoffDelayMs(3)).toBe(8000);
    expect(calculateBackoffDelayMs(4)).toBe(15000);
    expect(calculateBackoffDelayMs(10)).toBe(15000);
  });

  it('builds ws/wss URLs with matchId and since query parameters', () => {
    expect(buildWsUrl('http://localhost:4000', 'demo', 12)).toBe(
      'ws://localhost:4000/ws?matchId=demo&since=12',
    );
    expect(buildWsUrl('https://krikbuzz.live', 'demo', 0)).toBe(
      'wss://krikbuzz.live/ws?matchId=demo&since=0',
    );
    expect(buildWsUrl('https://krikbuzz.live', 'demo', -5)).toBe(
      'wss://krikbuzz.live/ws?matchId=demo&since=0',
    );
  });

  it('deduplicates balls in ascending seq order and patches async commentary smoothly', () => {
    let balls: BallPayload[] = [];
    balls = upsertBallSorted(balls, makeBall(3));
    balls = upsertBallSorted(balls, makeBall(1));
    balls = upsertBallSorted(balls, makeBall(2));
    expect(balls.map((b) => b.seq)).toEqual([1, 2, 3]);

    // Patch async commentary onto seq 2
    balls = patchBallCommentary(balls, 2, 'Crunched through cover for four!');
    expect(balls[1]?.commentary).toBe('Crunched through cover for four!');

    // Re-receiving seq 2 with commentary=null preserves already-patched commentary
    balls = upsertBallSorted(balls, makeBall(2, { commentary: null }));
    expect(balls).toHaveLength(3);
    expect(balls[1]?.commentary).toBe('Crunched through cover for four!');
  });
});

describe('API error parsing and delivery badges', () => {
  it('parses 409, 422 (reason), and 429 (Retry-After) error responses', async () => {
    const err409 = await parseApiError(
      new Response(JSON.stringify({ error: 'Over has already started' }), { status: 409 }),
    );
    expect(err409.status).toBe(409);
    expect(err409.message).toBe('Over has already started');

    const err422 = await parseApiError(
      new Response(
        JSON.stringify({ error: 'Message blocked by moderation', reason: 'Abusive language' }),
        { status: 422 },
      ),
    );
    expect(err422.status).toBe(422);
    expect(err422.reason).toBe('Abusive language');

    const err429 = await parseApiError(
      new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
        status: 429,
        headers: { 'Retry-After': '7' },
      }),
    );
    expect(err429.status).toBe(429);
    expect(err429.retryAfterSeconds).toBe(7);
  });

  it('formats crisp delivery badges for wickets, boundaries, extras, and dots', () => {
    expect(getDeliveryBadge(makeBall(1, { isWicket: true })).label).toBe('W');
    expect(getDeliveryBadge(makeBall(1, { runsBatter: 6 })).label).toBe('6');
    expect(getDeliveryBadge(makeBall(1, { runsBatter: 4 })).label).toBe('4');
    expect(getDeliveryBadge(makeBall(1, { runsBatter: 0 })).label).toBe('•');
    expect(getDeliveryBadge(makeBall(1, { extraType: 'wide', runsExtras: 1 })).label).toBe('WD');
    expect(
      getDeliveryBadge(makeBall(1, { extraType: 'noball', runsBatter: 4, runsExtras: 1 })).label,
    ).toBe('5NB');
  });
});
