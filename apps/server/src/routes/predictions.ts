import {
  createPredictionRequestSchema,
  createPredictionResponseSchema,
  leaderboardResponseSchema,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import { createAuthGuards } from '../auth/middleware.js';
import type { PredictionService } from '../services/predictionService.js';

export interface PredictionRoutesOptions {
  predictionService: PredictionService;
  jwtSecret: string;
}

export async function registerPredictionRoutes(
  app: FastifyInstance,
  options: PredictionRoutesOptions,
): Promise<void> {
  const { predictionService, jwtSecret } = options;
  const { requireAuth } = createAuthGuards(jwtSecret);

  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/predictions',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const user = request.user;
      if (!user) {
        return reply.code(401).send({ error: 'Authentication required' });
      }

      const parsed = createPredictionRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          reason: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      const result = await predictionService.submitPrediction(
        request.params.id,
        user.id,
        parsed.data,
      );

      switch (result.kind) {
        case 'not_found':
          return reply.code(404).send({ error: 'Match not found' });
        case 'invalid_over':
          return reply.code(400).send({ error: result.message });
        case 'locked':
          return reply.code(409).send({ error: result.message });
        case 'duplicate':
          return reply.code(409).send({ error: result.message });
        case 'created':
          return reply
            .code(201)
            .send(createPredictionResponseSchema.parse({ prediction: result.prediction }));
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/matches/:id/leaderboard', async (request, reply) => {
    const leaderboard = await predictionService.getLeaderboard(request.params.id);
    if (leaderboard === null) {
      return reply.code(404).send({ error: 'Match not found' });
    }

    return reply
      .code(200)
      .send(leaderboardResponseSchema.parse({ matchId: request.params.id, leaderboard }));
  });
}
