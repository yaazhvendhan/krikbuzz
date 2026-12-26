import { authResponseSchema, type AuthResponse, type BallPayload } from '@krikbuzz/shared';

const AUTH_STORAGE_KEY = 'krikbuzz_auth_v1';

export function loadStoredAuth(): AuthResponse | null {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = authResponseSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveStoredAuth(auth: AuthResponse | null): void {
  try {
    if (!auth) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface DeliveryBadge {
  label: string;
  className: string;
  tone: 'wicket' | 'six' | 'four' | 'extra' | 'dot' | 'run';
}

export function getDeliveryBadge(ball: BallPayload): DeliveryBadge {
  if (ball.isWicket) {
    return {
      label: 'W',
      className: 'bg-rose-500 text-white shadow-sm shadow-rose-500/30',
      tone: 'wicket',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: ball.runsExtras > 1 ? `${ball.runsExtras}WD` : 'WD',
      className: 'bg-amber-500/20 text-amber-300 ring-1 ring-inset ring-amber-500/40',
      tone: 'extra',
    };
  }
  if (ball.extraType === 'noball') {
    const total = ball.runsBatter + ball.runsExtras;
    return {
      label: total > 1 ? `${total}NB` : 'NB',
      className: 'bg-amber-500/20 text-amber-300 ring-1 ring-inset ring-amber-500/40',
      tone: 'extra',
    };
  }
  if (ball.extraType === 'bye') {
    return {
      label: `${ball.runsExtras}B`,
      className: 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/30',
      tone: 'extra',
    };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.runsExtras}LB`,
      className: 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/30',
      tone: 'extra',
    };
  }
  if (ball.runsBatter === 6) {
    return {
      label: '6',
      className: 'bg-indigo-500 text-white shadow-sm shadow-indigo-500/30',
      tone: 'six',
    };
  }
  if (ball.runsBatter === 4) {
    return {
      label: '4',
      className: 'bg-emerald-500 text-slate-950 shadow-sm shadow-emerald-500/30',
      tone: 'four',
    };
  }
  if (ball.runsBatter === 0) {
    return {
      label: '•',
      className: 'bg-slate-800 text-slate-400 ring-1 ring-inset ring-slate-700',
      tone: 'dot',
    };
  }
  return {
    label: String(ball.runsBatter),
    className: 'bg-slate-700/80 text-slate-100 ring-1 ring-inset ring-slate-600/80',
    tone: 'run',
  };
}

export function formatBallAnnouncement(ball: BallPayload): string {
  const prefix = `Over ${ball.over - 1}.${ball.ballInOver}, ${ball.bowler} to ${ball.batter}:`;
  if (ball.isWicket) {
    return `${prefix} Wicket! Score ${ball.scoreboard.runs} for ${ball.scoreboard.wickets}.`;
  }
  if (ball.extraType !== 'none') {
    const total = ball.runsBatter + ball.runsExtras;
    return `${prefix} ${total} run${total === 1 ? '' : 's'} (${ball.extraType}). Score ${ball.scoreboard.runs} for ${ball.scoreboard.wickets}.`;
  }
  if (ball.runsBatter === 6) {
    return `${prefix} Six! Score ${ball.scoreboard.runs} for ${ball.scoreboard.wickets}.`;
  }
  if (ball.runsBatter === 4) {
    return `${prefix} Four! Score ${ball.scoreboard.runs} for ${ball.scoreboard.wickets}.`;
  }
  return `${prefix} ${ball.runsBatter} run${ball.runsBatter === 1 ? '' : 's'}. Score ${ball.scoreboard.runs} for ${ball.scoreboard.wickets}.`;
}

export function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
