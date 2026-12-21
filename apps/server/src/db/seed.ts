import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UserRole } from '@krikbuzz/shared';
import { hashPassword } from '../auth/password.js';
import { loadEnv } from '../config/env.js';
import { createPool, type QueryExecutor } from './pool.js';

export interface SeedUserConfig {
  email: string;
  password: string;
  name: string;
  role: UserRole;
}

export interface SeedOptions {
  admin: SeedUserConfig;
  fan: SeedUserConfig;
}

export interface SeedResult {
  matchCreated: boolean;
  usersCreated: string[];
  usersExisting: string[];
}

export const DEMO_MATCH = {
  id: 'demo',
  teamA: 'Mumbai Mavericks',
  teamB: 'Bengaluru Blazers',
  status: 'live',
  currentCycle: 1,
  currentInnings: 1,
  oversLimit: 5,
} as const;

export async function runSeed(pool: QueryExecutor, options: SeedOptions): Promise<SeedResult> {
  const matchInsert = await pool.query<{ id: string }>(
    `INSERT INTO matches (id, team_a, team_b, status, current_cycle, current_innings, overs_limit)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [
      DEMO_MATCH.id,
      DEMO_MATCH.teamA,
      DEMO_MATCH.teamB,
      DEMO_MATCH.status,
      DEMO_MATCH.currentCycle,
      DEMO_MATCH.currentInnings,
      DEMO_MATCH.oversLimit,
    ],
  );

  const usersCreated: string[] = [];
  const usersExisting: string[] = [];

  for (const user of [options.admin, options.fan]) {
    const email = user.email.trim().toLowerCase();
    const passwordHash = await hashPassword(user.password);
    const result = await pool.query<{ email: string }>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING
       RETURNING email`,
      [email, passwordHash, user.name, user.role],
    );

    if (result.rows.length > 0) {
      usersCreated.push(email);
    } else {
      usersExisting.push(email);
    }
  }

  return {
    matchCreated: matchInsert.rows.length > 0,
    usersCreated,
    usersExisting,
  };
}

async function main(): Promise<void> {
  const env = loadEnv();
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required to run seed');
  }
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
    throw new Error('SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required to run seed');
  }
  if (!env.SEED_FAN_EMAIL || !env.SEED_FAN_PASSWORD) {
    throw new Error('SEED_FAN_EMAIL and SEED_FAN_PASSWORD are required to run seed');
  }

  const pool = createPool(env.DATABASE_URL);
  try {
    const result = await runSeed(pool, {
      admin: {
        email: env.SEED_ADMIN_EMAIL,
        password: env.SEED_ADMIN_PASSWORD,
        name: 'Admin',
        role: 'admin',
      },
      fan: {
        email: env.SEED_FAN_EMAIL,
        password: env.SEED_FAN_PASSWORD,
        name: 'Demo Fan',
        role: 'fan',
      },
    });
    console.log(
      `Seed complete. Demo match created: ${result.matchCreated}. Users created: ${result.usersCreated.length}, existing: ${result.usersExisting.length}.`,
    );
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err: unknown) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
