import { randomUUID } from 'node:crypto';
import type { ChatFrame, ChatHistoryResponse } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { QueryResult, QueryResultRow } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/jwt.js';
import type { QueryExecutor } from '../src/db/pool.js';
import { ChatService } from '../src/services/chatService.js';
import {
  createModerationService,
  runLocalModerationFilter,
  type LlmModeratorFn,
} from '../src/services/moderationService.js';
import {
  createRedisRateLimiter,
  type SlidingWindowRateLimiter,
} from '../src/services/rateLimiter.js';

const TEST_JWT_SECRET = 'test-only-chat-jwt-secret';

interface StoredChatRow {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: Date;
}

function makeResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { command: '', rowCount: rows.length, oid: 0, fields: [], rows };
}

class InMemoryChatDb implements QueryExecutor {
  public readonly matches = new Set<string>(['demo']);
  public readonly messages: StoredChatRow[] = [];
  private tick = 0;

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: ReadonlyArray<unknown> = [],
  ): Promise<QueryResult<R>> {
    const sql = text.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('SELECT id FROM matches WHERE id = $1')) {
      const id = String(values[0]);
      return makeResult(this.matches.has(id) ? ([{ id }] as unknown as R[]) : []);
    }

    if (sql.startsWith('INSERT INTO chat_messages')) {
      const row: StoredChatRow = {
        id: randomUUID(),
        match_id: String(values[0]),
        user_id: String(values[1]),
        user_name: String(values[2]),
        text: String(values[3]),
        created_at: new Date(1_700_000_000_000 + this.tick++ * 1000),
      };
      this.messages.push(row);
      return makeResult([row as unknown as R]);
    }

    if (sql.includes('FROM chat_messages') && sql.includes('LIMIT $2')) {
      const matchId = String(values[0]);
      const limit = Number(values[1]);
      const recent = this.messages
        .filter((m) => m.match_id === matchId)
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
        .slice(0, limit)
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
      return makeResult(recent as unknown as R[]);
    }

    throw new Error(`Unexpected query: ${sql}`);
  }
}

class InMemorySortedSetRedis {
  private readonly sets = new Map<string, Array<{ member: string; score: number }>>();

  async eval(
    _script: string,
    _numKeys: number,
    key: string,
    nowRaw: string,
    windowMsRaw: string,
    maxRequestsRaw: string,
    member: string,
  ): Promise<[number, number, number]> {
    const now = Number(nowRaw);
    const windowMs = Number(windowMsRaw);
    const maxRequests = Number(maxRequestsRaw);

    const existing = (this.sets.get(key) ?? []).filter((entry) => entry.score > now - windowMs);
    if (existing.length >= maxRequests) {
      const sorted = existing.sort((a, b) => a.score - b.score);
      const oldestScore = sorted[0]?.score ?? now;
      const retryAfterMs = Math.max(1, oldestScore + windowMs - now);
      this.sets.set(key, sorted);
      return [0, sorted.length, retryAfterMs];
    }

    existing.push({ member, score: now });
    this.sets.set(key, existing);
    return [1, existing.length, 0];
  }
}

describe('local moderation filter (Stage 1)', () => {
  it('blocks profanity, leetspeak obfuscations, and threats without flagging benign cricket chat', () => {
    expect(runLocalModerationFilter('What a massive six!').allowed).toBe(true);
    expect(runLocalModerationFilter('Good class bowling from Bumrah').allowed).toBe(true);
    expect(runLocalModerationFilter('Pass the strike to Kohli').allowed).toBe(true);

    expect(runLocalModerationFilter('you are an idiot fuck off').allowed).toBe(false);
    expect(runLocalModerationFilter('f.u.c.k this umpire').allowed).toBe(false);
    expect(runLocalModerationFilter('you b1tch').allowed).toBe(false);
    expect(runLocalModerationFilter('go die loser').allowed).toBe(false);
  });
});

describe('chat routes, rate limiting, moderation, and history', () => {
  let app: FastifyInstance | undefined;

  const arjunToken = signToken(
    {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'arjun@example.com',
      name: 'Arjun',
      role: 'fan',
    },
    TEST_JWT_SECRET,
  );
  const priyaToken = signToken(
    {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'priya@example.com',
      name: 'Priya',
      role: 'fan',
    },
    TEST_JWT_SECRET,
  );

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  async function setup(options?: {
    llmModerator?: LlmModeratorFn;
    timeoutMs?: number;
    now?: () => number;
  }) {
    const db = new InMemoryChatDb();
    const fakeRedis = new InMemorySortedSetRedis();
    const rateLimiter: SlidingWindowRateLimiter = createRedisRateLimiter(
      fakeRedis as unknown as Parameters<typeof createRedisRateLimiter>[0],
      { now: options?.now },
    );
    const chatService = new ChatService(db);
    const moderationService = createModerationService({
      llmModerator: options?.llmModerator,
      timeoutMs: options?.timeoutMs,
    });
    const published: ChatFrame[] = [];

    app = await buildApp({
      serveStatic: false,
      chatService,
      chatRateLimiter: rateLimiter,
      moderationService,
      jwtSecret: TEST_JWT_SECRET,
      publishChatFrame: async (_matchId, frame) => {
        published.push(frame);
      },
    });

    return { db, published, app };
  }

  it('produces five 201s and one 429 with Retry-After on 6 rapid messages, stopping before LLM moderation', async () => {
    let now = 10_000;
    const llmModerator = vi.fn<LlmModeratorFn>(async () => ({ allowed: true, reason: 'ok' }));
    const { db, published, app: instance } = await setup({ llmModerator, now: () => now });

    const responses = [];
    for (let i = 1; i <= 6; i += 1) {
      responses.push(
        await instance.inject({
          method: 'POST',
          url: '/api/matches/demo/chat',
          headers: { authorization: `Bearer ${arjunToken}` },
          payload: { text: `Shot ${i}!` },
        }),
      );
    }

    const codes = responses.map((r) => r.statusCode);
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    const retryAfter = Number(responses[5]?.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(10);

    // LLM moderation was NOT invoked for the rate-limited 6th request
    expect(llmModerator).toHaveBeenCalledTimes(5);
    expect(db.messages).toHaveLength(5);
    expect(published).toHaveLength(5);
    expect(published[0]?.type).toBe('chat');

    // Separate user has an independent rate-limit bucket
    const priyaRes = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${priyaToken}` },
      payload: { text: 'Go Mumbai!' },
    });
    expect(priyaRes.statusCode).toBe(201);

    // After sliding window (10s) expires, Arjun can send again
    now += 10_001;
    const afterWindow = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: 'Back after cooldown!' },
    });
    expect(afterWindow.statusCode).toBe(201);
  });

  it('blocks abusive messages with 422 without persisting or broadcasting (Stage 1 and Stage 2)', async () => {
    const llmModerator = vi.fn<LlmModeratorFn>(async (text) => {
      if (text.includes('harassment')) {
        return { allowed: false, reason: 'Targeted harassment' };
      }
      return { allowed: true, reason: 'ok' };
    });
    const { db, published, app: instance } = await setup({ llmModerator });

    const stage1Blocked = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: 'Total bullshit call' },
    });
    expect(stage1Blocked.statusCode).toBe(422);
    expect(llmModerator).not.toHaveBeenCalled();

    const stage2Blocked = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: 'This is subtle harassment directed at someone' },
    });
    expect(stage2Blocked.statusCode).toBe(422);
    expect(stage2Blocked.json()).toMatchObject({
      error: 'Message blocked by moderation',
      reason: 'Targeted harassment',
    });

    expect(db.messages).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it('falls back safely to Stage 1 when Stage 2 LLM times out', async () => {
    const slowModerator: LlmModeratorFn = () =>
      new Promise((resolve) => {
        setTimeout(() => resolve({ allowed: false, reason: 'too late' }), 200);
      });
    const {
      db,
      published,
      app: instance,
    } = await setup({
      llmModerator: slowModerator,
      timeoutMs: 30,
    });

    const res = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: 'What a yorker!' },
    });
    expect(res.statusCode).toBe(201);
    expect(db.messages).toHaveLength(1);
    expect(published).toHaveLength(1);
  });

  it('enforces auth, validation, 404, and returns chronological chat history', async () => {
    const { app: instance } = await setup();

    const unauth = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      payload: { text: 'hi' },
    });
    expect(unauth.statusCode).toBe(401);

    const emptyText = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: '   ' },
    });
    expect(emptyText.statusCode).toBe(400);

    const tooLong = await instance.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: 'a'.repeat(301) },
    });
    expect(tooLong.statusCode).toBe(400);

    const missingPost = await instance.inject({
      method: 'POST',
      url: '/api/matches/nope/chat',
      headers: { authorization: `Bearer ${arjunToken}` },
      payload: { text: 'hi' },
    });
    expect(missingPost.statusCode).toBe(404);

    for (const msg of ['First', 'Second', 'Third']) {
      await instance.inject({
        method: 'POST',
        url: '/api/matches/demo/chat',
        headers: { authorization: `Bearer ${arjunToken}` },
        payload: { text: msg },
      });
    }

    const historyRes = await instance.inject({
      method: 'GET',
      url: '/api/matches/demo/chat?limit=2',
    });
    expect(historyRes.statusCode).toBe(200);
    const history = historyRes.json<ChatHistoryResponse>();
    expect(history.matchId).toBe('demo');
    expect(history.messages.map((m) => m.text)).toEqual(['Second', 'Third']);

    const badLimit = await instance.inject({
      method: 'GET',
      url: '/api/matches/demo/chat?limit=0',
    });
    expect(badLimit.statusCode).toBe(400);

    const missingGet = await instance.inject({
      method: 'GET',
      url: '/api/matches/nope/chat',
    });
    expect(missingGet.statusCode).toBe(404);
  });
});
