import { wsServerFrameSchema, type BallPayload, type WsServerFrame } from '@krikbuzz/shared';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface BackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export function calculateBackoffDelayMs(attempt: number, options: BackoffOptions = {}): number {
  const base = options.baseDelayMs ?? 1000;
  const max = options.maxDelayMs ?? 15_000;
  const exponent = Math.max(0, attempt);
  return Math.min(max, base * 2 ** exponent);
}

export function buildWsUrl(origin: string, matchId: string, since: number): string {
  const url = new URL('/ws', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('matchId', matchId);
  url.searchParams.set('since', String(Math.max(0, Math.trunc(since))));
  return url.toString();
}

export function upsertBallSorted(
  balls: ReadonlyArray<BallPayload>,
  incoming: BallPayload,
): BallPayload[] {
  const existingIdx = balls.findIndex((b) => b.seq === incoming.seq);
  if (existingIdx !== -1) {
    const existing = balls[existingIdx];
    if (!existing) {
      return [...balls];
    }
    const merged: BallPayload = {
      ...incoming,
      commentary: incoming.commentary ?? existing.commentary,
    };
    const next = [...balls];
    next[existingIdx] = merged;
    return next;
  }
  return [...balls, incoming].sort((a, b) => a.seq - b.seq);
}

export function patchBallCommentary(
  balls: ReadonlyArray<BallPayload>,
  seq: number,
  commentary: string,
): BallPayload[] {
  let changed = false;
  const next = balls.map((ball) => {
    if (ball.seq !== seq) {
      return ball;
    }
    changed = true;
    return { ...ball, commentary };
  });
  return changed ? next : [...balls];
}

export interface ResilientWsClientOptions {
  matchId: string;
  initialSince: number;
  onFrame: (frame: WsServerFrame) => void;
  onStatusChange: (status: ConnectionStatus) => void;
  origin?: string;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export class ResilientWsClient {
  private readonly matchId: string;
  private readonly onFrame: (frame: WsServerFrame) => void;
  private readonly onStatusChange: (status: ConnectionStatus) => void;
  private readonly origin: string;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;

  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private lastSeq: number;
  private attempt = 0;
  private disposed = false;

  constructor(options: ResilientWsClientOptions) {
    this.matchId = options.matchId;
    this.lastSeq = Math.max(0, options.initialSince);
    this.onFrame = options.onFrame;
    this.onStatusChange = options.onStatusChange;
    this.origin = options.origin ?? window.location.origin;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 15_000;
  }

  connect(): void {
    if (this.disposed) {
      return;
    }
    this.clearReconnectTimer();

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.onStatusChange('offline');
      return;
    }

    this.onStatusChange(this.attempt === 0 ? 'connecting' : 'reconnecting');

    const url = buildWsUrl(this.origin, this.matchId, this.lastSeq);
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.addEventListener('open', () => {
      if (this.disposed || this.ws !== socket) {
        socket.close();
        return;
      }
      this.attempt = 0;
      this.onStatusChange('live');
    });

    socket.addEventListener('message', (event) => {
      if (this.disposed || this.ws !== socket) {
        return;
      }
      try {
        const raw: unknown = JSON.parse(String(event.data));
        const parsed = wsServerFrameSchema.safeParse(raw);
        if (!parsed.success) {
          return;
        }
        const frame = parsed.data;
        if (frame.type === 'ball' && frame.seq > this.lastSeq) {
          this.lastSeq = frame.seq;
        }
        this.onFrame(frame);
      } catch {
        // Ignore malformed frame
      }
    });

    socket.addEventListener('close', () => {
      if (this.disposed || this.ws !== socket) {
        return;
      }
      this.ws = null;
      this.scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      // Close event handles reconnect scheduling cleanly
    });
  }

  updateLastSeq(seq: number): void {
    if (seq > this.lastSeq) {
      this.lastSeq = seq;
    }
  }

  handleOnline(): void {
    if (this.disposed) {
      return;
    }
    this.attempt = 0;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
      this.connect();
    }
  }

  handleOffline(): void {
    if (this.disposed) {
      return;
    }
    this.clearReconnectTimer();
    this.onStatusChange('offline');
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  disconnect(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    if (this.ws) {
      this.ws.close(1000, 'Client closed');
      this.ws = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.onStatusChange('offline');
      return;
    }
    const delay = calculateBackoffDelayMs(this.attempt, {
      baseDelayMs: this.baseDelayMs,
      maxDelayMs: this.maxDelayMs,
    });
    this.attempt += 1;
    this.onStatusChange('reconnecting');
    this.reconnectTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
