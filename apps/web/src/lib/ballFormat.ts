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
      className: 'bg-[#DC2626] text-white',
      tone: 'wicket',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: ball.runsExtras > 1 ? `${ball.runsExtras}WD` : 'WD',
      className: 'bg-[#FEF3C7] text-[#92400E] border border-[#F59E0B]',
      tone: 'extra',
    };
  }
  if (ball.extraType === 'noball') {
    const total = ball.runsBatter + ball.runsExtras;
    return {
      label: total > 1 ? `${total}NB` : 'NB',
      className: 'bg-[#FEF3C7] text-[#92400E] border border-[#F59E0B]',
      tone: 'extra',
    };
  }
  if (ball.extraType === 'bye') {
    return {
      label: `${ball.runsExtras}B`,
      className: 'bg-[#F1F5F9] text-[#334155] border border-[#CBD5E1]',
      tone: 'extra',
    };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.runsExtras}LB`,
      className: 'bg-[#F1F5F9] text-[#334155] border border-[#CBD5E1]',
      tone: 'extra',
    };
  }
  if (ball.runsBatter === 6) {
    return {
      label: '6',
      className: 'bg-[#047857] text-white',
      tone: 'six',
    };
  }
  if (ball.runsBatter === 4) {
    return {
      label: '4',
      className: 'bg-[#1D4ED8] text-white',
      tone: 'four',
    };
  }
  if (ball.runsBatter === 0) {
    return {
      label: '•',
      className: 'bg-[#F1F5F9] text-[#334155] border border-[#CBD5E1]',
      tone: 'dot',
    };
  }
  return {
    label: String(ball.runsBatter),
    className: 'bg-[#F1F5F9] text-[#334155] border border-[#CBD5E1]',
    tone: 'run',
  };
}

export function formatWicketType(wicketType: string | null | undefined): string {
  if (!wicketType) {
    return 'out';
  }
  return wicketType.replace(/_/g, ' ').trim();
}

export function formatBallAnnouncement(ball: BallPayload): string {
  const prefix = `Over ${ball.over - 1}.${ball.ballInOver}, ${ball.bowler} to ${ball.batter}:`;
  if (ball.isWicket) {
    return `${prefix} Wicket (${formatWicketType(ball.wicketType)})! Score ${ball.scoreboard.runs} for ${ball.scoreboard.wickets}.`;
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

export function formatOversRemainingBalls(oversStr: string, oversLimit: number): number {
  const [ovPart, ballPart] = oversStr.split('.');
  const completedOvers = Number(ovPart ?? '0');
  const currentBalls = Number(ballPart ?? '0');
  if (!Number.isFinite(completedOvers) || !Number.isFinite(currentBalls)) {
    return 0;
  }
  const bowled = completedOvers * 6 + currentBalls;
  return Math.max(0, oversLimit * 6 - bowled);
}
