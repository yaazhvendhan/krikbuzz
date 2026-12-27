import type { BallPayload, CommentaryFrame } from '@krikbuzz/shared';
import type { QueryResult, QueryResultRow } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanTestData } from '../src/db/cleanTestData.js';
import type { QueryExecutor, TransactionalPool } from '../src/db/pool.js';
import {
  createAudienceTracker,
  MATCH_ACTIVE_TTL_SECONDS,
  matchActiveKey,
} from '../src/services/audienceTracker.js';
import {
  buildFallbackCommentary,
  COMMENTARY_MAX_TOKENS,
  COMMENTARY_SYSTEM_PROMPT,
  CommentaryService,
  createLlmCommentaryGenerator,
  toCompactDeliveryPayload,
  type SingleDeliveryInput,
} from '../src/services/commentaryService.js';
import {
  clampCooldownMs,
  completeChat,
  DEFAULT_LOW_PRIORITY_COOLDOWN_MS,
  getLowPriorityCooldownUntil,
  LlmHttpError,
  MAX_LOW_PRIORITY_COOLDOWN_MS,
  parseRetryAfterMs,
  RateLimitCooldownError,
  resetLlmCircuitBreaker,
  sanitizeErrorSnippet,
} from '../src/services/llmClient.js';
import { MatchService } from '../src/services/matchService.js';

function makeResult<R extends QueryResultRow>(rows: R[], rowCount = rows.length): QueryResult<R> {
  return { command: '', rowCount, oid: 0, fields: [], rows };
}

function makeBall(seq: number, overrides: Partial<BallPayload> = {}): BallPayload {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    cycleId: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    isLegal: true,
    runsBatter: 4,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    commentary: null,
    scoreboard: {
      runs: 4,
      wickets: 0,
      overs: '0.1',
      runRate: 24,
      target: null,
    },
    createdAt: '2026-12-27T10:00:00.000Z',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('llmClient diagnostics, priority circuit breaker, and failover', () => {
  beforeEach(() => {
    resetLlmCircuitBreaker();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetLlmCircuitBreaker();
  });

  it('parses retry-after headers and redacts secrets from truncated error snippets', () => {
    expect(parseRetryAfterMs('45')).toBe(45_000);
    expect(parseRetryAfterMs('0')).toBe(0);
    expect(parseRetryAfterMs('invalid')).toBeNull();
    expect(parseRetryAfterMs(null)).toBeNull();

    const now = Date.parse('2026-12-27T10:00:00.000Z');
    const httpDate = new Date(now + 15_000).toUTCString();
    expect(parseRetryAfterMs(httpDate, now)).toBe(15_000);

    expect(clampCooldownMs(null)).toBe(DEFAULT_LOW_PRIORITY_COOLDOWN_MS);
    expect(clampCooldownMs(999_000)).toBe(MAX_LOW_PRIORITY_COOLDOWN_MS);

    const secret = ['gsk', 'supersecretkey', '1234567890'].join('_');
    const raw = `Rate limit exceeded for Bearer ${secret} key=${secret} ${'x'.repeat(300)}`;
    const snippet = sanitizeErrorSnippet(raw, secret);
    expect(snippet).not.toContain(secret);
    expect(snippet).toContain('[REDACTED]');
    expect(snippet.endsWith('...')).toBe(true);
  });

  it('trips cooldown on low-priority 429 without blocking high-priority calls', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      if (body.model === 'fast-model') {
        return jsonResponse({ error: { message: 'Rate limit reached: RPM limit exceeded' } }, 429, {
          'retry-after': '42',
        });
      }
      return jsonResponse({ choices: [{ message: { content: 'High priority answer' } }] });
    });

    await expect(
      completeChat({
        provider: 'groq',
        apiKey: 'test-key',
        model: 'fast-model',
        systemPrompt: 'sys',
        userContent: 'ball',
        priority: 'low',
      }),
    ).rejects.toThrowError(LlmHttpError);

    expect(getLowPriorityCooldownUntil()).toBeGreaterThan(Date.now());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Next low-priority call fails immediately via circuit breaker (zero upstream fetch)
    await expect(
      completeChat({
        provider: 'groq',
        apiKey: 'test-key',
        model: 'fast-model',
        systemPrompt: 'sys',
        userContent: 'ball 2',
        priority: 'low',
      }),
    ).rejects.toThrowError(RateLimitCooldownError);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // High-priority call MUST bypass low-priority cooldown
    const answer = await completeChat({
      provider: 'groq',
      apiKey: 'test-key',
      model: 'ask-model',
      systemPrompt: 'sys',
      userContent: 'Who is top scorer?',
      priority: 'high',
    });
    expect(answer).toBe('High priority answer');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails over to backup models and secondary provider on 429/5xx without tripping cooldown', async () => {
    const calledUrls: string[] = [];
    const calledModels: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      calledUrls.push(String(url));
      calledModels.push(body.model);

      if (body.model === 'primary-model') {
        return jsonResponse({ error: { message: 'TPM limit hit' } }, 429, { 'retry-after': '20' });
      }
      if (body.model === 'backup-same-provider') {
        return jsonResponse({ error: { message: 'Service unavailable' } }, 503);
      }
      return jsonResponse({
        choices: [{ message: { content: 'Served by secondary provider' } }],
      });
    });

    const result = await completeChat({
      provider: 'groq',
      apiKey: 'test-key',
      model: 'primary-model',
      systemPrompt: 'sys',
      userContent: 'hi',
      priority: 'low',
      fallbackModels: ['backup-same-provider'],
      fallbackProvider: {
        provider: 'openrouter',
        apiKey: 'fallback-test-key',
        model: 'google/gemini-2.5-flash-lite',
      },
    });

    expect(result).toBe('Served by secondary provider');
    expect(calledModels).toEqual([
      'primary-model',
      'backup-same-provider',
      'google/gemini-2.5-flash-lite',
    ]);
    expect(calledUrls[2]).toContain('openrouter.ai');
    // Fallback succeeded so low-priority cooldown MUST NOT trip
    expect(getLowPriorityCooldownUntil()).toBe(0);
  });

  it('does not fail over on non-retryable 400 errors', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ error: { message: 'bad request' } }, 400));

    await expect(
      completeChat({
        provider: 'groq',
        apiKey: 'test-key',
        model: 'primary-model',
        systemPrompt: 'sys',
        userContent: 'hi',
        fallbackModels: ['backup-model'],
      }),
    ).rejects.toThrowError(/HTTP 400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('audienceTracker and audience-aware CommentaryService', () => {
  it('marks matches active in Redis with 60s TTL and falls back to local memory on Redis error', async () => {
    const store = new Map<string, string>();
    const setMock = vi.fn(async (key: string, value: string, _ex: string, ttl: number) => {
      expect(ttl).toBe(MATCH_ACTIVE_TTL_SECONDS);
      store.set(key, value);
      return 'OK' as const;
    });
    const existsMock = vi.fn(async (...keys: string[]) => keys.filter((k) => store.has(k)).length);

    const tracker = createAudienceTracker({
      redis: {
        set: setMock as unknown as NonNullable<
          Parameters<typeof createAudienceTracker>[0]
        >['redis'] extends infer R
          ? R extends { set: infer S }
            ? S
            : never
          : never,
        exists: existsMock as unknown as NonNullable<
          Parameters<typeof createAudienceTracker>[0]
        >['redis'] extends infer R
          ? R extends { exists: infer E }
            ? E
            : never
          : never,
      },
    });

    expect(await tracker.hasActiveAudience('demo')).toBe(false);
    await tracker.markMatchActive('demo');
    expect(setMock).toHaveBeenCalledWith(matchActiveKey('demo'), '1', 'EX', 60);
    expect(await tracker.hasActiveAudience('demo')).toBe(true);

    // Simulate Redis outage: local memory fallback keeps recently active match alive
    existsMock.mockRejectedValueOnce(new Error('Redis down'));
    expect(await tracker.hasActiveAudience('demo')).toBe(true);
  });

  it('skips LLM call and logs debug (not warn) when idle, and calls LLM when active', async () => {
    const updatedRows: Array<{ seq: number; commentary: string }> = [];
    const pool: QueryExecutor = {
      async query<R extends QueryResultRow = QueryResultRow>(
        _text: string,
        values: ReadonlyArray<unknown> = [],
      ): Promise<QueryResult<R>> {
        updatedRows.push({ seq: Number(values[1]), commentary: String(values[0]) });
        return makeResult<R>([]);
      },
    };

    const debug = vi.fn();
    const warn = vi.fn();
    const error = vi.fn();
    const generator = vi.fn(async () => 'What a cracking drive through extra cover for four!');
    const published: CommentaryFrame[] = [];
    let active = false;

    const service = new CommentaryService({
      pool,
      generator,
      hasActiveAudience: async () => active,
      publishCommentary: async (frame) => {
        published.push(frame);
      },
      logger: { debug, warn, error },
    });

    // Idle audience -> skip LLM, debug log only, still persist & publish fallback template
    const idleText = await service.generatePersistAndPublish(makeBall(10));
    expect(generator).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(idleText.length).toBeGreaterThan(10);
    expect(updatedRows[0]?.seq).toBe(10);
    expect(published[0]?.commentary).toBe(idleText);

    // Active audience -> call LLM
    active = true;
    const liveText = await service.generatePersistAndPublish(makeBall(11));
    expect(generator).toHaveBeenCalledTimes(1);
    expect(liveText).toBe('What a cracking drive through extra cover for four!');
  });
});

describe('commentary token diet, prompt, and 6-template fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetLlmCircuitBreaker();
  });

  it('compacts delivery JSON by omitting zero/false fields', () => {
    expect(
      toCompactDeliveryPayload({
        batter: 'R. Sharma',
        bowler: 'M. Starc',
        runsBatter: 0,
        runsExtras: 0,
        extraType: 'none',
        isWicket: false,
        wicketType: null,
        over: 1,
        ballInOver: 2,
      }),
    ).toEqual({
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      over: 1,
      ballInOver: 2,
    });

    expect(
      toCompactDeliveryPayload({
        batter: 'S. Gill',
        bowler: 'M. Starc',
        runsBatter: 0,
        runsExtras: 0,
        extraType: 'none',
        isWicket: true,
        wicketType: 'run_out',
        over: 2,
        ballInOver: 4,
      }),
    ).toEqual({
      batter: 'S. Gill',
      bowler: 'M. Starc',
      over: 2,
      ballInOver: 4,
      isWicket: true,
      wicketType: 'run_out',
    });
  });

  it('sends max_tokens=60, compact JSON, and exact system prompt with low priority', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        choices: [{ message: { content: 'Crisp drive through the covers races away for four.' } }],
      });
    });

    const generate = createLlmCommentaryGenerator({
      provider: 'groq',
      apiKey: 'test-key',
      model: 'llama-3.1-8b-instant',
    });

    await generate({
      batter: 'V. Kohli',
      bowler: 'J. Bumrah',
      runsBatter: 4,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
      over: 3,
      ballInOver: 2,
    });

    expect(capturedBody?.['max_tokens']).toBe(COMMENTARY_MAX_TOKENS);
    const messages = capturedBody?.['messages'] as Array<{ role: string; content: string }>;
    expect(messages[0]?.content).toBe(COMMENTARY_SYSTEM_PROMPT);
    expect(JSON.parse(messages[1]?.content ?? '{}')).toEqual({
      batter: 'V. Kohli',
      bowler: 'J. Bumrah',
      over: 3,
      ballInOver: 2,
      runsBatter: 4,
    });
  });

  it('rotates across 6 distinct templates and never credits the bowler on run_out', () => {
    const runOut: SingleDeliveryInput = {
      batter: 'S. Gill',
      bowler: 'M. Starc',
      runsBatter: 0,
      runsExtras: 0,
      extraType: 'none',
      isWicket: true,
      wicketType: 'run_out',
      over: 2,
      ballInOver: 5,
    };

    const runOutLines = Array.from({ length: 6 }, (_, i) => buildFallbackCommentary(runOut, i));
    expect(new Set(runOutLines).size).toBe(6);
    for (const line of runOutLines) {
      expect(line).toContain('run out');
      expect(line).not.toContain('run_out');
      expect(line).not.toContain('M. Starc');
    }

    const dot: SingleDeliveryInput = {
      batter: 'R. Sharma',
      bowler: 'M. Siraj',
      runsBatter: 0,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
      over: 1,
      ballInOver: 1,
    };
    const dotLines = Array.from({ length: 6 }, (_, i) => buildFallbackCommentary(dot, i));
    expect(new Set(dotLines).size).toBe(6);
    expect(buildFallbackCommentary(dot, 6)).toBe(dotLines[0]);
  });
});

describe('cycle pruning durability and cleanTestData safety', () => {
  it('deletes only cycle_id < newCycleId - 3 without resetting seq', async () => {
    const rows = [
      { seq: 1, match_id: 'demo', cycle_id: 1 },
      { seq: 2, match_id: 'demo', cycle_id: 2 },
      { seq: 3, match_id: 'demo', cycle_id: 3 },
      { seq: 4, match_id: 'demo', cycle_id: 4 },
      { seq: 5, match_id: 'demo', cycle_id: 5 },
      { seq: 6, match_id: 'other', cycle_id: 1 },
    ];
    let executedSql = '';

    const mockPool = {
      async query<R extends QueryResultRow = QueryResultRow>(
        text: string,
        values: ReadonlyArray<unknown> = [],
      ): Promise<QueryResult<R>> {
        executedSql = text;
        const matchId = String(values[0]);
        const cutoff = Number(values[1]);
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const row = rows[i];
          if (row && row.match_id === matchId && row.cycle_id < cutoff) {
            rows.splice(i, 1);
          }
        }
        return makeResult<R>([], before - rows.length);
      },
      connect: vi.fn(),
      end: vi.fn(),
    } as unknown as TransactionalPool;

    const service = new MatchService(mockPool);
    // newCycleId = 6 -> cutoff = 3 -> deletes cycle 1 and 2 for 'demo' only
    const deleted = await service.pruneStaleCycles('demo', 6);
    expect(deleted).toBe(2);
    expect(executedSql).toContain('DELETE FROM balls WHERE match_id = $1 AND cycle_id < $2');
    expect(executedSql).not.toMatch(/TRUNCATE|RESTART|SEQUENCE/i);
    expect(rows.map((r) => `${r.match_id}:${r.cycle_id}:s${r.seq}`)).toEqual([
      'demo:3:s3',
      'demo:4:s4',
      'demo:5:s5',
      'other:1:s6',
    ]);
  });

  it('cleanTestData deletes only synthetic test records and protects seeded accounts', async () => {
    const users = [
      { id: 'u-admin', email: 'admin@krikbuzz.live', name: 'Admin' },
      { id: 'u-fan', email: 'fan@krikbuzz.live', name: 'Demo Fan' },
      { id: 'u-real', email: 'rohit.fan@gmail.com', name: 'Rohit Fan' },
      { id: 'u-test', email: 'tester_123@example.com', name: 'Tester' },
      { id: 'u-contract', email: 'contract_pred@krikbuzz.live', name: 'Contract pred' },
    ];
    const predictions = [
      { id: 'p-1', user_id: 'u-fan' },
      { id: 'p-2', user_id: 'u-test' },
      { id: 'p-3', user_id: 'u-contract' },
    ];
    const chats = [
      { id: 'c-1', user_id: 'u-fan', text: 'What a shot!' },
      { id: 'c-2', user_id: 'u-real', text: 'test 12' },
      { id: 'c-3', user_id: 'u-contract', text: 'Contract chat hello' },
      { id: 'c-4', user_id: 'u-admin', text: 'test 1' },
    ];

    const matchesTestUser = (u: { email: string; name: string }, protectedEmails: string[]) =>
      !protectedEmails.includes(u.email.toLowerCase()) &&
      (u.email.toLowerCase().startsWith('tester_') ||
        u.email.toLowerCase().startsWith('contract') ||
        u.name.startsWith('Contract '));

    const isSpamChat = (text: string) =>
      /^(test|spam|msg|ping|ball|loadtest|contract)\s*#?\d*$/i.test(text) ||
      /^contract\s+chat\b/i.test(text) ||
      /^rate\s*limit\s*test\b/i.test(text);

    const executor: QueryExecutor = {
      async query<R extends QueryResultRow = QueryResultRow>(
        text: string,
        values: ReadonlyArray<unknown> = [],
      ): Promise<QueryResult<R>> {
        const protectedEmails = (values[0] as string[]).map((e) => e.toLowerCase());
        const sql = text.replace(/\s+/g, ' ').trim();

        if (sql.startsWith('DELETE FROM predictions')) {
          const testIds = new Set(
            users.filter((u) => matchesTestUser(u, protectedEmails)).map((u) => u.id),
          );
          const before = predictions.length;
          for (let i = predictions.length - 1; i >= 0; i -= 1) {
            if (testIds.has(predictions[i]?.user_id ?? '')) {
              predictions.splice(i, 1);
            }
          }
          return makeResult<R>([], before - predictions.length);
        }

        if (sql.startsWith('DELETE FROM chat_messages')) {
          const before = chats.length;
          for (let i = chats.length - 1; i >= 0; i -= 1) {
            const c = chats[i];
            const u = users.find((user) => user.id === c?.user_id);
            if (!c || !u) continue;
            if (
              !protectedEmails.includes(u.email.toLowerCase()) &&
              (matchesTestUser(u, protectedEmails) || isSpamChat(c.text))
            ) {
              chats.splice(i, 1);
            }
          }
          return makeResult<R>([], before - chats.length);
        }

        if (sql.startsWith('DELETE FROM users')) {
          const before = users.length;
          for (let i = users.length - 1; i >= 0; i -= 1) {
            const u = users[i];
            if (u && matchesTestUser(u, protectedEmails)) {
              users.splice(i, 1);
            }
          }
          return makeResult<R>([], before - users.length);
        }

        throw new Error(`Unexpected query: ${sql}`);
      },
    };

    const result = await cleanTestData(executor);
    expect(result).toEqual({
      deletedPredictions: 2,
      deletedChatMessages: 2,
      deletedUsers: 2,
      dryRun: false,
    });
    expect(users.map((u) => u.email)).toEqual([
      'admin@krikbuzz.live',
      'fan@krikbuzz.live',
      'rohit.fan@gmail.com',
    ]);
    expect(predictions.map((p) => p.id)).toEqual(['p-1']);
    expect(chats.map((c) => c.id)).toEqual(['c-1', 'c-4']);
  });
});
