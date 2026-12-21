import pg, { type Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

export interface QueryExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: ReadonlyArray<unknown>,
  ): Promise<QueryResult<R>>;
}

export interface TransactionalPool extends QueryExecutor {
  connect(): Promise<PoolClient>;
  end(): Promise<void>;
}

export function createPool(databaseUrl: string): Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
  });
}

export function isPgErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}
