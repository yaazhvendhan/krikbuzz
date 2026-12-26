import type { BallPayload, InningsSummaryFrame } from '@krikbuzz/shared';
import { getDeliveryBadge } from '../lib/ballFormat.js';
import { LivePulseIcon, SparkleIcon } from './Icons.js';

interface LiveFeedProps {
  balls: BallPayload[];
  loading: boolean;
  error: string | null;
  inningsSummary: InningsSummaryFrame | null;
  onRetry: () => void;
}

export function LiveFeed({ balls, loading, error, inningsSummary, onRetry }: LiveFeedProps) {
  const reversed = [...balls].reverse();

  return (
    <section aria-label="Ball-by-ball live feed" className="space-y-3">
      {inningsSummary && (
        <div className="animate-fade-in rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-950/60 to-slate-900/90 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300">
            <SparkleIcon className="h-4 w-4" />
            <span>
              Innings {inningsSummary.innings} Summary · Cycle {inningsSummary.cycleId}
            </span>
          </div>
          <ul className="mt-2.5 space-y-1.5 text-sm text-slate-200">
            {inningsSummary.highlights.map((line, i) => (
              <li key={i} className="flex items-start gap-2">
                <span
                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400"
                  aria-hidden="true"
                />
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 rounded-lg bg-rose-500/20 px-2.5 py-1 font-semibold text-rose-100 transition hover:bg-rose-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            Retry
          </button>
        </div>
      )}

      {loading && balls.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true" aria-label="Loading deliveries">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="animate-pulse rounded-2xl border border-slate-800/80 bg-slate-900/60 p-3.5"
            >
              <div className="flex items-start gap-3">
                <div className="h-9 w-9 shrink-0 rounded-full bg-slate-800" />
                <div className="flex-1 space-y-2">
                  <div className="flex justify-between">
                    <div className="h-3.5 w-28 rounded bg-slate-800" />
                    <div className="h-3.5 w-14 rounded bg-slate-800" />
                  </div>
                  <div className="h-3.5 w-3/4 rounded bg-slate-800/80" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : reversed.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
          <LivePulseIcon className="mx-auto h-8 w-8 text-slate-600" />
          <p className="mt-3 text-sm font-medium text-slate-300">Waiting for the first delivery</p>
          <p className="mt-1 text-xs text-slate-500">
            Live balls will appear here automatically every few seconds.
          </p>
        </div>
      ) : (
        <ol className="space-y-2.5" aria-label="Deliveries">
          {reversed.map((ball, idx) => {
            const badge = getDeliveryBadge(ball);
            const isLatest = idx === 0;
            return (
              <li
                key={ball.seq}
                className={`animate-fade-in rounded-2xl border p-3.5 transition ${
                  ball.isWicket
                    ? 'border-rose-500/40 bg-rose-950/20'
                    : isLatest
                      ? 'border-emerald-500/30 bg-slate-900/90'
                      : 'border-slate-800/80 bg-slate-900/60'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`tabular-nums mt-0.5 inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-extrabold ${badge.className}`}
                  >
                    {badge.label}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-white">
                        {ball.bowler} <span className="font-normal text-slate-400">to</span>{' '}
                        {ball.batter}
                      </p>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="tabular-nums rounded bg-slate-800 px-1.5 py-0.5 font-semibold text-slate-200">
                          {ball.over - 1}.{ball.ballInOver}
                        </span>
                        <span className="tabular-nums text-slate-400">
                          {ball.scoreboard.runs}/{ball.scoreboard.wickets}
                        </span>
                      </div>
                    </div>

                    {ball.commentary ? (
                      <p className="animate-fade-in mt-1.5 text-sm leading-relaxed text-slate-300">
                        {ball.commentary}
                      </p>
                    ) : Date.now() - Date.parse(ball.createdAt) < 10_000 ? (
                      <p
                        className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500"
                        aria-label="Generating commentary"
                      >
                        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-slate-500" />
                        <span>Commentary incoming…</span>
                      </p>
                    ) : (
                      <p className="mt-1.5 text-xs text-slate-500">
                        {ball.isWicket
                          ? `Wicket (${ball.wicketType ?? 'out'})`
                          : `${ball.runsBatter + ball.runsExtras} run${ball.runsBatter + ball.runsExtras === 1 ? '' : 's'}${ball.extraType !== 'none' ? ` (${ball.extraType})` : ''}`}
                      </p>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
