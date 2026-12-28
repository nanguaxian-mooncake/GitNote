import type { Db } from './db.ts';

export interface MigrationFile {
  name: string;
  sql: string;
}

export async function applyMigrations(db: Db, migrations: MigrationFile[]): Promise<string[]> {
  await db.exec?.(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );
  const appliedRows = await db.prepare('SELECT name FROM schema_migrations').all<{ name: string }>();
  const applied = new Set(appliedRows.results.map((row) => row.name));
  const executed: string[] = [];
  for (const migration of migrations.sort((a, b) => a.name.localeCompare(b.name))) {
    if (applied.has(migration.name)) continue;
    if (!db.exec) throw new Error('Database adapter does not support exec(); use wrangler d1 migrations apply for D1.');
    try {
      await db.exec('BEGIN IMMEDIATE');
      await db.exec(migration.sql);
      await db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').bind(migration.name, Date.now()).run();
      await db.exec('COMMIT');
      executed.push(migration.name);
    } catch (error) {
      try {
        await db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw new Error(`Migration ${migration.name} failed: ${String((error as Error).message ?? error)}`);
    }
  }
  return executed;
}
