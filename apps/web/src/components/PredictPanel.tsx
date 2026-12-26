import type {
  AuthUser,
  BallPayload,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
} from '@krikbuzz/shared';
import { useMemo, useState, type FormEvent } from 'react';
import { ApiError, submitPrediction } from '../lib/api.js';
import { AlertIcon, CheckCircleIcon, TrophyIcon } from './Icons.js';

interface PredictPanelProps {
  matchId: string;
  match: MatchSummary | null;
  balls: BallPayload[];
  user: AuthUser | null;
  token: string | null;
  leaderboard: LeaderboardEntry[];
  leaderboardLoading: boolean;
  leaderboardError: string | null;
  onRequireAuth: () => void;
  onPredictionSubmitted: () => void;
  onRetryLeaderboard: () => void;
}

const BUCKETS: ReadonlyArray<{ value: PredictionBucket; label: string; hint: string }> = [
  { value: '0-5', label: '0–5', hint: 'Quiet over' },
  { value: '6-10', label: '6–10', hint: 'Steady pace' },
  { value: '11+', label: '11+', hint: 'Big over' },
];

export function PredictPanel({
  matchId,
  match,
  balls,
  user,
  token,
  leaderboard,
  leaderboardLoading,
  leaderboardError,
  onRequireAuth,
  onPredictionSubmitted,
  onRetryLeaderboard,
}: PredictPanelProps) {
  const innings = match?.currentInnings ?? 1;
  const oversLimit = match?.oversLimit ?? 5;
  const currentCycle = match?.currentCycle ?? 1;

  const startedOvers = useMemo(() => {
    const set = new Set<number>();
    for (const b of balls) {
      if (b.cycleId === currentCycle && b.innings === innings) {
        set.add(b.over);
      }
    }
    return set;
  }, [balls, currentCycle, innings]);

  const defaultOpenOver = useMemo(() => {
    for (let o = 1; o <= oversLimit; o += 1) {
      if (!startedOvers.has(o)) {
        return o;
      }
    }
    return oversLimit;
  }, [oversLimit, startedOvers]);

  const [selectedOver, setSelectedOver] = useState<number>(defaultOpenOver);
  const [bucket, setBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const effectiveOver =
    selectedOver >= 1 && selectedOver <= oversLimit ? selectedOver : defaultOpenOver;
  const isOverStarted = match?.status === 'completed' || startedOvers.has(effectiveOver);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || !token) {
      onRequireAuth();
      return;
    }
    setFeedback(null);
    setSubmitting(true);

    try {
      await submitPrediction(matchId, token, {
        innings,
        over: effectiveOver,
        bucket,
      });
      setFeedback({
        kind: 'success',
        text: `Locked in "${bucket}" for Innings ${innings}, Over ${effectiveOver}! (+10 exact, +3 adjacent)`,
      });
      onPredictionSubmitted();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409) {
          setFeedback({ kind: 'warning', text: err.message });
        } else if (err.status === 401) {
          setFeedback({ kind: 'warning', text: 'Please sign in again to submit predictions.' });
          onRequireAuth();
        } else {
          setFeedback({ kind: 'error', text: err.reason ?? err.message });
        }
      } else {
        setFeedback({ kind: 'error', text: 'Could not submit prediction. Try again.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <section
        aria-label="Over prediction form"
        className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white">Predict Next Over</h2>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
            Inn {innings} · 10 / 3 / 0 pts
          </span>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-3.5 space-y-3.5">
          <div>
            <span className="block text-xs font-medium text-slate-400">Select over</span>
            <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Over number">
              {Array.from({ length: oversLimit }, (_, i) => i + 1).map((overNum) => {
                const locked = match?.status === 'completed' || startedOvers.has(overNum);
                const selected = effectiveOver === overNum;
                return (
                  <button
                    key={overNum}
                    type="button"
                    onClick={() => {
                      setSelectedOver(overNum);
                      setFeedback(null);
                    }}
                    aria-pressed={selected}
                    className={`tabular-nums rounded-xl px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      selected
                        ? 'bg-emerald-500 text-slate-950'
                        : locked
                          ? 'border border-slate-800 bg-slate-950/60 text-slate-500'
                          : 'border border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    Over {overNum}
                    {locked ? ' 🔒' : ''}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-400">Runs in over</span>
            <div
              className="mt-1.5 grid grid-cols-3 gap-2"
              role="radiogroup"
              aria-label="Predicted run bucket"
            >
              {BUCKETS.map((opt) => {
                const active = bucket === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setBucket(opt.value)}
                    className={`rounded-xl border px-2 py-2.5 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      active
                        ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <span className="tabular-nums block text-base font-extrabold">{opt.label}</span>
                    <span className="mt-0.5 block text-[10px] text-slate-400">{opt.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {isOverStarted && (
            <p className="text-xs text-amber-300/90">
              Over {effectiveOver} has already started — server will lock new predictions (409).
            </p>
          )}

          {feedback && (
            <div
              role="alert"
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                feedback.kind === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : feedback.kind === 'warning'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              {feedback.kind === 'success' ? (
                <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <AlertIcon
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    feedback.kind === 'warning' ? 'text-amber-400' : 'text-rose-400'
                  }`}
                />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            {!user
              ? 'Sign In to Predict'
              : submitting
                ? 'Locking Prediction…'
                : `Submit Prediction for Over ${effectiveOver}`}
          </button>
        </form>
      </section>

      <section
        aria-label="Live leaderboard"
        className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <TrophyIcon className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-bold text-white">Leaderboard</h2>
          </div>
          <span className="text-[11px] text-slate-400">Updates after every over</span>
        </div>

        {leaderboardError && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            <span>{leaderboardError}</span>
            <button
              type="button"
              onClick={onRetryLeaderboard}
              className="rounded-lg bg-rose-500/20 px-2 py-1 font-semibold hover:bg-rose-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              Retry
            </button>
          </div>
        )}

        {leaderboardLoading && leaderboard.length === 0 ? (
          <div className="mt-3 space-y-2" aria-busy="true">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-10 animate-pulse rounded-xl bg-slate-800/70" />
            ))}
          </div>
        ) : leaderboard.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-slate-800 px-4 py-6 text-center">
            <p className="text-xs font-medium text-slate-300">No predictions scored yet</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Lock in an over prediction above to claim the #1 spot.
            </p>
          </div>
        ) : (
          <ol className="mt-3 space-y-1.5">
            {leaderboard.map((entry) => {
              const isMe = user?.id === entry.userId;
              return (
                <li
                  key={entry.userId}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm ${
                    isMe
                      ? 'border-emerald-500/40 bg-emerald-500/10'
                      : 'border-slate-800/70 bg-slate-950/60'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`tabular-nums inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        entry.rank === 1
                          ? 'bg-amber-400 text-slate-950'
                          : entry.rank === 2
                            ? 'bg-slate-300 text-slate-950'
                            : entry.rank === 3
                              ? 'bg-amber-700 text-amber-100'
                              : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {entry.rank}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">
                        {entry.name}
                        {isMe ? ' (you)' : ''}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {entry.predictionsCount} pick{entry.predictionsCount === 1 ? '' : 's'} ·{' '}
                        {entry.exactHits} exact
                      </p>
                    </div>
                  </div>
                  <span className="tabular-nums text-sm font-extrabold text-emerald-300">
                    {entry.points} pts
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
