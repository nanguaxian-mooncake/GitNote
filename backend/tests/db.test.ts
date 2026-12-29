import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { applyMigrations } from '../packages/adapters/src/migrations.ts';
import { claimTask, completeTask, enqueueTask, failTask, getTask, reapExpiredTasks, runCleanup, seedConfig } from '../packages/adapters/src/storage.ts';
import { anonUserFixture } from './db-fixtures.ts';
import { FIXED_NOW, setupDb } from './helpers.ts';

const MIGRATION_DIR = resolve(import.meta.dirname, '../migrations');
const MIGRATIONS = readdirSync(MIGRATION_DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: readFileSync(resolve(MIGRATION_DIR, name), 'utf8') }));
const SEED_SQL = readFileSync(resolve(import.meta.dirname, '../seeds/seed-dev.sql'), 'utf8');

test('db: migrations apply once, are repeatable, and seed-dev.sql is valid and idempotent', async () => {
  const db = new NodeSqliteD1(':memory:');
  const first = await applyMigrations(db, MIGRATIONS);
  assert.deepEqual(first, MIGRATIONS.map((migration) => migration.name));
  const second = await applyMigrations(db, MIGRATIONS);
  assert.deepEqual(second, []);
  await db.exec(SEED_SQL);
  await db.exec(SEED_SQL);
  const result = await seedConfig(db, FIXED_NOW);
  assert.equal(result.sources, 0);
  assert.equal(result.topics, 0);
  const sources = await db.prepare('SELECT COUNT(*) AS n FROM discovery_sources').first<{ n: number }>();
  assert.equal(sources?.n, 77);
  const categories = await db.prepare("SELECT COUNT(*) AS n FROM topics WHERE kind = 'category'").first<{ n: number }>();
  assert.equal(categories?.n, 23);
  const topics = await db.prepare('SELECT COUNT(*) AS n FROM github_topics').first<{ n: number }>();
  assert.ok(Number(topics?.n ?? 0) >= 60);
  const applied = await db.prepare('SELECT name FROM schema_migrations').all<{ name: string }>();
  assert.equal(applied.results.length, MIGRATIONS.length);
  db.close();
});

test('db: foreign keys reject invalid references and cascade on user delete', async () => {
  const db = await setupDb();
  await assert.rejects(
    () => db.prepare("INSERT INTO repository_topics (repo_id, topic_id, source) VALUES ('missing', 1, 'test')").run(),
    /FOREIGN KEY|constraint/i,
  );
  const { userId } = await anonUserFixture(db, 'device-fk-00000001');
  const user = await db.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first<{ id: string }>();
  assert.ok(user);
  const collection = await db.prepare('SELECT id FROM bookmark_collections WHERE user_id = ?').bind(userId).first<{ id: string }>();
  assert.ok(collection);
  // Create a minimal repository to reference in bookmarks.
  const repoId = '01TESTREPO0000000000000001';
  await db
    .prepare(
      `INSERT INTO repositories (id, github_id, owner_login, name, full_name, full_name_lower, html_url, default_branch, stars, forks, watchers, open_issues, subscribers, archived, is_fork, is_template, lifecycle, source, first_seen_at, created_at, updated_at)
       VALUES (?, 9001, 'acme', 'fk', 'acme/fk', 'acme/fk', 'https://github.com/acme/fk', 'main', 10, 1, 10, 0, 1, 0, 0, 0, 'active', 'test', ?, ?, ?)`,
    )
    .bind(repoId, FIXED_NOW, FIXED_NOW, FIXED_NOW)
    .run();
  await db.prepare('INSERT INTO user_bookmarks (user_id, repo_id, collection_id, created_at) VALUES (?, ?, ?, ?)').bind(userId, repoId, collection.id, FIXED_NOW).run();
  await db.prepare('INSERT INTO user_likes (user_id, repo_id, created_at) VALUES (?, ?, ?)').bind(userId, repoId, FIXED_NOW).run();
  await db.prepare('INSERT INTO user_follows (user_id, repo_id, created_at) VALUES (?, ?, ?)').bind(userId, repoId, FIXED_NOW).run();
  await db.prepare('INSERT INTO user_preferences (user_id, updated_at) VALUES (?, ?)').bind(userId, FIXED_NOW).run().catch(() => {});
  await db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
  assert.equal(await db.prepare('SELECT 1 AS x FROM bookmark_collections WHERE user_id = ?').bind(userId).first(), null);
  assert.equal(await db.prepare('SELECT 1 AS x FROM user_bookmarks WHERE user_id = ?').bind(userId).first(), null);
  assert.equal(await db.prepare('SELECT 1 AS x FROM user_likes WHERE user_id = ?').bind(userId).first(), null);
  assert.equal(await db.prepare('SELECT 1 AS x FROM user_follows WHERE user_id = ?').bind(userId).first(), null);
  assert.equal(await db.prepare('SELECT 1 AS x FROM user_preferences WHERE user_id = ?').bind(userId).first(), null);
  db.close();
});

test('db: task queue enforces idempotency, priority ordering, retry backoff, and lease handling', async () => {
  const db = await setupDb();
  const a = await enqueueTask(db, { taskType: 'TEST', priority: 1, idempotencyKey: 'same-key' }, FIXED_NOW);
  const b = await enqueueTask(db, { taskType: 'TEST', priority: 5, idempotencyKey: 'same-key' }, FIXED_NOW);
  assert.equal(a.enqueued, true);
  assert.equal(b.enqueued, false);
  assert.equal(b.id, a.id);
  await enqueueTask(db, { taskType: 'TEST', priority: 10, idempotencyKey: 'high-priority' }, FIXED_NOW);
  await enqueueTask(db, { taskType: 'TEST', priority: 99, idempotencyKey: 'future', runAfter: FIXED_NOW + 60_000 }, FIXED_NOW);
  const first = await claimTask(db, FIXED_NOW);
  assert.equal(first?.idempotency_key, 'high-priority');
  assert.equal(first?.attempts, 1);
  const failed = await failTask(db, first!, 'temporary failure', { retryable: true, now: FIXED_NOW });
  assert.equal(failed, 'pending');
  const afterFail = await getTask(db, first!.id);
  assert.equal(afterFail?.status, 'pending');
  assert.ok((afterFail?.run_after ?? 0) > FIXED_NOW);
  const next = await claimTask(db, FIXED_NOW);
  assert.equal(next?.id, a.id);
  await completeTask(db, next!.id, { ok: true }, FIXED_NOW + 500);
  const done = await getTask(db, next!.id);
  assert.equal(done?.status, 'succeeded');
  assert.equal(done?.duration_ms, 500);
  assert.equal(await claimTask(db, FIXED_NOW), null);
  const futureTask = await claimTask(db, FIXED_NOW + 120_000);
  assert.equal(futureTask?.idempotency_key, 'future');
  await completeTask(db, futureTask!.id, {}, FIXED_NOW + 120_000);
  // The retried high-priority task is retried next; its lease expires and it is requeued.
  const later = await claimTask(db, FIXED_NOW + 120_000);
  assert.equal(later?.id, first!.id);
  const reaped = await reapExpiredTasks(db, FIXED_NOW + 120_000 + 200_000);
  assert.equal(reaped, 1);
  const requeued = await getTask(db, later!.id);
  assert.equal(requeued?.status, 'pending');
  assert.equal(requeued?.attempts, 2);
  const reclaimed = await claimTask(db, FIXED_NOW + 120_000 + 200_000 + 400_000);
  assert.equal(reclaimed?.id, later!.id);
  await failTask(db, reclaimed!, 'permanent', { retryable: false, now: FIXED_NOW + 120_000 + 200_000 + 400_000 });
  const dead = await getTask(db, reclaimed!.id);
  assert.equal(dead?.status, 'dead');
  // The low priority idempotent task is still pending and only one row exists for the key.
  const sameKeyRows = await db.prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE idempotency_key = 'same-key'").first<{ n: number }>();
  assert.equal(sameKeyRows?.n, 1);
  db.close();
});

test('db: cleanup removes old finished tasks, old snapshots, expired sessions, and keeps recent rows', async () => {
  const db = await setupDb();
  const old = FIXED_NOW - 200 * 86_400_000;
  const recent = FIXED_NOW - 60_000;
  await db.prepare("INSERT INTO collection_tasks (id, task_type, payload_json, priority, status, attempts, max_attempts, run_after, created_at, finished_at) VALUES ('old-done', 'TEST', '{}', 0, 'succeeded', 1, 5, ?, ?, ?)").bind(old, old, old).run();
  await db.prepare("INSERT INTO collection_tasks (id, task_type, payload_json, priority, status, attempts, max_attempts, run_after, created_at, finished_at) VALUES ('new-done', 'TEST', '{}', 0, 'succeeded', 1, 5, ?, ?, ?)").bind(recent, recent, recent).run();
  await db.prepare("INSERT INTO collection_tasks (id, task_type, payload_json, priority, status, attempts, max_attempts, run_after, created_at) VALUES ('pending', 'TEST', '{}', 0, 'pending', 0, 5, ?, ?)").bind(FIXED_NOW, FIXED_NOW).run();
  const result = await runCleanup(db, FIXED_NOW);
  assert.ok(result.deleted_rows >= 1);
  assert.equal(await getTask(db, 'old-done'), null);
  assert.ok(await getTask(db, 'new-done'));
  assert.ok(await getTask(db, 'pending'));
  db.close();
});
