import type {
  AuthUser,
  BallPayload,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
} from '@krikbuzz/shared';
import { useMemo, useState, type FormEvent } from 'react';
import { ApiError, submitPrediction } from '../lib/api.js';
import { AlertIcon, CheckCircleIcon, LockIcon, TrophyIcon } from './Icons.js';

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
        text: `Locked in "${bucket}" for Innings ${innings}, Over ${effectiveOver} (+10 exact, +3 adjacent).`,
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
    <div className="divide-y divide-[#E2E8F0]">
      <section aria-label="Over prediction form" className="p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#111827]">Predict Next Over</h2>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-[#52606D]">
            INN {innings} · 10 / 3 / 0 pts
          </span>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-3.5 space-y-3.5">
          <div>
            <span className="block text-xs font-semibold text-[#52606D]">Select over</span>
            <div className="mt-1.5 grid grid-cols-5 gap-1.5" role="group" aria-label="Over number">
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
                    className={`tabular-nums inline-flex items-center justify-center gap-0.5 rounded-md border px-1 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] ${
                      selected
                        ? 'border-[#009270] bg-[#009270] text-white'
                        : locked
                          ? 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-400 hover:border-slate-300'
                          : 'border-[#CBD5E1] bg-white text-[#111827] hover:border-[#009270]'
                    }`}
                  >
                    <span>Ov {overNum}</span>
                    {locked && <LockIcon className="h-3 w-3 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold text-[#52606D]">Runs in over</span>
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
                    className={`rounded-md border px-2 py-2.5 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] ${
                      active
                        ? 'border-[#009270] bg-emerald-50 text-[#007A5E]'
                        : 'border-[#E2E8F0] bg-white text-[#111827] hover:border-[#CBD5E1] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <span className="tabular-nums block text-base font-extrabold">{opt.label}</span>
                    <span className="mt-0.5 block text-[10px] font-medium text-[#52606D]">
                      {opt.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {isOverStarted && (
            <p className="text-xs font-medium text-[#B45309]">
              Over {effectiveOver} has already started — new predictions are locked.
            </p>
          )}

          {feedback && (
            <div
              role="alert"
              className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                feedback.kind === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-[#065F46]'
                  : feedback.kind === 'warning'
                    ? 'border-amber-200 bg-amber-50 text-[#92400E]'
                    : 'border-red-200 bg-red-50 text-[#991B1B]'
              }`}
            >
              {feedback.kind === 'success' ? (
                <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#047857]" />
              ) : (
                <AlertIcon
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    feedback.kind === 'warning' ? 'text-[#B45309]' : 'text-[#DC2626]'
                  }`}
                />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-[#009270] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#007A5E] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] focus-visible:ring-offset-2"
          >
            {!user
              ? 'Sign In to Predict'
              : submitting
                ? 'Locking Prediction…'
                : `Submit Prediction for Over ${effectiveOver}`}
          </button>
        </form>
      </section>

      <section aria-label="Live leaderboard" className="p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <TrophyIcon className="h-4 w-4 text-[#B45309]" />
            <h2 className="text-sm font-bold text-[#111827]">Leaderboard</h2>
          </div>
          <span className="text-[11px] font-medium text-[#52606D]">Updates every over</span>
        </div>

        {leaderboardError && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#991B1B]"
          >
            <span>{leaderboardError}</span>
            <button
              type="button"
              onClick={onRetryLeaderboard}
              className="rounded-md bg-white px-2 py-1 font-semibold text-[#DC2626] ring-1 ring-inset ring-red-200 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]"
            >
              Retry
            </button>
          </div>
        )}

        {leaderboardLoading && leaderboard.length === 0 ? (
          <div className="mt-3 space-y-2" aria-busy="true">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-9 animate-pulse rounded-md bg-slate-100" />
            ))}
          </div>
        ) : leaderboard.length === 0 ? (
          <div className="mt-3 rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-6 text-center">
            <p className="text-xs font-semibold text-[#334155]">No predictions scored yet</p>
            <p className="mt-1 text-[11px] text-[#52606D]">
              Lock in an over prediction above to claim the top spot.
            </p>
          </div>
        ) : (
          <div className="mt-3 overflow-hidden rounded-md border border-[#E2E8F0] bg-white">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[#52606D]">
              <span>Fan</span>
              <span>Pts</span>
            </div>
            <ol className="divide-y divide-slate-100">
              {leaderboard.map((entry) => {
                const isMe = user?.id === entry.userId;
                return (
                  <li
                    key={entry.userId}
                    className={`flex items-center justify-between gap-3 px-3 py-2 text-sm ${
                      isMe ? 'bg-emerald-50/70' : ''
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`tabular-nums inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                          entry.rank === 1
                            ? 'bg-[#009270] text-white'
                            : entry.rank === 2
                              ? 'bg-slate-200 text-[#111827]'
                              : 'bg-slate-100 text-[#52606D]'
                        }`}
                      >
                        {entry.rank}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-[#111827]">
                          {entry.name}
                          {isMe ? ' (you)' : ''}
                        </p>
                        <p className="text-[11px] text-[#52606D]">
                          {entry.predictionsCount} pick{entry.predictionsCount === 1 ? '' : 's'} ·{' '}
                          {entry.exactHits} exact
                        </p>
                      </div>
                    </div>
                    <span className="tabular-nums text-sm font-extrabold text-[#007A5E]">
                      {entry.points}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </section>
    </div>
  );
}
