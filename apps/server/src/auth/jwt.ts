import { jwtClaimsSchema, type AuthUser } from '@krikbuzz/shared';
import jwt, { type SignOptions } from 'jsonwebtoken';

const DEFAULT_EXPIRES_IN = '7d';

export function signToken(
  user: AuthUser,
  secret: string,
  expiresIn: string = DEFAULT_EXPIRES_IN,
): string {
  const payload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };

  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: expiresIn as SignOptions['expiresIn'],
  };

  return jwt.sign(payload, secret, options);
}

export function verifyToken(token: string, secret: string): AuthUser {
  const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  const parsed = jwtClaimsSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new Error('Invalid token claims');
  }

  return {
    id: parsed.data.sub,
    email: parsed.data.email,
    name: parsed.data.name,
    role: parsed.data.role,
  };
}
