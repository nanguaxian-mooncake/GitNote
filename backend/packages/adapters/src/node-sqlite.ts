import { DatabaseSync } from 'node:sqlite';
import type { Db, DbQueryResult, DbRunResult, DbStatement } from './db.ts';
import { normalizeBindValue } from './db.ts';

class NodeSqliteStatement implements DbStatement {
  readonly db: DatabaseSync;
  readonly sql: string;
  readonly params: unknown[];

  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): DbStatement {
    return new NodeSqliteStatement(this.db, this.sql, values.map(normalizeBindValue));
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...(this.params as never[])) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName) return (row[colName] as T) ?? null;
    return { ...row } as T;
  }

  async all<T = Record<string, unknown>>(): Promise<DbQueryResult<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
    return { results: rows.map((row) => ({ ...row }) as T), success: true };
  }

  async run(): Promise<DbRunResult> {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...(this.params as never[]));
    return {
      success: true,
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }
}

export class NodeSqliteD1 implements Db {
  readonly sqlite: DatabaseSync;
  private txDepth = 0;

  constructor(path = ':memory:') {
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    if (path !== ':memory:') {
      try {
        this.sqlite.exec('PRAGMA journal_mode = WAL;');
      } catch {
        // WAL is unavailable on some filesystems; default journal is fine for local dev.
      }
    }
  }

  prepare(sql: string): DbStatement {
    return new NodeSqliteStatement(this.sqlite, sql);
  }

  async batch<T = unknown>(statements: DbStatement[]): Promise<DbRunResult[]> {
    const results: DbRunResult[] = [];
    const outer = this.txDepth === 0;
    if (outer) this.sqlite.exec('BEGIN IMMEDIATE');
    this.txDepth++;
    try {
      for (const statement of statements) {
        if (!(statement instanceof NodeSqliteStatement)) throw new Error('Unsupported statement passed to NodeSqliteD1.batch');
        results.push(await statement.run());
      }
      this.txDepth--;
      if (outer) this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.txDepth = Math.max(0, this.txDepth - 1);
      if (outer) {
        try {
          this.sqlite.exec('ROLLBACK');
        } catch {
          // ignore rollback errors
        }
      }
      throw error;
    }
  }

  async exec(sql: string): Promise<unknown> {
    return this.sqlite.exec(sql);
  }

  close(): void {
    this.sqlite.close();
  }
}

export function openNodeSqliteDb(path = ':memory:'): NodeSqliteD1 {
  return new NodeSqliteD1(path);
}
