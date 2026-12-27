import type { BallPayload, InningsSummaryFrame } from '@krikbuzz/shared';
import { formatWicketType, getDeliveryBadge } from '../lib/ballFormat.js';
import { LivePulseIcon } from './Icons.js';

interface LiveFeedProps {
  balls: BallPayload[];
  loading: boolean;
  error: string | null;
  inningsSummary: InningsSummaryFrame | null;
  onRetry: () => void;
}

function cleanCommentaryText(text: string): string {
  return text.replace(
    /\b(run_out|hit_wicket|caught_and_bowled|obstructing_the_field|timed_out|retired_out)\b/g,
    (match) => match.replace(/_/g, ' '),
  );
}

export function LiveFeed({ balls, loading, error, inningsSummary, onRetry }: LiveFeedProps) {
  const reversed = [...balls].reverse();

  return (
    <section aria-label="Ball-by-ball live commentary" className="space-y-3">
      {inningsSummary && (
        <div className="animate-fade-in rounded-lg border border-[#E2E8F0] border-l-4 border-l-[#009270] bg-[#F8FAFC] px-4 py-3.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#007A5E]">
            Innings {inningsSummary.innings} • Key Takeaways
          </p>
          <ul className="mt-2 space-y-1.5 text-sm leading-snug text-[#111827]">
            {inningsSummary.highlights.map((line, i) => (
              <li key={i} className="flex items-start gap-2">
                <span
                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#009270]"
                  aria-hidden="true"
                />
                <span>{cleanCommentaryText(line)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-[#991B1B]"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 rounded-md bg-white px-2.5 py-1 font-semibold text-[#DC2626] ring-1 ring-inset ring-red-200 transition hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]"
          >
            Retry
          </button>
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-[#E2E8F0] bg-white">
        <div className="border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[#52606D]">
            Ball-by-Ball Commentary
          </h2>
        </div>

        {loading && balls.length === 0 ? (
          <div className="divide-y divide-slate-100" aria-busy="true" aria-label="Loading feed">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex animate-pulse gap-3 px-4 py-3">
                <div className="w-12 shrink-0 space-y-1.5">
                  <div className="h-3 w-8 rounded bg-slate-200" />
                  <div className="h-6 w-6 rounded-full bg-slate-200" />
                </div>
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-36 rounded bg-slate-200" />
                  <div className="h-3.5 w-4/5 rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : reversed.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <LivePulseIcon className="mx-auto h-7 w-7 text-slate-400" />
            <p className="mt-2.5 text-sm font-semibold text-[#111827]">
              Waiting for the first delivery
            </p>
            <p className="mt-1 text-xs text-[#52606D]">
              Live commentary updates automatically every few seconds.
            </p>
          </div>
        ) : (
          <ol className="divide-y divide-slate-100" aria-label="Deliveries">
            {reversed.map((ball) => {
              const badge = getDeliveryBadge(ball);
              const rowTint = ball.isWicket
                ? 'bg-red-50/60 border-l-[3px] border-l-[#DC2626]'
                : ball.extraType === 'none' && ball.runsBatter === 4
                  ? 'bg-blue-50/40 border-l-[3px] border-l-[#1D4ED8]'
                  : ball.extraType === 'none' && ball.runsBatter === 6
                    ? 'bg-emerald-50/40 border-l-[3px] border-l-[#047857]'
                    : 'border-l-[3px] border-l-transparent';

              return (
                <li
                  key={ball.seq}
                  className={`animate-fade-in flex items-start gap-3 px-4 py-3 ${rowTint}`}
                >
                  <div className="flex w-12 shrink-0 flex-col items-center gap-1 pt-0.5">
                    <span className="tabular-nums text-[11px] font-bold text-[#52606D]">
                      {ball.over - 1}.{ball.ballInOver}
                    </span>
                    <span
                      className={`tabular-nums inline-flex h-[24px] min-w-[24px] items-center justify-center rounded-full px-1 text-[11px] font-bold ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="truncate text-sm font-bold text-[#111827]">
                        {ball.bowler} <span className="font-normal text-[#52606D]">to</span>{' '}
                        {ball.batter}
                      </p>
                      <span className="tabular-nums shrink-0 text-xs font-semibold text-[#52606D]">
                        {ball.scoreboard.runs}/{ball.scoreboard.wickets}
                      </span>
                    </div>

                    {ball.commentary ? (
                      <p className="animate-fade-in mt-1 text-sm leading-relaxed text-[#334155]">
                        {cleanCommentaryText(ball.commentary)}
                      </p>
                    ) : Date.now() - Date.parse(ball.createdAt) < 10_000 ? (
                      <p
                        className="mt-1 flex items-center gap-1.5 text-xs text-[#52606D]"
                        aria-label="Generating commentary"
                      >
                        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#009270]" />
                        <span>Commentary incoming…</span>
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-[#52606D]">
                        {ball.isWicket
                          ? `Wicket (${formatWicketType(ball.wicketType)})`
                          : `${ball.runsBatter + ball.runsExtras} run${ball.runsBatter + ball.runsExtras === 1 ? '' : 's'}${ball.extraType !== 'none' ? ` (${ball.extraType})` : ''}`}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
