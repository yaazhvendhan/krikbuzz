import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  wsQuerySchema,
  wsServerFrameSchema,
  type BallPayload,
  type WsServerFrame,
} from '@krikbuzz/shared';
import { WebSocket, WebSocketServer } from 'ws';
import {
  extractMatchIdFromChannel,
  MATCH_CHANNEL_PATTERN,
  matchChannel,
  type WsPubSub,
} from './pubsub.js';

export const DEFAULT_WS_PATH = '/ws';
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export interface WsHubLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

export interface WsHubOptions {
  server: HttpServer;
  pubSub: WsPubSub;
  loadBallsSince: (matchId: string, since: number) => Promise<BallPayload[] | null>;
  onMatchActive?: (matchId: string) => void | Promise<void>;
  path?: string;
  heartbeatIntervalMs?: number;
  logger?: WsHubLogger;
}

interface ClientState {
  ws: WebSocket;
  matchId: string;
  replaying: boolean;
  buffer: WsServerFrame[];
  lastSentSeq: number;
  isAlive: boolean;
  closed: boolean;
}

export class WsHub {
  private readonly server: HttpServer;
  private readonly pubSub: WsPubSub;
  private readonly loadBallsSince: (
    matchId: string,
    since: number,
  ) => Promise<BallPayload[] | null>;
  private readonly onMatchActive?: (matchId: string) => void | Promise<void>;
  private readonly path: string;
  private readonly heartbeatIntervalMs: number;
  private readonly logger?: WsHubLogger;

  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<ClientState>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private started = false;
  private closed = false;

  private readonly handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const rawUrl = req.url ?? '';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
    } catch {
      this.rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (parsedUrl.pathname !== this.path) {
      return;
    }

    const rawSince = parsedUrl.searchParams.get('since');
    const parsedQuery = wsQuerySchema.safeParse({
      matchId: parsedUrl.searchParams.get('matchId'),
      since: rawSince === null ? undefined : rawSince,
    });
    if (!parsedQuery.success) {
      this.rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    const { matchId, since } = parsedQuery.data;
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.onConnection(ws, matchId, since);
    });
  };

  constructor(options: WsHubOptions) {
    this.server = options.server;
    this.pubSub = options.pubSub;
    this.loadBallsSince = options.loadBallsSince;
    this.onMatchActive = options.onMatchActive;
    this.path = options.path ?? DEFAULT_WS_PATH;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.logger = options.logger;

    this.wss = new WebSocketServer({ noServer: true });
  }

  async start(): Promise<void> {
    if (this.started || this.closed) {
      return;
    }
    this.started = true;

    await this.pubSub.psubscribe(MATCH_CHANNEL_PATTERN, (channel, rawMessage) => {
      this.handlePubSubMessage(channel, rawMessage);
    });

    this.server.on('upgrade', this.handleUpgrade);

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        this.runHeartbeat();
      }, this.heartbeatIntervalMs);
      this.heartbeatTimer.unref();
    }
  }

  async publish(matchId: string, frame: WsServerFrame): Promise<void> {
    const validated = wsServerFrameSchema.parse(frame);
    await this.pubSub.publish(matchChannel(matchId), JSON.stringify(validated));
  }

  getConnectedClientCount(matchId?: string): number {
    if (matchId !== undefined) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  runHeartbeat(): void {
    for (const [matchId, room] of this.rooms.entries()) {
      for (const client of Array.from(room)) {
        if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          continue;
        }
        if (!client.isAlive) {
          this.removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          this.removeClient(client);
          client.ws.terminate();
        }
      }

      if (room.size > 0) {
        this.markActive(matchId);
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.server.off('upgrade', this.handleUpgrade);

    for (const room of this.rooms.values()) {
      for (const client of Array.from(room)) {
        client.closed = true;
        try {
          client.ws.close(1001, 'Server shutting down');
        } catch {
          client.ws.terminate();
        }
      }
      room.clear();
    }
    this.rooms.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private onConnection(ws: WebSocket, matchId: string, since: number): void {
    // Step 1: Register synchronously into room with replaying=true and empty buffer
    // BEFORE any await so no live Redis broadcast can slip between subscribe and DB query.
    const client: ClientState = {
      ws,
      matchId,
      replaying: true,
      buffer: [],
      lastSentSeq: since,
      isAlive: true,
      closed: false,
    };

    this.addClient(client);
    this.markActive(matchId);

    ws.on('pong', () => {
      client.isAlive = true;
      this.markActive(matchId);
    });
    ws.on('close', () => {
      this.removeClient(client);
    });
    ws.on('error', (err) => {
      this.logger?.warn({ err, matchId }, 'WebSocket client error');
      this.removeClient(client);
    });

    void this.replayAndGoLive(client, since);
  }

  private async replayAndGoLive(client: ClientState, since: number): Promise<void> {
    try {
      // Step 2: Query PostgreSQL for missed balls (seq > since ASC) and stream in order.
      const missedBalls = await this.loadBallsSince(client.matchId, since);
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      if (missedBalls === null) {
        this.removeClient(client);
        client.ws.close(1008, 'Match not found');
        return;
      }

      for (const ball of missedBalls) {
        if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          return;
        }
        this.deliverFrame(client, ball);
      }

      // Step 3: Drain buffered live frames, skipping any ball where seq <= lastSentSeq.
      while (client.buffer.length > 0) {
        if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          return;
        }
        const buffered = client.buffer.shift();
        if (buffered) {
          this.deliverFrame(client, buffered);
        }
      }

      // Step 4: Switch to direct live streaming mode.
      client.replaying = false;
    } catch (err) {
      this.logger?.error({ err, matchId: client.matchId, since }, 'WS replay failed');
      this.removeClient(client);
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(1011, 'Replay failed');
      }
    }
  }

  private handlePubSubMessage(channel: string, rawMessage: string): void {
    const matchId = extractMatchIdFromChannel(channel);
    if (!matchId) {
      return;
    }

    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) {
      return;
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(rawMessage);
    } catch (err) {
      this.logger?.warn({ err, channel }, 'Ignoring malformed pub/sub message');
      return;
    }

    const parsed = wsServerFrameSchema.safeParse(decoded);
    if (!parsed.success) {
      this.logger?.warn({ channel, issues: parsed.error.issues }, 'Ignoring invalid WS frame');
      return;
    }

    const frame = parsed.data;
    for (const client of Array.from(room)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }

      if (client.replaying) {
        client.buffer.push(frame);
      } else {
        this.deliverFrame(client, frame);
      }
    }
  }

  private deliverFrame(client: ClientState, frame: WsServerFrame): void {
    if (frame.type === 'ball') {
      if (frame.seq <= client.lastSentSeq) {
        return;
      }
      if (this.sendJson(client, frame)) {
        client.lastSentSeq = frame.seq;
      }
      return;
    }

    this.sendJson(client, frame);
  }

  private sendJson(client: ClientState, frame: WsServerFrame): boolean {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      client.ws.send(JSON.stringify(frame));
      return true;
    } catch (err) {
      this.logger?.warn({ err, matchId: client.matchId }, 'Failed to send WS frame');
      this.removeClient(client);
      return false;
    }
  }

  private addClient(client: ClientState): void {
    let room = this.rooms.get(client.matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(client.matchId, room);
    }
    room.add(client);
  }

  private removeClient(client: ClientState): void {
    client.closed = true;
    client.buffer.length = 0;
    const room = this.rooms.get(client.matchId);
    if (!room) {
      return;
    }
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(client.matchId);
    }
  }

  private markActive(matchId: string): void {
    if (!this.onMatchActive) {
      return;
    }
    try {
      const result = this.onMatchActive(matchId);
      if (result instanceof Promise) {
        void result.catch((err: unknown) => {
          this.logger?.warn({ err, matchId }, 'Failed to mark WS match active');
        });
      }
    } catch (err) {
      this.logger?.warn({ err, matchId }, 'Failed to mark WS match active');
    }
  }

  private rejectUpgrade(socket: Duplex, statusCode: number, statusText: string): void {
    socket.on('error', () => {
      // Ignore socket write errors when rejecting malformed upgrades
    });
    socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }
}
