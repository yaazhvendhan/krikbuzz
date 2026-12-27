import type { BallPayload, WsServerFrame } from '@krikbuzz/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { WsHub } from '../src/ws/hub.js';
import type { PubSubMessageHandler, WsPubSub } from '../src/ws/pubsub.js';

function makeBall(seq: number, matchId = 'demo'): BallPayload {
  return {
    type: 'ball',
    seq,
    matchId,
    cycleId: 1,
    innings: 1,
    over: Math.floor((seq - 1) / 6) + 1,
    ballInOver: ((seq - 1) % 6) + 1,
    isLegal: true,
    runsBatter: 1,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    commentary: null,
    scoreboard: {
      runs: seq,
      wickets: 0,
      overs: `${Math.floor(seq / 6)}.${seq % 6}`,
      runRate: 6,
      target: null,
    },
    createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  };
}

class InMemoryPubSubBroker {
  private readonly subscriptions = new Map<string, Set<PubSubMessageHandler>>();

  createClient(): WsPubSub {
    const ownHandlers = new Map<string, Set<PubSubMessageHandler>>();

    return {
      publish: async (channel: string, message: string): Promise<void> => {
        for (const [pattern, handlers] of this.subscriptions.entries()) {
          const matches = pattern.endsWith('*')
            ? channel.startsWith(pattern.slice(0, -1))
            : channel === pattern;
          if (!matches) {
            continue;
          }
          for (const handler of handlers) {
            handler(channel, message);
          }
        }
      },
      psubscribe: async (pattern: string, handler: PubSubMessageHandler): Promise<void> => {
        let globalSet = this.subscriptions.get(pattern);
        if (!globalSet) {
          globalSet = new Set();
          this.subscriptions.set(pattern, globalSet);
        }
        globalSet.add(handler);

        let localSet = ownHandlers.get(pattern);
        if (!localSet) {
          localSet = new Set();
          ownHandlers.set(pattern, localSet);
        }
        localSet.add(handler);
      },
      close: async (): Promise<void> => {
        for (const [pattern, localSet] of ownHandlers.entries()) {
          const globalSet = this.subscriptions.get(pattern);
          if (!globalSet) {
            continue;
          }
          for (const handler of localSet) {
            globalSet.delete(handler);
          }
        }
        ownHandlers.clear();
      },
    };
  }
}

interface StartedServer {
  app: FastifyInstance;
  hub: WsHub;
  url: string;
}

async function startServer(
  broker: InMemoryPubSubBroker,
  loadBallsSince: (matchId: string, since: number) => Promise<BallPayload[] | null>,
  heartbeatIntervalMs = 0,
  onMatchActive?: (matchId: string) => void | Promise<void>,
): Promise<StartedServer> {
  const app = Fastify({ logger: false });
  const pubSub = broker.createClient();
  const hub = new WsHub({
    server: app.server,
    pubSub,
    loadBallsSince,
    onMatchActive,
    heartbeatIntervalMs,
  });
  await hub.start();
  await app.listen({ port: 0, host: '127.0.0.1' });

  const address = app.server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to resolve server address');
  }

  return { app, hub, url: `ws://127.0.0.1:${address.port}` };
}

function collectFrames(ws: WebSocket, targetCount: number): Promise<WsServerFrame[]> {
  return new Promise((resolve, reject) => {
    const frames: WsServerFrame[] = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${targetCount} frames; received ${frames.length}`));
    }, 3000);

    ws.on('message', (data) => {
      frames.push(JSON.parse(data.toString()) as WsServerFrame);
      if (frames.length >= targetCount) {
        clearTimeout(timer);
        resolve(frames);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

describe('WsHub replay-before-live, Redis fan-out, and heartbeat', () => {
  const servers: StartedServer[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      ws.on('error', () => {
        // Ignore expected teardown errors
      });
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      }
    }
    for (const s of servers.splice(0)) {
      await s.hub.close();
      await s.app.close();
    }
  });

  it('guarantees zero dropped balls, zero duplicates, and strict ascending seq during replay', async () => {
    const broker = new InMemoryPubSubBroker();
    const dbBalls = [makeBall(1), makeBall(2), makeBall(3), makeBall(4), makeBall(5)];

    let releaseDbQuery!: () => void;
    let dbQueryStarted!: () => void;
    const queryStartedPromise = new Promise<void>((resolve) => {
      dbQueryStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseDbQuery = resolve;
    });

    const srv = await startServer(broker, async (_matchId, since) => {
      dbQueryStarted();
      await gate;
      return dbBalls.filter((b) => b.seq > since);
    });
    servers.push(srv);

    const ws = new WebSocket(`${srv.url}/ws?matchId=demo&since=2`);
    sockets.push(ws);

    const framesPromise = collectFrames(ws, 6);
    await waitForOpen(ws);
    await queryStartedPromise;

    // Live balls arrive WHILE the DB query is still in flight:
    // seq 4 and 5 overlap with DB replay; seq 6 and 7 are brand new.
    await srv.hub.publish('demo', makeBall(4));
    await srv.hub.publish('demo', makeBall(5));
    await srv.hub.publish('demo', makeBall(6));
    await srv.hub.publish('demo', makeBall(7));

    // Release DB query -> server streams [3, 4, 5], drains buffer [6, 7] skipping [4, 5].
    releaseDbQuery();

    // Send a live duplicate of seq 7 and then seq 8.
    await new Promise((r) => setTimeout(r, 20));
    await srv.hub.publish('demo', makeBall(7));
    await srv.hub.publish('demo', makeBall(8));

    const frames = await framesPromise;
    const seqs = frames.map((f) => (f.type === 'ball' ? f.seq : -1));
    expect(seqs).toEqual([3, 4, 5, 6, 7, 8]);
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
    }
  });

  it('fans out published balls and match_reset frames across two server instances (G1)', async () => {
    const broker = new InMemoryPubSubBroker();
    const srvA = await startServer(broker, async () => []);
    const srvB = await startServer(broker, async () => []);
    servers.push(srvA, srvB);

    const clientA = new WebSocket(`${srvA.url}/ws?matchId=demo&since=0`);
    const clientB = new WebSocket(`${srvB.url}/ws?matchId=demo&since=0`);
    sockets.push(clientA, clientB);

    const framesAPromise = collectFrames(clientA, 2);
    const framesBPromise = collectFrames(clientB, 2);
    await Promise.all([waitForOpen(clientA), waitForOpen(clientB)]);
    // Allow replay-before-live promise to resolve for empty DB
    await new Promise((r) => setTimeout(r, 20));

    // Instance A publishes a ball -> both A and B receive it via shared pub/sub
    await srvA.hub.publish('demo', makeBall(10));
    // Instance B publishes match_reset -> both A and B receive it
    await srvB.hub.publish('demo', { type: 'match_reset', matchId: 'demo', cycleId: 2 });

    const [framesA, framesB] = await Promise.all([framesAPromise, framesBPromise]);
    expect(framesA).toEqual(framesB);
    expect(framesA[0]?.type).toBe('ball');
    if (framesA[0]?.type === 'ball') {
      expect(framesA[0].seq).toBe(10);
    }
    expect(framesA[1]).toEqual({ type: 'match_reset', matchId: 'demo', cycleId: 2 });
  });

  it('rejects invalid query params with 400 and closes unknown matchId with 1008', async () => {
    const broker = new InMemoryPubSubBroker();
    const srv = await startServer(broker, async (matchId) => (matchId === 'demo' ? [] : null));
    servers.push(srv);

    const badWs = new WebSocket(`${srv.url}/ws?since=-1`);
    badWs.on('error', () => {
      // Expected when upgrade is rejected with 400
    });
    const statusCode = await new Promise<number>((resolve) => {
      badWs.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
    });
    expect(statusCode).toBe(400);

    const unknownWs = new WebSocket(`${srv.url}/ws?matchId=missing&since=0`);
    sockets.push(unknownWs);
    const closeInfo = await waitForClose(unknownWs);
    expect(closeInfo.code).toBe(1008);
  });

  it('terminates unresponsive dead sockets via heartbeat ping/pong while keeping healthy clients alive', async () => {
    const broker = new InMemoryPubSubBroker();
    const srv = await startServer(broker, async () => [], 40);
    servers.push(srv);

    const healthy = new WebSocket(`${srv.url}/ws?matchId=demo&since=0`);
    const dead = new WebSocket(`${srv.url}/ws?matchId=demo&since=0`, { autoPong: false });
    sockets.push(healthy, dead);

    await Promise.all([waitForOpen(healthy), waitForOpen(dead)]);
    expect(srv.hub.getConnectedClientCount('demo')).toBe(2);

    const deadClose = await waitForClose(dead);
    expect(deadClose.code).toBe(1006);
    expect(srv.hub.getConnectedClientCount('demo')).toBe(1);
    expect(healthy.readyState).toBe(WebSocket.OPEN);
  });

  it('marks match active on WS connect and on heartbeat/pong ticks', async () => {
    const activeCalls: string[] = [];
    const broker = new InMemoryPubSubBroker();
    const srv = await startServer(
      broker,
      async () => [],
      0,
      (matchId) => {
        activeCalls.push(matchId);
      },
    );
    servers.push(srv);

    const ws = new WebSocket(`${srv.url}/ws?matchId=demo&since=0`);
    sockets.push(ws);
    await waitForOpen(ws);

    expect(activeCalls).toContain('demo');
    const callsAfterConnect = activeCalls.length;

    srv.hub.runHeartbeat();
    await new Promise((r) => setTimeout(r, 30));

    expect(activeCalls.length).toBeGreaterThan(callsAfterConnect);
    expect(activeCalls.every((id) => id === 'demo')).toBe(true);
  });
});
