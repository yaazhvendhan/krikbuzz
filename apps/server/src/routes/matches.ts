import {
  ballsQuerySchema,
  ballsResponseSchema,
  matchesResponseSchema,
  simulateBallRequestSchema,
  simulateBallResponseSchema,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import { createAuthGuards } from '../auth/middleware.js';
import { CricketValidationError } from '../domain/cricket.js';
import type { MatchService } from '../services/matchService.js';

export interface MatchRoutesOptions {
  matchService: MatchService;
  jwtSecret: string;
  onMatchActive?: (matchId: string) => void | Promise<void>;
}

export async function registerMatchRoutes(
  app: FastifyInstance,
  options: MatchRoutesOptions,
): Promise<void> {
  const { matchService, jwtSecret, onMatchActive } = options;
  const { requireAuth, requireRole } = createAuthGuards(jwtSecret);

  app.get('/api/matches', async (_request, reply) => {
    const matches = await matchService.listMatches();
    return reply.code(200).send(matchesResponseSchema.parse({ matches }));
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/balls', async (request, reply) => {
    const parsedQuery = ballsQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.code(400).send({
        error: 'Invalid query parameter',
        reason: parsedQuery.error.issues.map((i) => i.message).join('; '),
      });
    }

    const balls = await matchService.getMatchBalls(request.params.id, parsedQuery.data.since);
    if (balls === null) {
      return reply.code(404).send({ error: 'Match not found' });
    }

    void onMatchActive?.(request.params.id);
    return reply.code(200).send(ballsResponseSchema.parse({ balls }));
  });

  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/simulate',
    { preHandler: [requireAuth, requireRole('admin')] },
    async (request, reply) => {
      const parsedBody = simulateBallRequestSchema.safeParse(request.body);
      if (!parsedBody.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          reason: parsedBody.error.issues.map((i) => i.message).join('; '),
        });
      }

      try {
        const ball = await matchService.ingestNextDelivery(request.params.id, parsedBody.data);
        if (!ball) {
          return reply.code(404).send({ error: 'Match not found' });
        }

        void onMatchActive?.(request.params.id);
        return reply.code(201).send(simulateBallResponseSchema.parse({ ball }));
      } catch (err) {
        if (err instanceof CricketValidationError) {
          return reply.code(400).send({ error: err.message });
        }
        throw err;
      }
    },
  );
}
