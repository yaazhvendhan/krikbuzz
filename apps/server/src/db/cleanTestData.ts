import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../config/env.js';
import { createPool, type QueryExecutor } from './pool.js';

export const DEFAULT_PROTECTED_EMAILS = ['admin@krikbuzz.live', 'fan@krikbuzz.live'] as const;

export interface CleanTestDataOptions {
  protectedEmails?: ReadonlyArray<string>;
  dryRun?: boolean;
}

export interface CleanTestDataResult {
  deletedPredictions: number;
  deletedChatMessages: number;
  deletedUsers: number;
  dryRun: boolean;
}

const TEST_USER_CONDITION = `
  LOWER(email) <> ALL($1::text[])
  AND (
    LOWER(email) LIKE 'tester_%'
    OR LOWER(email) LIKE 'contract%'
    OR name LIKE 'Contract %'
  )
`;

const TEST_CHAT_SPAM_CONDITION = `
  (
    text ~* '^(test|spam|msg|ping|ball|loadtest|contract)\\s*#?\\d*$'
    OR text ~* '^contract\\s+chat\\b'
    OR text ~* '^rate\\s*limit\\s*test\\b'
  )
`;

export async function cleanTestData(
  executor: QueryExecutor,
  options: CleanTestDataOptions = {},
): Promise<CleanTestDataResult> {
  const dryRun = options.dryRun ?? false;
  const protectedEmails = Array.from(
    new Set(
      [...DEFAULT_PROTECTED_EMAILS, ...(options.protectedEmails ?? [])].map((e) =>
        e.trim().toLowerCase(),
      ),
    ),
  );

  if (dryRun) {
    const predCount = await executor.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM predictions p
       INNER JOIN users u ON u.id = p.user_id
       WHERE ${TEST_USER_CONDITION.replace(/email/g, 'u.email').replace(/name/g, 'u.name')}`,
      [protectedEmails],
    );
    const chatCount = await executor.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM chat_messages c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE (
         (u.id IS NOT NULL AND ${TEST_USER_CONDITION.replace(/email/g, 'u.email').replace(/name/g, 'u.name')})
         OR (
           (u.email IS NULL OR LOWER(u.email) <> ALL($1::text[]))
           AND ${TEST_CHAT_SPAM_CONDITION.replace(/\btext\b/g, 'c.text')}
         )
       )`,
      [protectedEmails],
    );
    const userCount = await executor.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM users
       WHERE ${TEST_USER_CONDITION}`,
      [protectedEmails],
    );

    return {
      deletedPredictions: Number(predCount.rows[0]?.count ?? 0),
      deletedChatMessages: Number(chatCount.rows[0]?.count ?? 0),
      deletedUsers: Number(userCount.rows[0]?.count ?? 0),
      dryRun: true,
    };
  }

  const deletedPreds = await executor.query(
    `DELETE FROM predictions
     WHERE user_id IN (
       SELECT id FROM users WHERE ${TEST_USER_CONDITION}
     )`,
    [protectedEmails],
  );

  const deletedChats = await executor.query(
    `DELETE FROM chat_messages c
     USING users u
     WHERE c.user_id = u.id
       AND LOWER(u.email) <> ALL($1::text[])
       AND (
         (
           LOWER(u.email) LIKE 'tester_%'
           OR LOWER(u.email) LIKE 'contract%'
           OR u.name LIKE 'Contract %'
         )
         OR ${TEST_CHAT_SPAM_CONDITION.replace(/\btext\b/g, 'c.text')}
       )`,
    [protectedEmails],
  );

  const deletedUsers = await executor.query(
    `DELETE FROM users
     WHERE ${TEST_USER_CONDITION}`,
    [protectedEmails],
  );

  return {
    deletedPredictions: deletedPreds.rowCount ?? 0,
    deletedChatMessages: deletedChats.rowCount ?? 0,
    deletedUsers: deletedUsers.rowCount ?? 0,
    dryRun: false,
  };
}

async function main(): Promise<void> {
  const env = loadEnv();
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required to clean test data');
  }

  const dryRun = process.argv.includes('--dry-run');
  const protectedEmails = [env.SEED_ADMIN_EMAIL, env.SEED_FAN_EMAIL].filter(
    (email): email is string => Boolean(email),
  );

  const pool = createPool(env.DATABASE_URL);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await cleanTestData(client, { protectedEmails, dryRun });
    if (dryRun) {
      await client.query('ROLLBACK');
    } else {
      await client.query('COMMIT');
    }

    const prefix = dryRun ? '[DRY RUN] Would delete' : 'Deleted';
    console.log(
      `${prefix}: ${result.deletedUsers} test user(s), ${result.deletedPredictions} prediction(s), ${result.deletedChatMessages} chat message(s). Seeded accounts and demo match preserved.`,
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err: unknown) => {
    console.error('Test data cleanup failed:', err);
    process.exit(1);
  });
}
