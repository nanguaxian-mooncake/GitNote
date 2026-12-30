import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { processTasks } from '../packages/adapters/src/pipeline.ts';
import { enqueueManualRepo, getRepositoryByFullName } from '../packages/adapters/src/storage.ts';
import { FIXED_NOW, MockGitHub, makeDeps, makeRepo } from './helpers.ts';

const BACKEND_ROOT = resolve(import.meta.dirname, '..');
const CLI = resolve(import.meta.dirname, '../apps/cli/src/main.ts');

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GITHUB_TOKEN;
  delete env.DEEPSEEK_API_KEY;
  delete env.SILICONFLOW_API_KEY;
  delete env.AI_ENABLED;
  delete env.AI_ALLOW_PAID_MODELS;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.AI_PROVIDER;
  return env;
}

function runCli(dbPath: string, args: string[]): string {
  return execFileSync(process.execPath, [CLI, ...args, '--db', dbPath], {
    cwd: BACKEND_ROOT,
    env: cleanEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  });
}

function extractJson(text: string): any {
  const index = text.indexOf('{');
  assert.ok(index >= 0, `No JSON in output: ${text}`);
  return JSON.parse(text.slice(index));
}

test('CLI: migrate, seed, sources, import, tasks, tick, and help', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitnote-cli-'));
  const dbPath = join(dir, 'cli.sqlite');
  try {
    const first = runCli(dbPath, ['migrate']);
    assert.match(first, /0001_init\.sql/);
    const second = runCli(dbPath, ['migrate']);
    assert.match(second, /已是最新/);
    const seeded = runCli(dbPath, ['seed-config']);
    assert.match(seeded, /categories=23/);
    assert.match(seeded, /new_sources=77/);
    const seededAgain = runCli(dbPath, ['seed-config']);
    assert.match(seededAgain, /new_sources=0/);

    const emptyTick = runCli(dbPath, ['tick', '--limit', '3']);
    const tickJson = extractJson(emptyTick);
    assert.equal(tickJson.processed, 0);

    const sources = runCli(dbPath, ['sources', 'list']);
    assert.match(sources, /trending_daily/);
    assert.match(sources, /topic_new_android/);
    runCli(dbPath, ['sources', 'disable', 'trending_daily']);
    const afterDisable = runCli(dbPath, ['sources', 'list']);
    const disabledRow = afterDisable.split('\n').find((line) => line.startsWith('trending_daily'));
    assert.ok(disabledRow?.includes('no'));
    runCli(dbPath, ['sources', 'enable', 'trending_daily']);
    const intervalOut = runCli(dbPath, ['sources', 'interval', 'trending_daily', '720']);
    assert.match(intervalOut, /720/);
    const afterInterval = runCli(dbPath, ['sources', 'list']);
    assert.ok(afterInterval.split('\n').find((line) => line.startsWith('trending_daily'))?.includes('720'));
    const missingSource = runCli(dbPath, ['sources', 'enable', 'does-not-exist']);
    assert.match(missingSource, /未找到/);

    const imported = runCli(dbPath, ['import', 'https://github.com/acme/notely/', 'bad-format']);
    assert.match(imported, /acme\/notely/);
    assert.match(imported, /yes/);
    assert.match(imported, /Invalid repo identifier/);
    const importedAgain = runCli(dbPath, ['import', 'acme/notely']);
    assert.match(importedAgain, /exists/);
    const tasks = runCli(dbPath, ['tasks', '--status', 'pending']);
    assert.match(tasks, /FETCH_REPO/);
    const emptyReview = runCli(dbPath, ['review', 'list']);
    assert.match(emptyReview, /empty/);
    const help = runCli(dbPath, ['help']);
    assert.match(help, /verify-restore/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CLI: review workflow, metrics, repos, backup and restore verification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitnote-cli2-'));
  const dbPath = join(dir, 'cli.sqlite');
  const backupPath = join(dir, 'backup.sqlite');
  try {
    runCli(dbPath, ['migrate']);
    runCli(dbPath, ['seed-config']);
    const db = new NodeSqliteD1(dbPath);
    const github = new MockGitHub();
    github.addFixture({ repo: makeRepo({ id: 910, full_name: 'acme/drafty', name: 'drafty' }), ogImage: null });
    const deps = makeDeps(github, undefined, { config: { autoApproveMinConfidence: 1 } });
    await enqueueManualRepo(db, 'acme/drafty', 10, FIXED_NOW);
    for (let i = 0; i < 4; i++) {
      const processed = await processTasks(db, deps, { limit: 5 });
      if (processed.processed === 0) break;
    }
    const repo = (await getRepositoryByFullName(db, 'acme/drafty'))!;
    const content = await db.prepare("SELECT id FROM project_contents WHERE repo_id = ? AND status = 'draft'").bind(repo.id).first<{ id: string }>();
    assert.ok(content);
    db.close();

    const queue = runCli(dbPath, ['review', 'list', '--status', 'draft']);
    assert.match(queue, /acme\/drafty/);
    assert.match(queue, /drafty/);
    const approved = runCli(dbPath, ['review', 'approve', content.id, '--note', '人工通过']);
    assert.match(approved, /approve 成功/);
    let verifyDb = new NodeSqliteD1(dbPath);
    assert.ok(await verifyDb.prepare('SELECT 1 AS x FROM feed_pool WHERE repo_id = ?').bind(repo.id).first());
    assert.ok(await verifyDb.prepare('SELECT 1 AS x FROM search_fts WHERE repo_id = ?').bind(repo.id).first());
    verifyDb.close();

    const metricsOut = extractJson(runCli(dbPath, ['metrics']));
    assert.equal(metricsOut.metrics.feed_pool_count, 1);
    assert.equal(metricsOut.metrics.approved_content_total, 1);
    const reposOut = runCli(dbPath, ['repos']);
    assert.match(reposOut, /acme\/drafty/);
    assert.match(reposOut, /approved/);

    const rejected = runCli(dbPath, ['review', 'reject', content.id, '--note', '回退']);
    assert.match(rejected, /reject 成功/);
    verifyDb = new NodeSqliteD1(dbPath);
    assert.equal(await verifyDb.prepare('SELECT 1 AS x FROM feed_pool WHERE repo_id = ?').bind(repo.id).first(), null);
    verifyDb.close();
    runCli(dbPath, ['review', 'approve', content.id]);

    const maintenance = extractJson(runCli(dbPath, ['maintenance']));
    assert.equal(maintenance.day_key.length, 10);

    const backupOut = runCli(dbPath, ['backup', '--out', backupPath]);
    assert.match(backupOut, /备份完成/);
    assert.equal(existsSync(backupPath), true);
    const verifyOut = runCli(dbPath, ['verify-restore', backupPath]);
    const report = JSON.parse(verifyOut.slice(verifyOut.indexOf('{')));
    assert.deepEqual(report.integrity, ['ok']);
    assert.equal(report.foreign_key_violations, 0);
    assert.deepEqual(report.migrations, ['0001_init.sql', '0002_github_search_cache.sql', '0003_github_search_items.sql', '0004_readme_content.sql', '0005_ai_service.sql', '0006_user_ai_keys.sql', '0007_discovery_recommendation.sql', '0008_ai_gateway.sql', '0009_byok_extraction.sql', '0010_featured_hellogithub.sql', '0011_featured_hydrate_control.sql']);
    assert.ok(report.counts.repositories >= 1);
    assert.ok(report.counts.approved_contents >= 1);
    assert.ok(report.counts.feed_pool >= 1);
    const backupAgain = () => runCli(dbPath, ['backup', '--out', backupPath]);
    assert.throws(backupAgain, /备份目标已存在|Command failed/);

    const takedown = runCli(dbPath, ['review', 'takedown', 'acme/drafty', '--note', '下架']);
    assert.match(takedown, /已下架/);
    verifyDb = new NodeSqliteD1(dbPath);
    const deleted = await verifyDb.prepare('SELECT deleted_at FROM repositories WHERE id = ?').bind(repo.id).first<{ deleted_at: number | null }>();
    assert.ok(deleted?.deleted_at);
    verifyDb.close();
    assert.throws(
      () => runCli(dbPath, ['review', 'takedown', 'acme/not-here']),
      (error: unknown) => String((error as { stderr?: string }).stderr ?? '').includes('未找到仓库'),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CLI: serve exposes the API over local HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitnote-serve-'));
  const dbPath = join(dir, 'serve.sqlite');
  const port = 18000 + Math.floor(Math.random() * 2000);
  let child: ReturnType<typeof spawn> | null = null;
  try {
    runCli(dbPath, ['migrate']);
    runCli(dbPath, ['seed-config']);
    let stderr = '';
    child = spawn(process.execPath, [CLI, 'serve', '--db', dbPath, '--port', String(port)], { cwd: BACKEND_ROOT, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    let health: Response | null = null;
    for (let i = 0; i < 60; i++) {
      try {
        health = await fetch(`http://127.0.0.1:${port}/v1/health`);
        break;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
    }
    assert.ok(health, `server did not start: ${stderr}`);
    assert.equal(health.status, 200);
    const body = (await health.json()) as { data: { status: string; db: string } };
    assert.equal(body.data.status, 'ok');
    const configResponse = await fetch(`http://127.0.0.1:${port}/v1/config`);
    assert.equal(configResponse.status, 200);
    assert.equal(configResponse.headers.get('cache-control'), 'public, max-age=300');
    const authResponse = await fetch(`http://127.0.0.1:${port}/v1/auth/anonymous`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: 'serve-device-0001', app_version: '0.1.0' }),
    });
    assert.equal(authResponse.status, 200);
    const authBody = (await authResponse.json()) as { data: { token: string } };
    const feedResponse = await fetch(`http://127.0.0.1:${port}/v1/feed`, { headers: { Authorization: `Bearer ${authBody.data.token}` } });
    assert.equal(feedResponse.status, 200);
    const feedBody = (await feedResponse.json()) as { data: { items: unknown[] }; meta: { request_id: string } };
    assert.deepEqual(feedBody.data.items, []);
    assert.ok(feedBody.meta.request_id.startsWith('req_'));
  } finally {
    child?.kill();
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
