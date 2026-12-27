import type { AuthUser, BallPayload, MatchSummary, SimulateBallRequest } from '@krikbuzz/shared';
import { useState } from 'react';
import { formatOversRemainingBalls, getDeliveryBadge } from '../lib/ballFormat.js';
import type { ConnectionStatus } from '../lib/wsClient.js';
import { BellIcon } from './Icons.js';

interface ScoreboardHeaderProps {
  match: MatchSummary | null;
  loading: boolean;
  recentOverBalls: BallPayload[];
  connectionStatus: ConnectionStatus;
  user: AuthUser | null;
  simulating: boolean;
  alertsEnabled: boolean;
  alertsBusy: boolean;
  onEnableAlerts: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
  onSimulate: (override?: SimulateBallRequest) => void;
}

const STATUS_META: Record<
  ConnectionStatus,
  { label: string; dotClass: string; pillClass: string }
> = {
  live: {
    label: 'LIVE',
    dotClass: 'bg-white animate-pulse',
    pillClass: 'bg-[#DC2626] text-white',
  },
  connecting: {
    label: 'CONNECTING',
    dotClass: 'bg-amber-200 animate-pulse',
    pillClass: 'bg-amber-700/80 text-white',
  },
  reconnecting: {
    label: 'RECONNECTING',
    dotClass: 'bg-amber-200 animate-pulse',
    pillClass: 'bg-amber-700/80 text-white',
  },
  offline: {
    label: 'OFFLINE',
    dotClass: 'bg-slate-200',
    pillClass: 'bg-slate-800/80 text-white',
  },
};

export function ScoreboardHeader({
  match,
  loading,
  recentOverBalls,
  connectionStatus,
  user,
  simulating,
  alertsEnabled,
  alertsBusy,
  onEnableAlerts,
  onOpenAuth,
  onLogout,
  onSimulate,
}: ScoreboardHeaderProps) {
  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const status = STATUS_META[connectionStatus];
  const battingTeam = match ? (match.currentInnings === 1 ? match.teamA : match.teamB) : '';
  const bowlingTeam = match ? (match.currentInnings === 1 ? match.teamB : match.teamA) : '';

  const needsRuns =
    match && match.scoreboard.target !== null
      ? Math.max(0, match.scoreboard.target - match.scoreboard.runs)
      : null;
  const ballsRemaining = match
    ? formatOversRemainingBalls(match.scoreboard.overs, match.oversLimit)
    : 0;

  let chaseLine: { text: string; toneClass: string } | null = null;
  if (match && match.scoreboard.target !== null && needsRuns !== null) {
    if (needsRuns <= 0) {
      chaseLine = {
        text: `${battingTeam} won the match`,
        toneClass: 'text-[#009270]',
      };
    } else if (match.status === 'completed') {
      chaseLine = {
        text: `${bowlingTeam} won by ${needsRuns - 1} run${needsRuns - 1 === 1 ? '' : 's'}`,
        toneClass: 'text-[#DC2626]',
      };
    } else {
      chaseLine = {
        text: `${battingTeam} need ${needsRuns} run${needsRuns === 1 ? '' : 's'} in ${ballsRemaining} ball${ballsRemaining === 1 ? '' : 's'}`,
        toneClass: ballsRemaining <= 6 ? 'text-[#DC2626]' : 'text-[#009270]',
      };
    }
  }

  return (
    <header className="sticky top-0 z-30 shadow-xs">
      {/* Solid turf-green broadcast navbar */}
      <div className="bg-[#009270] text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white text-xs font-black tracking-tight text-[#009270]">
              KB
            </span>
            <span className="truncate text-sm font-bold tracking-tight text-white sm:text-base">
              Krikbuzz Live
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wider ${status.pillClass}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} aria-hidden="true" />
              {status.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={onEnableAlerts}
              disabled={alertsBusy || alertsEnabled}
              aria-pressed={alertsEnabled}
              aria-label={alertsEnabled ? 'Wicket Alerts On' : 'Enable Wicket Alerts'}
              title={alertsEnabled ? 'Wicket alerts enabled' : 'Enable Wicket Alerts'}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:w-auto sm:gap-1 sm:px-2.5 sm:text-xs sm:font-medium ${
                alertsEnabled
                  ? 'bg-white/20 text-white'
                  : 'bg-black/15 text-white hover:bg-black/25 disabled:opacity-60'
              }`}
            >
              <BellIcon className="h-4 w-4 shrink-0" />
              <span className="hidden md:inline">
                {alertsEnabled ? 'Alerts On' : alertsBusy ? 'Enabling…' : 'Alerts'}
              </span>
            </button>

            {user?.role === 'admin' && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setSimMenuOpen((v) => !v)}
                  disabled={simulating}
                  aria-expanded={simMenuOpen}
                  aria-label="Simulate delivery"
                  className="h-8 rounded-md bg-white/15 px-2.5 text-xs font-semibold text-white transition hover:bg-white/25 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {simulating ? 'Bowling…' : 'Simulate'}
                </button>
                {simMenuOpen && (
                  <div className="absolute right-0 z-40 mt-1.5 w-36 rounded-lg border border-slate-200 bg-white p-1 text-[#111827] shadow-lg">
                    {[
                      { label: 'Auto Delivery', override: undefined },
                      { label: 'Boundary (4)', override: { runsBatter: 4 } },
                      { label: 'Maximum (6)', override: { runsBatter: 6 } },
                      {
                        label: 'Wicket',
                        override: { isWicket: true, wicketType: 'bowled' as const },
                      },
                      { label: 'Wide', override: { extraType: 'wide' as const, runsExtras: 1 } },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => {
                          setSimMenuOpen(false);
                          onSimulate(opt.override);
                        }}
                        className="block w-full rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-[#111827] transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]"
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {user ? (
              <div className="flex items-center gap-2">
                <span className="hidden text-xs font-medium text-white/95 sm:inline">
                  {user.name}
                  {user.role === 'admin' && (
                    <span className="ml-1 rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                      Admin
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  className="h-8 rounded-md border border-white/40 bg-transparent px-2.5 text-xs font-semibold text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="h-8 rounded-md bg-white px-3 text-xs font-bold text-[#007A5E] transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Crisp white scoreboard sheet */}
      <div className="border-b border-[#E2E8F0] bg-white">
        <div className="mx-auto max-w-6xl px-4">
          {loading && !match ? (
            <div className="py-3 animate-pulse">
              <div className="h-3.5 w-40 rounded bg-slate-200" />
              <div className="mt-2 h-8 w-36 rounded bg-slate-200" />
            </div>
          ) : match ? (
            <>
              <div className="py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#52606D]">
                    <span className="font-bold text-[#111827]">{battingTeam}</span>
                    <span aria-hidden="true">vs</span>
                    <span className="font-medium text-[#52606D]">{bowlingTeam}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#52606D]">
                      INN {match.currentInnings}
                    </span>
                    {match.status === 'completed' && (
                      <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#DC2626]">
                        FINAL
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span className="tabular-nums text-[28px] font-extrabold leading-none tracking-tight text-[#111827] sm:text-[32px]">
                    {match.scoreboard.runs}/{match.scoreboard.wickets}
                  </span>
                  <span className="tabular-nums text-sm font-medium text-[#52606D]">
                    ({match.scoreboard.overs}/{match.oversLimit}.0)
                  </span>
                  <span className="tabular-nums text-xs font-medium text-[#52606D]">
                    CRR{' '}
                    <span className="font-bold text-[#111827]">
                      {match.scoreboard.runRate.toFixed(2)}
                    </span>
                  </span>
                  {match.scoreboard.target !== null && (
                    <span className="tabular-nums text-xs font-medium text-[#52606D]">
                      Target{' '}
                      <span className="font-bold text-[#111827]">{match.scoreboard.target}</span>
                    </span>
                  )}
                </div>

                {chaseLine && (
                  <p className={`tabular-nums mt-1 text-xs font-semibold ${chaseLine.toneClass}`}>
                    {chaseLine.text}
                  </p>
                )}
              </div>

              {recentOverBalls.length > 0 && (
                <div
                  className="flex items-center gap-1.5 overflow-x-auto border-t border-slate-100 py-2"
                  aria-label="Recent deliveries in current over"
                >
                  <span className="mr-1 shrink-0 text-[10px] font-bold uppercase tracking-wider text-[#52606D]">
                    This Over
                  </span>
                  {recentOverBalls.map((ball) => {
                    const badge = getDeliveryBadge(ball);
                    return (
                      <span
                        key={ball.seq}
                        title={`Over ${ball.over - 1}.${ball.ballInOver}: ${ball.bowler} to ${ball.batter}`}
                        className={`tabular-nums inline-flex h-[26px] min-w-[26px] shrink-0 items-center justify-center rounded-full px-1 text-[11px] font-bold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="py-3 text-xs text-[#52606D]">No live match data available yet.</div>
          )}
        </div>
      </div>
    </header>
  );
}
