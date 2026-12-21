import type { AuthUser, UserRole } from '@krikbuzz/shared';
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { verifyToken } from './jwt.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export interface AuthGuards {
  requireAuth: preHandlerHookHandler;
  requireRole: (role: UserRole) => preHandlerHookHandler;
}

function extractBearerToken(authorization: string | undefined): string | null {
  if (!authorization) {
    return null;
  }
  const parts = authorization.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }
  return parts[1];
}

export function createAuthGuards(jwtSecret: string): AuthGuards {
  const requireAuth: preHandlerHookHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return reply.code(401).send({ error: 'Authentication required' });
    }

    try {
      request.user = verifyToken(token, jwtSecret);
    } catch {
      return reply.code(401).send({ error: 'Invalid or expired token' });
    }
  };

  const requireRole = (role: UserRole): preHandlerHookHandler => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) {
        const token = extractBearerToken(request.headers.authorization);
        if (!token) {
          return reply.code(401).send({ error: 'Authentication required' });
        }
        try {
          request.user = verifyToken(token, jwtSecret);
        } catch {
          return reply.code(401).send({ error: 'Invalid or expired token' });
        }
      }

      if (request.user.role !== role) {
        return reply.code(403).send({ error: 'Forbidden: insufficient permissions' });
      }
    };
  };

  return { requireAuth, requireRole };
}
