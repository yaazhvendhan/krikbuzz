import {
  authResponseSchema,
  loginRequestSchema,
  signupRequestSchema,
  type AuthUser,
  type UserRole,
} from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import { signToken } from '../auth/jwt.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { isPgErrorCode, type QueryExecutor } from '../db/pool.js';

export interface AuthRoutesOptions {
  pool: QueryExecutor;
  jwtSecret: string;
  jwtExpiresIn?: string;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
}

type PublicUserRow = Omit<UserRow, 'password_hash'>;

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRoutesOptions,
): Promise<void> {
  const { pool, jwtSecret, jwtExpiresIn = '7d' } = options;

  app.post('/api/auth/signup', async (request, reply) => {
    const parsed = signupRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        reason: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const { email, password, name } = parsed.data;
    const passwordHash = await hashPassword(password);

    try {
      const result = await pool.query<PublicUserRow>(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, $2, $3, 'fan')
         RETURNING id, email, name, role`,
        [email, passwordHash, name],
      );

      const row = result.rows[0];
      if (!row) {
        return reply.code(500).send({ error: 'Failed to create user' });
      }

      const user: AuthUser = {
        id: row.id,
        email: row.email,
        name: row.name,
        role: 'fan',
      };
      const token = signToken(user, jwtSecret, jwtExpiresIn);
      return reply.code(201).send(authResponseSchema.parse({ token, user }));
    } catch (err) {
      if (isPgErrorCode(err, '23505')) {
        return reply.code(409).send({ error: 'Email already exists' });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        reason: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const { email, password } = parsed.data;
    const result = await pool.query<UserRow>(
      `SELECT id, email, name, role, password_hash
       FROM users
       WHERE email = $1`,
      [email],
    );

    const row = result.rows[0];
    if (!row) {
      return reply.code(401).send({ error: 'Invalid credentials' });
    }

    const valid = await verifyPassword(password, row.password_hash);
    if (!valid) {
      return reply.code(401).send({ error: 'Invalid credentials' });
    }

    const user: AuthUser = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
    };
    const token = signToken(user, jwtSecret, jwtExpiresIn);
    return reply.code(200).send(authResponseSchema.parse({ token, user }));
  });
}
