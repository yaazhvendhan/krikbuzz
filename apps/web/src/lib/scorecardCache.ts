import {
  cachedScorecardSchema,
  type BallPayload,
  type CachedScorecard,
  type MatchSummary,
} from '@krikbuzz/shared';

const SCORECARD_CACHE_KEY = 'krikbuzz_scorecard_cache_v1';
const MAX_CACHED_BALLS = 50;

export function saveCachedScorecard(match: MatchSummary, balls: ReadonlyArray<BallPayload>): void {
  try {
    const payload: CachedScorecard = {
      match,
      balls: balls.slice(-MAX_CACHED_BALLS),
      cachedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(SCORECARD_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function loadCachedScorecard(): CachedScorecard | null {
  try {
    const raw = window.localStorage.getItem(SCORECARD_CACHE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = cachedScorecardSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
