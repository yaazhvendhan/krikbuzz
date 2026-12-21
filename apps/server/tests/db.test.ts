import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import type { QueryExecutor } from '../src/db/pool.js';
import { DEMO_MATCH, runSeed } from '../src/db/seed.js';

const INITIAL_MIGRATION_PATH = fileURLToPath(
  new URL('../src/db/migrations/001_initial_schema.sql', import.meta.url),
);

function makeResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return {
    command: '',
    rowCount: rows.length,
    oid: 0,
    fields: [],
    rows,
  };
}

class FakeMigrationPool {
  public readonly applied = new Set<string>();
  public readonly commands: string[] = [];
  public failOnSqlMatch: string | undefined;

  async connect(): Promise<PoolClient> {
    const client = {
      query: async <R extends QueryResultRow = QueryResultRow>(
        text: string,
        values: ReadonlyArray<unknown> = [],
      ): Promise<QueryResult<R>> => {
        const trimmed = text.trim();
        this.commands.push(trimmed);

        if (trimmed.startsWith('SELECT filename FROM schema_migrations')) {
          return makeResult(
            Array.from(this.applied).map((filename) => ({ filename }) as unknown as R),
          );
        }

        if (this.failOnSqlMatch && trimmed.includes(this.failOnSqlMatch)) {
          throw new Error('simulated migration failure');
        }

        if (trimmed.startsWith('INSERT INTO schema_migrations')) {
          this.applied.add(String(values[0]));
        }

        return makeResult<R>([]);
      },
      release: () => {
        // no-op
      },
    };
    return client as unknown as PoolClient;
  }
}

class FakeSeedDb implements QueryExecutor {
  public readonly matches = new Set<string>();
  public readonly users = new Map<string, { passwordHash: string; role: string }>();

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: ReadonlyArray<unknown> = [],
  ): Promise<QueryResult<R>> {
    if (text.includes('INSERT INTO matches')) {
      const id = String(values[0]);
      if (this.matches.has(id)) {
        return makeResult<R>([]);
      }
      this.matches.add(id);
      return makeResult([{ id } as unknown as R]);
    }

    if (text.includes('INSERT INTO users')) {
      const email = String(values[0]);
      const passwordHash = String(values[1]);
      const role = String(values[3]);
      if (this.users.has(email)) {
        return makeResult<R>([]);
      }
      this.users.set(email, { passwordHash, role });
      return makeResult([{ email } as unknown as R]);
    }

    throw new Error(`Unexpected query in FakeSeedDb: ${text}`);
  }
}

describe('initial schema migration', () => {
  it('defines all six tables, indexes, and constraints from ARCHITECTURE.md', () => {
    const sql = readFileSync(INITIAL_MIGRATION_PATH, 'utf8');
    expect(sql).toContain('CREATE TABLE users');
    expect(sql).toContain('CREATE TABLE matches');
    expect(sql).toContain('CREATE TABLE balls');
    expect(sql).toContain('CREATE TABLE predictions');
    expect(sql).toContain('CREATE TABLE chat_messages');
    expect(sql).toContain('CREATE TABLE push_subscriptions');
    expect(sql).toContain('seq BIGSERIAL PRIMARY KEY');
    expect(sql).toContain('UNIQUE (match_id, cycle_id, user_id, innings, over_num)');
    expect(sql).toContain('idx_balls_match_seq');
    expect(sql).toContain('idx_balls_match_cycle_innings');
    expect(sql).toContain('idx_predictions_match_scoring');
    expect(sql).toContain('idx_chat_match_created');
  });

  it('applies migrations idempotently and rolls back on failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'krikbuzz-migrations-'));
    try {
      writeFileSync(join(dir, '001_first.sql'), 'CREATE TABLE one (id INT);');
      writeFileSync(join(dir, '002_second.sql'), 'CREATE TABLE two (id INT);');

      const pool = new FakeMigrationPool();
      const firstRun = await runMigrations(pool, dir);
      expect(firstRun).toEqual({
        applied: ['001_first.sql', '002_second.sql'],
        skipped: [],
      });

      const secondRun = await runMigrations(pool, dir);
      expect(secondRun).toEqual({
        applied: [],
        skipped: ['001_first.sql', '002_second.sql'],
      });

      writeFileSync(join(dir, '003_bad.sql'), 'CREATE TABLE broken (id INT);');
      pool.failOnSqlMatch = 'CREATE TABLE broken';
      await expect(runMigrations(pool, dir)).rejects.toThrow('simulated migration failure');
      expect(pool.applied.has('003_bad.sql')).toBe(false);
      expect(pool.commands).toContain('ROLLBACK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('seed script', () => {
  it('seeds demo match and hashed admin/fan users idempotently', async () => {
    const db = new FakeSeedDb();
    const seedOptions = {
      admin: {
        email: 'ADMIN@krikbuzz.live',
        password: 'admin-seed-password',
        name: 'Admin',
        role: 'admin' as const,
      },
      fan: {
        email: 'FAN@krikbuzz.live',
        password: 'fan-seed-password',
        name: 'Demo Fan',
        role: 'fan' as const,
      },
    };

    const first = await runSeed(db, seedOptions);
    expect(first).toEqual({
      matchCreated: true,
      usersCreated: ['admin@krikbuzz.live', 'fan@krikbuzz.live'],
      usersExisting: [],
    });
    expect(db.matches.has(DEMO_MATCH.id)).toBe(true);
    expect(db.users.get('admin@krikbuzz.live')?.role).toBe('admin');
    expect(db.users.get('admin@krikbuzz.live')?.passwordHash).not.toBe('admin-seed-password');
    expect(db.users.get('fan@krikbuzz.live')?.role).toBe('fan');

    const second = await runSeed(db, seedOptions);
    expect(second).toEqual({
      matchCreated: false,
      usersCreated: [],
      usersExisting: ['admin@krikbuzz.live', 'fan@krikbuzz.live'],
    });
  });
});
