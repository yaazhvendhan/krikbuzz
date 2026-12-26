import {
  pushSubscribeRequestSchema,
  pushSubscribeResponseSchema,
  vapidPublicKeyResponseSchema,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import { verifyToken } from '../auth/jwt.js';
import type { PushService } from '../services/pushService.js';

export interface PushRoutesOptions {
  pushService: PushService;
  jwtSecret?: string;
}

function tryExtractUserId(authorization: string | undefined, jwtSecret?: string): string | null {
  if (!authorization || !jwtSecret) {
    return null;
  }
  const parts = authorization.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }
  try {
    return verifyToken(parts[1], jwtSecret).id;
  } catch {
    return null;
  }
}

export async function registerPushRoutes(
  app: FastifyInstance,
  options: PushRoutesOptions,
): Promise<void> {
  const { pushService, jwtSecret } = options;

  app.get('/api/push/vapid-public-key', async (_request, reply) => {
    return reply
      .code(200)
      .send(vapidPublicKeyResponseSchema.parse({ publicKey: pushService.getPublicKey() }));
  });

  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/push-subscribe',
    async (request, reply) => {
      const parsed = pushSubscribeRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          reason: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      const userId = tryExtractUserId(request.headers.authorization, jwtSecret);
      const saved = await pushService.saveSubscription(request.params.id, userId, parsed.data);
      if (!saved) {
        return reply.code(404).send({ error: 'Match not found' });
      }

      return reply.code(201).send(pushSubscribeResponseSchema.parse({ subscribed: true }));
    },
  );
}
