export interface DbRunResult {
  success: boolean;
  meta: {
    changes?: number;
    last_row_id?: number;
    [key: string]: unknown;
  };
}

export interface DbQueryResult<T> {
  results: T[];
  success?: boolean;
  meta?: Record<string, unknown>;
}

export interface DbStatement {
  bind(...values: unknown[]): DbStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<DbQueryResult<T>>;
  run(): Promise<DbRunResult>;
}

export interface Db {
  prepare(sql: string): DbStatement;
  batch<T = unknown>(statements: DbStatement[]): Promise<DbRunResult[]>;
  exec?(sql: string): Promise<unknown>;
}

/** Treat a Cloudflare D1Database binding as the minimal async DB interface used by the codebase. */
export function asDb(d1: unknown): Db {
  return d1 as Db;
}

export function normalizeBindValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}
