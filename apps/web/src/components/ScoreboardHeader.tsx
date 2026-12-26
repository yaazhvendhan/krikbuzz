import type { AuthUser, BallPayload, MatchSummary, SimulateBallRequest } from '@krikbuzz/shared';
import { useState } from 'react';
import { getDeliveryBadge } from '../lib/ballFormat.js';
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

const STATUS_BADGE: Record<
  ConnectionStatus,
  { label: string; dotClass: string; pillClass: string }
> = {
  live: {
    label: 'Live',
    dotClass: 'bg-emerald-400 animate-pulse',
    pillClass: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  },
  connecting: {
    label: 'Connecting',
    dotClass: 'bg-amber-400 animate-pulse',
    pillClass: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  },
  reconnecting: {
    label: 'Reconnecting…',
    dotClass: 'bg-amber-400 animate-pulse',
    pillClass: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  },
  offline: {
    label: 'Offline',
    dotClass: 'bg-rose-400',
    pillClass: 'bg-rose-500/15 text-rose-300 ring-rose-500/30',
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
  const status = STATUS_BADGE[connectionStatus];
  const battingTeam = match ? (match.currentInnings === 1 ? match.teamA : match.teamB) : '';
  const bowlingTeam = match ? (match.currentInnings === 1 ? match.teamB : match.teamA) : '';

  const needsRuns =
    match && match.scoreboard.target !== null
      ? Math.max(0, match.scoreboard.target - match.scoreboard.runs)
      : null;

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#070b14]/90 backdrop-blur-md">
      <div className="mx-auto max-w-6xl px-4 py-3">
        {/* Top bar: brand + status + auth */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500 text-xs font-black text-slate-950">
              KB
            </span>
            <span className="truncate text-sm font-bold tracking-tight text-white sm:text-base">
              Krikbuzz Live
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${status.pillClass}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} aria-hidden="true" />
              {status.label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onEnableAlerts}
              disabled={alertsBusy || alertsEnabled}
              aria-pressed={alertsEnabled}
              aria-label={alertsEnabled ? 'Wicket Alerts On' : 'Enable Wicket Alerts'}
              title={alertsEnabled ? 'Wicket alerts enabled' : 'Enable Wicket Alerts'}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                alertsEnabled
                  ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30'
                  : 'border border-slate-700 text-slate-300 hover:border-emerald-500/40 hover:text-white disabled:opacity-60'
              }`}
            >
              <BellIcon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {alertsEnabled ? 'Alerts On' : alertsBusy ? 'Enabling…' : 'Enable Wicket Alerts'}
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
                  className="rounded-lg bg-indigo-500/20 px-2.5 py-1 text-xs font-semibold text-indigo-300 ring-1 ring-inset ring-indigo-500/40 transition hover:bg-indigo-500/30 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  {simulating ? 'Bowling…' : 'Simulate'}
                </button>
                {simMenuOpen && (
                  <div className="absolute right-0 mt-1.5 w-36 rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-xl">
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
                        className="block w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-slate-200 transition hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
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
                <span className="hidden text-xs font-medium text-slate-300 sm:inline">
                  {user.name}
                  {user.role === 'admin' && (
                    <span className="ml-1 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-300">
                      Admin
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-950 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                Sign In
              </button>
            )}
          </div>
        </div>

        {/* Scoreboard strip */}
        {loading && !match ? (
          <div className="mt-3 flex animate-pulse items-center justify-between">
            <div className="space-y-1.5">
              <div className="h-3.5 w-32 rounded bg-slate-800" />
              <div className="h-7 w-28 rounded bg-slate-800" />
            </div>
            <div className="flex gap-1.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-7 w-7 rounded-full bg-slate-800" />
              ))}
            </div>
          </div>
        ) : match ? (
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                <span className="font-semibold text-slate-200">{battingTeam}</span>
                <span aria-hidden="true">vs</span>
                <span>{bowlingTeam}</span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                  Inn {match.currentInnings} · C{match.currentCycle}
                </span>
                {match.status === 'completed' && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                    Final
                  </span>
                )}
              </div>

              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="tabular-nums text-3xl font-extrabold tracking-tight text-white">
                  {match.scoreboard.runs}/{match.scoreboard.wickets}
                </span>
                <span className="tabular-nums text-sm font-medium text-slate-300">
                  ({match.scoreboard.overs}/{match.oversLimit}.0 ov)
                </span>
                <span className="tabular-nums text-xs font-medium text-slate-400">
                  RR <span className="text-slate-200">{match.scoreboard.runRate.toFixed(2)}</span>
                </span>
                {match.scoreboard.target !== null && (
                  <span className="tabular-nums text-xs font-medium text-emerald-300">
                    Target {match.scoreboard.target}
                    {needsRuns !== null && needsRuns > 0 ? ` · Need ${needsRuns}` : ''}
                  </span>
                )}
              </div>
            </div>

            {/* Current over ball chips */}
            {recentOverBalls.length > 0 && (
              <div
                className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
                aria-label="Recent deliveries in current over"
              >
                <span className="mr-0.5 shrink-0 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  This over
                </span>
                {recentOverBalls.map((ball) => {
                  const badge = getDeliveryBadge(ball);
                  return (
                    <span
                      key={ball.seq}
                      title={`Over ${ball.over - 1}.${ball.ballInOver}: ${ball.bowler} to ${ball.batter}`}
                      className={`tabular-nums inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-2.5 text-xs text-slate-400">No live match data available yet.</div>
        )}
      </div>
    </header>
  );
}
