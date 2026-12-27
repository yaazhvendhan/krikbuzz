import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { WebSocket } from 'ws';

interface BallFrame {
  type: 'ball';
  seq: number;
  matchId: string;
  cycleId: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  runsBatter: number;
  runsExtras: number;
  extraType: string;
  batter: string;
  bowler: string;
  commentary: string | null;
}

interface CommentaryFrame {
  type: 'commentary';
  seq: number;
  matchId: string;
  commentary: string;
}

interface ChatFrame {
  type: 'chat';
  id: string;
  text: string;
}

type WsFrame = BallFrame | CommentaryFrame | ChatFrame | { type: string; [key: string]: unknown };

interface MatchSummary {
  id: string;
  status: string;
  currentCycle: number;
  currentInnings: 1 | 2;
  oversLimit: number;
  latestSeq: number;
}

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

const TARGET_URL = (process.env['TARGET_URL'] ?? '').replace(/\/+$/, '');
const SEED_ADMIN_EMAIL = process.env['SEED_ADMIN_EMAIL'] ?? 'admin@krikbuzz.live';
const SEED_ADMIN_PASSWORD = process.env['SEED_ADMIN_PASSWORD'] ?? '';
const CONCURRENT_CLIENTS = Number(process.env['CONCURRENT_CLIENTS'] ?? '50');
const TARGET_CONSECUTIVE_BALLS = Number(process.env['TARGET_CONSECUTIVE_BALLS'] ?? '10');
const RECONNECT_WAIT_MS = Number(process.env['RECONNECT_WAIT_MS'] ?? '12000');

if (!TARGET_URL) {
  console.error('ERROR: TARGET_URL is required (e.g. TARGET_URL=https://your-host.example)');
  process.exit(1);
}
if (!SEED_ADMIN_PASSWORD) {
  console.error('ERROR: SEED_ADMIN_PASSWORD env var is required for T02 admin simulate check.');
  process.exit(1);
}

const WS_BASE_URL = TARGET_URL.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function randomPassword(): string {
  return `Test-${randomBytes(8).toString('hex')}!`;
}

async function apiFetch(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(`${TARGET_URL}${path}`, { ...init, headers });
}

async function signupFan(prefix: string): Promise<{ token: string; email: string }> {
  const email = `${prefix}-${Date.now()}-${randomBytes(3).toString('hex')}@example.com`;
  const res = await apiFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password: randomPassword(), name: `Contract ${prefix}` }),
  });
  if (res.status !== 201) {
    throw new Error(`Signup failed with HTTP ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as { token: string; user: { role: string } };
  if (body.user.role !== 'fan') {
    throw new Error(`Expected role=fan on signup, got ${body.user.role}`);
  }
  return { token: body.token, email };
}

async function loginAdmin(): Promise<string> {
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: SEED_ADMIN_EMAIL, password: SEED_ADMIN_PASSWORD }),
  });
  if (res.status !== 200) {
    throw new Error(`Admin login failed with HTTP ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as { token: string; user: { role: string } };
  if (body.user.role !== 'admin') {
    throw new Error(`Expected seeded admin role=admin, got ${body.user.role}`);
  }
  return body.token;
}

async function getDemoMatch(): Promise<MatchSummary> {
  const res = await apiFetch('/api/matches');
  if (res.status !== 200) {
    throw new Error(`GET /api/matches returned ${res.status}`);
  }
  const body = (await res.json()) as { matches: MatchSummary[] };
  const demo = body.matches.find((m) => m.id === 'demo');
  if (!demo) {
    throw new Error('Demo match (id: "demo") not found in GET /api/matches');
  }
  return demo;
}

async function simulateOneBall(adminToken: string): Promise<BallFrame> {
  const res = await apiFetch(
    '/api/matches/demo/simulate',
    { method: 'POST', body: JSON.stringify({}) },
    adminToken,
  );
  if (res.status !== 201) {
    throw new Error(`POST /simulate failed with HTTP ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as { ball: BallFrame };
  return body.ball;
}

function openWs(since: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE_URL}/ws?matchId=demo&since=${since}`);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS open timed out (since=${since})`));
    }, 10_000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main(): Promise<void> {
  const results: TestResult[] = [];
  let fanoutSpreadsMs: number[] = [];

  async function runTest(id: string, name: string, fn: () => Promise<string>): Promise<void> {
    const started = performance.now();
    try {
      const detail = await fn();
      results.push({ id, name, passed: true, detail, durationMs: performance.now() - started });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        id,
        name,
        passed: false,
        detail: message,
        durationMs: performance.now() - started,
      });
    }
  }

  let adminToken = '';
  let fanToken = '';
  let baselineSeq = 0;
  let lastSimulateLatencyMs = 0;
  let observedCommentaryPatch = false;

  // T01: Health
  await runTest('T01', 'Health Endpoint', async () => {
    const res = await apiFetch('/api/health');
    const body = (await res.json()) as { status?: string };
    if (res.status !== 200 || body.status !== 'ok') {
      throw new Error(`Expected 200 {status:"ok"}, got ${res.status} ${JSON.stringify(body)}`);
    }
    return `HTTP 200, status="${body.status}"`;
  });

  // T02: Auth & RBAC
  await runTest('T02', 'Auth & RBAC (401/403/201)', async () => {
    const fan = await signupFan('rbac');
    fanToken = fan.token;
    adminToken = await loginAdmin();

    const unauth = await apiFetch('/api/matches/demo/simulate', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (unauth.status !== 401) {
      throw new Error(`Expected unauth simulate=401, got ${unauth.status}`);
    }

    const forbidden = await apiFetch(
      '/api/matches/demo/simulate',
      { method: 'POST', body: JSON.stringify({}) },
      fanToken,
    );
    if (forbidden.status !== 403) {
      throw new Error(`Expected fan simulate=403, got ${forbidden.status}`);
    }

    const demoBefore = await getDemoMatch();
    const simStart = performance.now();
    const ball = await simulateOneBall(adminToken);
    lastSimulateLatencyMs = performance.now() - simStart;
    baselineSeq = ball.seq;
    if (ball.seq <= demoBefore.latestSeq && demoBefore.latestSeq > 0) {
      throw new Error(`Expected monotonic seq > ${demoBefore.latestSeq}, got ${ball.seq}`);
    }
    return `unauth=401, fan=403, admin=201 (seq=${ball.seq}, ${lastSimulateLatencyMs.toFixed(1)}ms)`;
  });

  // T03: Ball Feed ?since=
  await runTest('T03', 'Ball Feed ?since= Strict ASC', async () => {
    const since = Math.max(0, baselineSeq - 3);
    const res = await apiFetch(`/api/matches/demo/balls?since=${since}`);
    if (res.status !== 200) {
      throw new Error(`Expected 200, got ${res.status}`);
    }
    const body = (await res.json()) as { balls: BallFrame[] };
    if (body.balls.length === 0) {
      throw new Error(`Expected balls with seq > ${since}, got 0`);
    }
    let prev = since;
    for (const ball of body.balls) {
      if (ball.seq <= prev) {
        throw new Error(`Non-ascending seq detected: ${ball.seq} after ${prev}`);
      }
      prev = ball.seq;
    }
    return `${body.balls.length} balls strictly ASC > ${since} (latest=${prev})`;
  });

  // T04: 50-Client WS Fan-out + T10 Non-blocking commentary observation
  await runTest(
    'T04',
    `${CONCURRENT_CLIENTS}-Client WS Fan-out (${TARGET_CONSECUTIVE_BALLS} balls)`,
    async () => {
      const demo = await getDemoMatch();
      const startSeq = demo.latestSeq;
      const clients = await Promise.all(
        Array.from({ length: CONCURRENT_CLIENTS }, () => openWs(startSeq)),
      );

      const arrivals = new Map<number, number[]>();
      const clientReceived = clients.map(() => new Set<number>());

      try {
        clients.forEach((ws, idx) => {
          ws.on('message', (data) => {
            let frame: WsFrame;
            try {
              frame = JSON.parse(data.toString()) as WsFrame;
            } catch {
              return;
            }
            if (frame.type === 'commentary' && typeof frame['seq'] === 'number') {
              if ((frame['seq'] as number) > startSeq) {
                observedCommentaryPatch = true;
              }
              return;
            }
            if (frame.type === 'ball' && typeof frame['seq'] === 'number') {
              const seq = frame['seq'] as number;
              if (seq <= startSeq) return;
              const receivedSet = clientReceived[idx];
              if (!receivedSet || receivedSet.has(seq)) return;
              receivedSet.add(seq);
              const list = arrivals.get(seq) ?? [];
              list.push(performance.now());
              arrivals.set(seq, list);
            }
          });
        });

        const bowledSeqs: number[] = [];
        for (let i = 0; i < TARGET_CONSECUTIVE_BALLS; i += 1) {
          const ball = await simulateOneBall(adminToken);
          bowledSeqs.push(ball.seq);
          await sleep(300);
        }

        // Wait up to 5s for all 50 clients to receive every bowled ball
        const deadline = performance.now() + 5000;
        while (performance.now() < deadline) {
          const allDone = bowledSeqs.every(
            (seq) => (arrivals.get(seq)?.length ?? 0) === CONCURRENT_CLIENTS,
          );
          if (allDone) break;
          await sleep(50);
        }

        const spreads: number[] = [];
        for (const seq of bowledSeqs) {
          const times = arrivals.get(seq) ?? [];
          if (times.length !== CONCURRENT_CLIENTS) {
            throw new Error(
              `seq=${seq} reached only ${times.length}/${CONCURRENT_CLIENTS} clients`,
            );
          }
          const spread = Math.max(...times) - Math.min(...times);
          if (spread >= 1000) {
            throw new Error(`seq=${seq} fan-out spread ${spread.toFixed(1)}ms exceeded 1000ms SLA`);
          }
          spreads.push(spread);
        }

        fanoutSpreadsMs = spreads;
        const sorted = [...spreads].sort((a, b) => a - b);
        const min = sorted[0] ?? 0;
        const p50 = percentile(sorted, 50);
        const p95 = percentile(sorted, 95);
        const max = sorted.at(-1) ?? 0;
        return `min=${min.toFixed(1)}ms p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${max.toFixed(1)}ms`;
      } finally {
        for (const ws of clients) {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.terminate();
          }
        }
      }
    },
  );

  // T05: Reconnect Replay
  await runTest('T05', `Reconnect Replay (wait ${RECONNECT_WAIT_MS / 1000}s)`, async () => {
    const initial = await openWs((await getDemoMatch()).latestSeq);
    initial.terminate();
    const disconnectedAtSeq = (await getDemoMatch()).latestSeq;

    // Wait 12s while bowling balls mid-disconnect
    const stepMs = Math.max(1000, Math.floor(RECONNECT_WAIT_MS / 3));
    const expectedMissed: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      await sleep(stepMs);
      const b = await simulateOneBall(adminToken);
      expectedMissed.push(b.seq);
    }

    const reconnected = await openWs(disconnectedAtSeq);
    const seen: number[] = [];
    let liveBallSeq: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const done = new Promise<void>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Replay timed out; got ${seen.join(',')}`)),
          6000,
        );
        reconnected.on('message', (data) => {
          const frame = JSON.parse(data.toString()) as WsFrame;
          if (frame.type === 'ball' && typeof frame['seq'] === 'number') {
            const seq = frame['seq'] as number;
            seen.push(seq);
            if (liveBallSeq !== null && seq >= liveBallSeq) {
              clearTimeout(timer);
              resolve();
            }
          }
        });
      });

      // Give replay a moment to flush, then bowl 1 live ball to verify live transition
      await sleep(400);
      const liveBall = await simulateOneBall(adminToken);
      liveBallSeq = liveBall.seq;
      if (seen.includes(liveBallSeq)) {
        // Already arrived before liveBallSeq assignment
        clearTimeout(timer);
      } else {
        await done;
      }

      const uniqueCount = new Set(seen).size;
      if (uniqueCount !== seen.length) {
        throw new Error(`Duplicates detected in replay stream: ${seen.join(',')}`);
      }
      for (let i = 1; i < seen.length; i += 1) {
        if ((seen[i] ?? 0) <= (seen[i - 1] ?? 0)) {
          throw new Error(`Out-of-order seq in replay stream: ${seen.join(',')}`);
        }
      }
      for (const missedSeq of [...expectedMissed, liveBall.seq]) {
        if (!seen.includes(missedSeq)) {
          throw new Error(`Missing seq=${missedSeq} in replay+live stream: ${seen.join(',')}`);
        }
      }
      return `replayed ${seen.length} balls (seq ${seen[0]}..${seen.at(-1)}), 0 gaps, 0 dupes`;
    } finally {
      clearTimeout(timer);
      reconnected.terminate();
    }
  });

  // T06: Prediction Lock & Parallel Race
  await runTest('T06', 'Prediction Lock & 5x Parallel Race', async () => {
    const predFan = await signupFan('pred');

    // Find an unlocked upcoming over (advance innings/cycle if current innings is near end)
    let match = await getDemoMatch();
    let ballsRes = await apiFetch('/api/matches/demo/balls?since=0');
    let balls = ((await ballsRes.json()) as { balls: BallFrame[] }).balls;

    const findOpenOver = (m: MatchSummary, list: BallFrame[]): number | null => {
      const started = new Set(
        list
          .filter((b) => b.cycleId === m.currentCycle && b.innings === m.currentInnings)
          .map((b) => b.over),
      );
      for (let o = 1; o <= m.oversLimit; o += 1) {
        if (!started.has(o)) return o;
      }
      return null;
    };

    let openOver = findOpenOver(match, balls);
    let safety = 0;
    while (openOver === null && safety < 35) {
      await simulateOneBall(adminToken);
      match = await getDemoMatch();
      ballsRes = await apiFetch('/api/matches/demo/balls?since=0');
      balls = ((await ballsRes.json()) as { balls: BallFrame[] }).balls;
      openOver = findOpenOver(match, balls);
      safety += 1;
    }

    if (openOver === null) {
      throw new Error('Could not find an open over for parallel prediction test');
    }

    // Current/started over lock check
    const startedBall = balls.find(
      (b) => b.cycleId === match.currentCycle && b.innings === match.currentInnings,
    );
    if (startedBall) {
      const lockedRes = await apiFetch(
        '/api/matches/demo/predictions',
        {
          method: 'POST',
          body: JSON.stringify({
            innings: match.currentInnings,
            over: startedBall.over,
            bucket: '6-10',
          }),
        },
        predFan.token,
      );
      if (lockedRes.status !== 409) {
        throw new Error(
          `Expected 409 for started over ${startedBall.over}, got ${lockedRes.status}`,
        );
      }
    }

    // 5x parallel race for upcoming open over
    const raceResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        apiFetch(
          '/api/matches/demo/predictions',
          {
            method: 'POST',
            body: JSON.stringify({
              innings: match.currentInnings,
              over: openOver,
              bucket: '6-10',
            }),
          },
          predFan.token,
        ),
      ),
    );
    const codes = raceResponses.map((r) => r.status);
    const created = codes.filter((c) => c === 201).length;
    const conflicts = codes.filter((c) => c === 409).length;
    if (created !== 1 || conflicts !== 4) {
      throw new Error(`Expected 1x201 + 4x409, got [${codes.join(', ')}]`);
    }
    return `started over locked (409); 5x race on inn ${match.currentInnings} over ${openOver} => 1x201, 4x409`;
  });

  // T07: Chat Rate Limit (5 / 10s -> 429)
  await runTest('T07', 'Chat Rate Limit (5/10s -> 429)', async () => {
    const rlFan = await signupFan('ratelimit');
    const codes: number[] = [];
    for (let i = 1; i <= 6; i += 1) {
      const res = await apiFetch(
        '/api/matches/demo/chat',
        { method: 'POST', body: JSON.stringify({ text: `Great shot number ${i}!` }) },
        rlFan.token,
      );
      codes.push(res.status);
    }
    const created = codes.slice(0, 5).filter((c) => c === 201).length;
    if (created !== 5 || codes[5] !== 429) {
      throw new Error(`Expected [201,201,201,201,201,429], got [${codes.join(',')}]`);
    }
    return `codes=[${codes.join(',')}]`;
  });

  // T08: Chat Moderation (422, not persisted or broadcast)
  await runTest('T08', 'Chat Moderation (422, no leak)', async () => {
    const modFan = await signupFan('mod');
    const probeWs = await openWs((await getDemoMatch()).latestSeq);
    const marker = `abusive-probe-${Date.now()}`;
    const receivedChatTexts: string[] = [];

    try {
      probeWs.on('message', (data) => {
        const frame = JSON.parse(data.toString()) as WsFrame;
        if (frame.type === 'chat' && typeof frame['text'] === 'string') {
          receivedChatTexts.push(frame['text'] as string);
        }
      });

      const res = await apiFetch(
        '/api/matches/demo/chat',
        { method: 'POST', body: JSON.stringify({ text: `fuck off ${marker}` }) },
        modFan.token,
      );
      if (res.status !== 422) {
        throw new Error(`Expected 422 for abusive chat, got ${res.status}`);
      }

      await sleep(300);
      if (receivedChatTexts.some((t) => t.includes(marker))) {
        throw new Error('Blocked abusive message leaked onto WebSocket');
      }

      const historyRes = await apiFetch('/api/matches/demo/chat?limit=50');
      const history = (await historyRes.json()) as { messages: Array<{ text: string }> };
      if (history.messages.some((m) => m.text.includes(marker))) {
        throw new Error('Blocked abusive message was persisted to chat history');
      }
      return 'HTTP 422, absent from WS and chat history';
    } finally {
      probeWs.terminate();
    }
  });

  // T09: Ask Grounding & Refusal
  await runTest('T09', 'Ask Grounding & Refusal', async () => {
    const demo = await getDemoMatch();
    const ballsRes = await apiFetch('/api/matches/demo/balls?since=0');
    const balls = ((await ballsRes.json()) as { balls: BallFrame[] }).balls.filter(
      (b) => b.cycleId === demo.currentCycle,
    );
    const runsByBatter = new Map<string, number>();
    for (const b of balls) {
      runsByBatter.set(b.batter, (runsByBatter.get(b.batter) ?? 0) + b.runsBatter);
    }
    const topBatter = Array.from(runsByBatter.entries()).sort((a, b) => b[1] - a[1])[0];
    if (!topBatter) {
      throw new Error('No batter stats in current cycle');
    }

    const groundedRes = await apiFetch('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    if (groundedRes.status !== 200) {
      throw new Error(`Grounded ask returned HTTP ${groundedRes.status}`);
    }
    const grounded = (await groundedRes.json()) as { answer: string };
    if (
      !grounded.answer
        .toLowerCase()
        .includes(topBatter[0].split(' ').at(-1)?.toLowerCase() ?? topBatter[0].toLowerCase())
    ) {
      throw new Error(
        `Expected answer to name ${topBatter[0]} (${topBatter[1]}), got: "${grounded.answer}"`,
      );
    }

    const refusalRes = await apiFetch('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'Who won the 1983 World Cup?' }),
    });
    if (refusalRes.status !== 200) {
      throw new Error(`Refusal ask returned HTTP ${refusalRes.status}`);
    }
    const refusal = (await refusalRes.json()) as { answer: string };
    if (
      !/don'?t have enough data|not have enough|cannot answer|no data|not available|not in/i.test(
        refusal.answer,
      )
    ) {
      throw new Error(`Expected refusal for 1983 World Cup question, got: "${refusal.answer}"`);
    }
    return `top="${topBatter[0]}" (${topBatter[1]} runs) matched; 1983 WC refused`;
  });

  // T10: Non-Blocking AI
  await runTest('T10', 'Non-Blocking AI Commentary Path', async () => {
    if (lastSimulateLatencyMs >= 1000) {
      throw new Error(`Simulate latency ${lastSimulateLatencyMs.toFixed(1)}ms exceeded 1000ms`);
    }
    return `simulate+ball=${lastSimulateLatencyMs.toFixed(1)}ms (<1000ms), asyncCommentaryPatch=${observedCommentaryPatch}`;
  });

  // Report
  console.log('\n================================================================');
  console.log(`Krikbuzz Live Contract & Load Report — ${TARGET_URL}`);
  console.log('================================================================');
  for (const r of results) {
    const badge = r.passed ? 'PASS' : 'FAIL';
    console.log(`[${badge}] ${r.id} ${r.name} (${r.durationMs.toFixed(0)}ms) — ${r.detail}`);
  }

  if (fanoutSpreadsMs.length > 0) {
    const sorted = [...fanoutSpreadsMs].sort((a, b) => a - b);
    console.log('----------------------------------------------------------------');
    console.log(
      `WS Fan-out Spread (${CONCURRENT_CLIENTS} clients x ${sorted.length} balls): ` +
        `min=${(sorted[0] ?? 0).toFixed(1)}ms | ` +
        `p50=${percentile(sorted, 50).toFixed(1)}ms | ` +
        `p95=${percentile(sorted, 95).toFixed(1)}ms | ` +
        `max=${(sorted.at(-1) ?? 0).toFixed(1)}ms`,
    );
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log('----------------------------------------------------------------');
  console.log(`Summary: ${passedCount}/${results.length} passed`);
  console.log('================================================================\n');

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error('Contract suite crashed:', err);
  process.exit(1);
});
