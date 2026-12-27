import {
  chatHistoryQuerySchema,
  chatHistoryResponseSchema,
  postChatRequestSchema,
  postChatResponseSchema,
  type ChatFrame,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import { createAuthGuards } from '../auth/middleware.js';
import type { ChatService } from '../services/chatService.js';
import type { ModerationService } from '../services/moderationService.js';
import { chatRateLimitKey, type SlidingWindowRateLimiter } from '../services/rateLimiter.js';

export interface ChatRoutesOptions {
  chatService: ChatService;
  rateLimiter: SlidingWindowRateLimiter;
  moderationService: ModerationService;
  jwtSecret: string;
  publishChatFrame?: (matchId: string, frame: ChatFrame) => Promise<void>;
  onMatchActive?: (matchId: string) => void | Promise<void>;
}

export async function registerChatRoutes(
  app: FastifyInstance,
  options: ChatRoutesOptions,
): Promise<void> {
  const {
    chatService,
    rateLimiter,
    moderationService,
    jwtSecret,
    publishChatFrame,
    onMatchActive,
  } = options;
  const { requireAuth } = createAuthGuards(jwtSecret);

  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/chat',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      // Step 1: Validate auth & Zod schema (401 / 400)
      const user = request.user;
      if (!user) {
        return reply.code(401).send({ error: 'Authentication required' });
      }

      const parsed = postChatRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          reason: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      const matchId = request.params.id;
      const exists = await chatService.matchExists(matchId);
      if (!exists) {
        return reply.code(404).send({ error: 'Match not found' });
      }
      void onMatchActive?.(matchId);

      // Step 2: Redis sliding-window rate limit BEFORE LLM moderation (5 msgs / 10s -> 429)
      const limit = await rateLimiter.check(chatRateLimitKey(matchId, user.id));
      if (!limit.allowed) {
        reply.header('Retry-After', String(limit.retryAfterSeconds));
        return reply.code(429).send({
          error: 'Rate limit exceeded (5 messages per 10 seconds)',
        });
      }

      // Step 3: Two-stage moderation (422)
      const verdict = await moderationService.moderate(parsed.data.text);
      if (!verdict.allowed) {
        return reply.code(422).send({
          error: 'Message blocked by moderation',
          reason: verdict.reason,
        });
      }

      // Step 4: Persist & Redis WS fan-out (201)
      const message = await chatService.createMessage(
        matchId,
        user.id,
        user.name,
        parsed.data.text,
      );

      if (publishChatFrame) {
        const frame: ChatFrame = {
          type: 'chat',
          id: message.id,
          matchId: message.matchId,
          userId: message.userId,
          userName: message.userName,
          text: message.text,
          createdAt: message.createdAt,
        };
        try {
          await publishChatFrame(matchId, frame);
        } catch (err) {
          request.log.error(
            { err, matchId, messageId: message.id },
            'Failed to publish chat frame',
          );
        }
      }

      return reply.code(201).send(postChatResponseSchema.parse({ message }));
    },
  );

  app.get<{ Params: { id: string } }>('/api/matches/:id/chat', async (request, reply) => {
    const parsedQuery = chatHistoryQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.code(400).send({
        error: 'Invalid query parameter',
        reason: parsedQuery.error.issues.map((i) => i.message).join('; '),
      });
    }

    const messages = await chatService.getRecentMessages(request.params.id, parsedQuery.data.limit);
    if (messages === null) {
      return reply.code(404).send({ error: 'Match not found' });
    }

    return reply
      .code(200)
      .send(chatHistoryResponseSchema.parse({ matchId: request.params.id, messages }));
  });
}
