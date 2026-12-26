import type { BallPayload, MatchSummary } from '@krikbuzz/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { urlBase64ToUint8Array } from '../src/lib/pushClient.js';
import { loadCachedScorecard, saveCachedScorecard } from '../src/lib/scorecardCache.js';
import { isSpeechRecognitionSupported, isSpeechSynthesisSupported } from '../src/lib/voice.js';

function makeLocalStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

const sampleMatch: MatchSummary = {
  id: 'demo',
  teamA: 'Mumbai Mavericks',
  teamB: 'Bengaluru Blazers',
  status: 'live',
  currentCycle: 1,
  currentInnings: 1,
  oversLimit: 5,
  scoreboard: { runs: 24, wickets: 1, overs: '2.0', runRate: 12, target: null },
  latestSeq: 12,
};

const sampleBall: BallPayload = {
  type: 'ball',
  seq: 12,
  matchId: 'demo',
  cycleId: 1,
  innings: 1,
  over: 2,
  ballInOver: 6,
  isLegal: true,
  runsBatter: 4,
  runsExtras: 0,
  extraType: 'none',
  isWicket: false,
  wicketType: null,
  batter: 'R. Sharma',
  bowler: 'M. Starc',
  commentary: 'Driven through cover!',
  scoreboard: { runs: 24, wickets: 1, overs: '2.0', runRate: 12, target: null },
  createdAt: '2026-12-26T12:00:00.000Z',
};

describe('PWA scorecard cache, VAPID decoding, and voice fallbacks', () => {
  const storage = makeLocalStorage();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('window', { localStorage: storage });
  });

  it('persists and restores the latest scorecard snapshot from localStorage', () => {
    expect(loadCachedScorecard()).toBeNull();
    saveCachedScorecard(sampleMatch, [sampleBall]);

    const loaded = loadCachedScorecard();
    expect(loaded).not.toBeNull();
    expect(loaded?.match).toEqual(sampleMatch);
    expect(loaded?.balls).toEqual([sampleBall]);
    expect(loaded?.cachedAt).toBeTruthy();

    storage.setItem('krikbuzz_scorecard_cache_v1', '{broken-json');
    expect(loadCachedScorecard()).toBeNull();
  });

  it('decodes base64url VAPID public key into a Uint8Array', () => {
    // base64url for "hello" -> "aGVsbG8"
    const bytes = urlBase64ToUint8Array('aGVsbG8');
    expect(Array.from(bytes)).toEqual([104, 101, 108, 108, 111]);
  });

  it('detects unsupported Web Speech APIs gracefully', () => {
    expect(isSpeechRecognitionSupported()).toBe(false);
    expect(isSpeechSynthesisSupported()).toBe(false);
  });
});
