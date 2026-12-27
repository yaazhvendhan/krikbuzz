import { askRequestSchema, askResponseSchema } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { AskService } from '../services/askService.js';

export interface AskRoutesOptions {
  askService: AskService;
  onMatchActive?: (matchId: string) => void | Promise<void>;
}

export async function registerAskRoutes(
  app: FastifyInstance,
  options: AskRoutesOptions,
): Promise<void> {
  const { askService, onMatchActive } = options;

  app.post<{ Params: { id: string } }>('/api/matches/:id/ask', async (request, reply) => {
    const parsed = askRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        reason: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const answer = await askService.ask(request.params.id, parsed.data.question);
    if (answer === null) {
      return reply.code(404).send({ error: 'Match not found' });
    }

    void onMatchActive?.(request.params.id);
    return reply.code(200).send(askResponseSchema.parse({ answer }));
  });
}
