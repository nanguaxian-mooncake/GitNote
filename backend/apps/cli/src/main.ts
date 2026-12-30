import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { asDb } from '../../../packages/adapters/src/db.ts';
import type { Db } from '../../../packages/adapters/src/db.ts';
import { NodeSqliteD1 } from '../../../packages/adapters/src/node-sqlite.ts';
import { applyMigrations } from '../../../packages/adapters/src/migrations.ts';
import type { MigrationFile } from '../../../packages/adapters/src/migrations.ts';
import { createApiHandler } from '../../../packages/adapters/src/http-app.ts';
import { buildEngineDeps, ensureEngineSeed, runDailyMaintenance, runDiscoveryEnqueue, runEngineQueue } from '../../../packages/adapters/src/engine.ts';
import {
  FEATURED_ARTICLES_PROVIDER,
  FEATURED_EXPLAINER_PROVIDER,
  FEATURED_MONTHLY_PROVIDER,
  featuredSyncOverview,
  hydrateFeaturedRepo,
  runFeaturedProvider,
  setFeaturedHydrationPaused,
} from '../../../packages/adapters/src/featured/sync.ts';
import type { FeaturedProvider, FeaturedSyncOptions } from '../../../packages/adapters/src/featured/sync.ts';
import { GitHubError } from '../../../packages/adapters/src/github.ts';
import {
  approveContent,
  enqueueDiscoveryTasks,
  enqueueManualRepo,
  getDailyMetrics,
  getRepositoryByFullName,
  listReviewQueue,
  listSources,
  listTasks,
  rejectContent,
  seedConfig,
  takedownRepository,
  updateSource,
} from '../../../packages/adapters/src/storage.ts';
import { isoFromMs, nowMs } from '../../../packages/domain/src/time.ts';

const BACKEND_ROOT = resolve(import.meta.dirname, '../../..');

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function flagString(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  return typeof value === 'string' ? value : undefined;
}

function loadDevVars(): void {
  for (const fileName of ['.dev.vars', '.env']) {
    const filePath = join(BACKEND_ROOT, fileName);
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let value = trimmed.slice(eq + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
        if (key && process.env[key] === undefined) process.env[key] = value;
      }
    } catch {
      // ignore unreadable dev env files
    }
  }
}

function openDb(dbPath: string): NodeSqliteD1 {
  if (dbPath !== ':memory:') {
    const dir = dirname(resolve(dbPath));
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  return new NodeSqliteD1(dbPath);
}

function loadMigrations(): MigrationFile[] {
  const migrationsDir = join(BACKEND_ROOT, 'migrations');
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => ({ name: file, sql: readFileSync(join(migrationsDir, file), 'utf8') }));
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function logEnvSummary(): void {
  const parts = [`GITHUB_TOKEN=${process.env.GITHUB_TOKEN ? 'set' : 'unset'}`];
  console.log(`[env] ${parts.join(' ')}`);
}

function printTable(rows: Record<string, unknown>[], columns: string[]): void {
  if (rows.length === 0) {
    console.log('(empty)');
    return;
  }
  const widths = columns.map((column) => Math.max(column.length, ...rows.map((row) => String(row[column] ?? '').length)));
  console.log(columns.map((column, i) => column.padEnd(widths[i]!)).join('  '));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of rows) {
    console.log(columns.map((column, i) => String(row[column] ?? '').padEnd(widths[i]!)).join('  '));
  }
}

async function cmdMigrate(dbPath: string): Promise<void> {
  const db = openDb(dbPath);
  try {
    const applied = await applyMigrations(db, loadMigrations());
    console.log(applied.length === 0 ? `DB 已是最新 (${dbPath})` : `已应用迁移: ${applied.join(', ')} (${dbPath})`);
  } finally {
    db.close();
  }
}

async function cmdSeedConfig(dbPath: string): Promise<void> {
  const db = openDb(dbPath);
  try {
    const result = await seedConfig(db);
    console.log(`配置种子完成: categories=${result.categories} new_topics=${result.topics} new_sources=${result.sources}`);
  } finally {
    db.close();
  }
}

async function cmdSources(db: Db, args: ParsedArgs): Promise<void> {
  const sub = args.positionals[1] ?? 'list';
  if (sub === 'list') {
    const rows = await listSources(db);
    printTable(
      rows.map((row) => ({
        id: row.id,
        type: row.source_type,
        category: row.category_slug ?? '-',
        interval: row.interval_minutes,
        priority: row.priority,
        enabled: row.enabled ? 'yes' : 'no',
        last_run: row.last_run_at ? isoFromMs(row.last_run_at) : '-',
        next_run: row.next_run_at ? isoFromMs(row.next_run_at) : '-',
        failures: row.consecutive_failures,
      })),
      ['id', 'type', 'category', 'interval', 'priority', 'enabled', 'last_run', 'next_run', 'failures'],
    );
    return;
  }
  const id = args.positionals[2];
  if (!id) throw new Error('用法: sources enable|disable|interval <source_id> [minutes]');
  if (sub === 'enable' || sub === 'disable') {
    const ok = await updateSource(db, id, { enabled: sub === 'enable' });
    console.log(ok ? `${sub} ${id} 成功` : `未找到 source: ${id}`);
    return;
  }
  if (sub === 'interval') {
    const minutes = Math.max(1, Math.trunc(Number(args.positionals[3] ?? '0')));
    if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('interval 需要正整数分钟');
    const ok = await updateSource(db, id, { intervalMinutes: minutes });
    console.log(ok ? `已更新 ${id} interval=${minutes}` : `未找到 source: ${id}`);
    return;
  }
  throw new Error(`未知 sources 子命令: ${sub}`);
}

async function cmdImport(db: Db, repoArgs: string[]): Promise<void> {
  if (repoArgs.length === 0) throw new Error('用法: import owner/repo [owner/repo ...]');
  const results: { repo: string; id?: string; enqueued?: boolean; error?: string }[] = [];
  for (const repo of repoArgs) {
    try {
      results.push({ repo, ...(await enqueueManualRepo(db, repo)) });
    } catch (error) {
      results.push({ repo, error: error instanceof Error ? error.message : String(error) });
    }
  }
  printTable(results.map((row) => ({ repo: row.repo, task_id: row.id ?? '', enqueued: row.enqueued === undefined ? 'error' : row.enqueued ? 'yes' : 'exists', error: row.error ?? '' })), ['repo', 'task_id', 'enqueued', 'error']);
}

async function cmdDiscover(db: Db, args: ParsedArgs): Promise<void> {
  await ensureEngineSeed(db);
  const sourceId = flagString(args.flags, 'source');
  const enqueued = await enqueueDiscoveryTasks(db, nowMs(), sourceId ? [sourceId] : undefined);
  if (sourceId && enqueued.sources === 0) {
    console.log(`发现源不存在、未启用或未到期: ${sourceId}`);
  } else {
    console.log(`发现任务入队完成: sources=${enqueued.sources} created=${enqueued.created}`);
  }
  if (args.flags.run) {
    loadDevVars();
    logEnvSummary();
    const limit = Math.max(1, Math.trunc(Number(flagString(args.flags, 'limit') ?? '5') || 5));
    const processed = await runEngineQueue(db, buildCliDeps(db), limit);
    printJson(processed);
  }
}

function buildCliDeps(db: Db) {
  return buildEngineDeps(db, {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GITHUB_API_BASE: process.env.GITHUB_API_BASE,
    AUTO_APPROVE_MIN_CONFIDENCE: process.env.AUTO_APPROVE_MIN_CONFIDENCE,
  });
}

async function cmdTick(db: Db, args: ParsedArgs): Promise<void> {
  loadDevVars();
  logEnvSummary();
  const limit = Math.max(1, Math.min(Math.trunc(Number(flagString(args.flags, 'limit') ?? '5') || 5), 50));
  if (args.flags.discover) {
    await ensureEngineSeed(db);
    const enqueued = await runDiscoveryEnqueue(db);
    console.log(`发现任务: sources=${enqueued.sources} created=${enqueued.created}`);
  }
  const processed = await runEngineQueue(db, buildCliDeps(db), limit);
  printJson(processed);
}

async function cmdReview(db: Db, args: ParsedArgs): Promise<void> {
  const sub = args.positionals[1] ?? 'list';
  if (sub === 'list') {
    const status = flagString(args.flags, 'status') ?? 'draft';
    const limit = Math.max(1, Math.min(Math.trunc(Number(flagString(args.flags, 'limit') ?? '50') || 50), 200));
    const rows = await listReviewQueue(db, status, limit);
    const enriched = [];
    for (const row of rows) {
      const repo = await db.prepare('SELECT full_name FROM repositories WHERE id = ?').bind(row.repo_id).first<{ full_name: string }>();
      enriched.push({
        id: row.id,
        repo: repo?.full_name ?? row.repo_id,
        status: row.status,
        title: row.title_zh,
        model: row.model_id,
        value: row.value_score ?? '',
        confidence: row.confidence ?? '',
        generated: isoFromMs(row.generated_at) ?? '',
      });
    }
    printTable(enriched, ['id', 'repo', 'status', 'title', 'model', 'value', 'confidence', 'generated']);
    if (sub === 'list') return;
  }
  const note = flagString(args.flags, 'note') ?? null;
  if (sub === 'approve' || sub === 'reject') {
    const id = args.positionals[2];
    if (!id) throw new Error(`用法: review ${sub} <content_id> [--note text]`);
    const result = sub === 'approve' ? await approveContent(db, id, note) : await rejectContent(db, id, note);
    if (!result.ok) throw new Error(`未找到 content: ${id}`);
    console.log(`${sub} 成功: content=${id} repo=${result.repoId}`);
    return;
  }
  if (sub === 'takedown') {
    const fullName = args.positionals[2];
    if (!fullName) throw new Error('用法: review takedown <owner/repo> [--note text]');
    const repo = await getRepositoryByFullName(db, fullName);
    if (!repo) throw new Error(`未找到仓库: ${fullName}`);
    await takedownRepository(db, repo.id, note ?? '运营下架');
    console.log(`已下架并移除信息流/搜索: ${repo.full_name}`);
    return;
  }
  throw new Error(`未知 review 子命令: ${sub}`);
}

async function cmdMetrics(db: Db, args: ParsedArgs): Promise<void> {
  const day = flagString(args.flags, 'day') ?? new Date(nowMs()).toISOString().slice(0, 10);
  const metrics = await getDailyMetrics(db, day);
  printJson({ day, metrics });
}

async function cmdTasks(db: Db, args: ParsedArgs): Promise<void> {
  const status = flagString(args.flags, 'status');
  const limit = Math.max(1, Math.min(Math.trunc(Number(flagString(args.flags, 'limit') ?? '30') || 30), 200));
  const rows = await listTasks(db, status, limit);
  printTable(
    rows.map((row) => ({
      id: row.id,
      type: row.task_type,
      status: row.status,
      attempts: `${row.attempts}/${row.max_attempts}`,
      target: row.target_key ?? '',
      run_after: isoFromMs(row.run_after) ?? '',
      error: (row.last_error ?? '').slice(0, 60),
    })),
    ['id', 'type', 'status', 'attempts', 'target', 'run_after', 'error'],
  );
}

async function cmdRepos(db: Db, args: ParsedArgs): Promise<void> {
  const limit = Math.max(1, Math.min(Math.trunc(Number(flagString(args.flags, 'limit') ?? '50') || 50), 200));
  const rows = await db
    .prepare(
      `SELECT r.id, r.full_name, r.language, r.stars, r.lifecycle,
        (SELECT quality_score FROM quality_scores q WHERE q.repo_id = r.id ORDER BY q.computed_at DESC, q.id DESC LIMIT 1) AS quality,
        (SELECT status FROM project_contents c WHERE c.repo_id = r.id ORDER BY c.content_version DESC LIMIT 1) AS content_status,
        r.deleted_at
       FROM repositories r ORDER BY r.updated_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<Record<string, unknown>>();
  printTable(
    rows.results.map((row) => ({
      id: row.id,
      full_name: row.full_name,
      language: row.language ?? '',
      stars: row.stars,
      lifecycle: row.lifecycle,
      quality: row.quality ?? '',
      content: row.content_status ?? '',
      deleted: row.deleted_at ? 'yes' : 'no',
    })),
    ['id', 'full_name', 'language', 'stars', 'lifecycle', 'quality', 'content', 'deleted'],
  );
}

async function cmdBackup(dbPath: string, args: ParsedArgs): Promise<void> {
  if (dbPath === ':memory:') throw new Error('内存数据库无法备份');
  const outFlag = flagString(args.flags, 'out');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outPath = resolve(outFlag ?? join(BACKEND_ROOT, '.backups', `gitnote-${stamp}.sqlite`));
  if (existsSync(outPath)) throw new Error(`备份目标已存在: ${outPath}`);
  const outDir = dirname(outPath);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const db = openDb(dbPath);
  try {
    await db.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
    const stats = statSync(outPath);
    console.log(`备份完成: ${outPath} (${stats.size} bytes)`);
    console.log('生产 D1 建议同时使用: wrangler d1 export gitnote-db --remote --output=<file.sql>');
  } finally {
    db.close();
  }
}

async function cmdVerifyRestore(backupPath: string): Promise<void> {
  if (!existsSync(backupPath)) throw new Error(`备份文件不存在: ${backupPath}`);
  const tempDir = mkdtempSync(join(tmpdir(), 'gitnote-restore-'));
  const copyPath = join(tempDir, 'restore.sqlite');
  copyFileSync(backupPath, copyPath);
  const db = openDb(copyPath);
  try {
    const integrity = await db.prepare('PRAGMA integrity_check').all<{ integrity_check: string }>();
    const fkRows = await db.prepare('PRAGMA foreign_key_check').all<Record<string, unknown>>();
    const migrations = await db.prepare('SELECT name FROM schema_migrations ORDER BY name').all<{ name: string }>();
    const count = async (sql: string): Promise<number> => Number((await db.prepare(sql).first<{ n: number }>())?.n ?? 0);
    const report = {
      backup: resolve(backupPath),
      integrity: integrity.results.map((row) => row.integrity_check),
      foreign_key_violations: fkRows.results.length,
      migrations: migrations.results.map((row) => row.name),
      counts: {
        repositories: await count('SELECT COUNT(*) AS n FROM repositories'),
        approved_contents: await count("SELECT COUNT(*) AS n FROM project_contents WHERE status = 'approved'"),
        feed_pool: await count('SELECT COUNT(*) AS n FROM feed_pool'),
        project_images: await count('SELECT COUNT(*) AS n FROM project_images'),
        users: await count('SELECT COUNT(*) AS n FROM users'),
      },
    };
    console.log(JSON.stringify(report, null, 2));
    const ok = report.integrity.length === 1 && report.integrity[0] === 'ok' && report.foreign_key_violations === 0;
    if (!ok) process.exitCode = 1;
  } finally {
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function cmdMaintenance(db: Db): Promise<void> {
  const summary = await runDailyMaintenance(db, { ...buildCliDeps(db), log: () => {} });
  printJson(summary);
}


function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.trunc(value);
}

async function cmdFeatured(db: NodeSqliteD1, args: ParsedArgs): Promise<void> {
  loadDevVars();
  const sub = args.positionals[1] ?? 'status';
  if (sub === 'status') {
    printJson(await featuredSyncOverview(db));
    return;
  }
  if (sub === 'sync') {
    const providerArg = flagString(args.flags, 'provider') ?? args.positionals[2] ?? 'all';
    const all = args.flags.all === true;
    const providerMap: Record<string, FeaturedProvider> = {
      monthly: FEATURED_MONTHLY_PROVIDER,
      articles: FEATURED_ARTICLES_PROVIDER,
      weekly_hot: FEATURED_ARTICLES_PROVIDER,
      explainer: FEATURED_EXPLAINER_PROVIDER,
    };
    const providers: FeaturedProvider[] = providerArg === 'all'
      ? [FEATURED_MONTHLY_PROVIDER, FEATURED_ARTICLES_PROVIDER, FEATURED_EXPLAINER_PROVIDER]
      : providerMap[providerArg]
        ? [providerMap[providerArg]!]
        : [];
    if (providers.length === 0) throw new Error('用法: featured sync [monthly|articles|explainer|all] [--all] [--volumes N] [--articles N] [--dirs N]');
    const options: FeaturedSyncOptions = {
      fetchImpl: globalThis.fetch.bind(globalThis),
      token: process.env.GITHUB_TOKEN ?? null,
      ignoreSchedule: true,
      maxVolumesPerRun: all ? 1000 : parsePositiveInt(flagString(args.flags, 'volumes'), 25),
      maxArticlesPerRun: all ? 1000 : parsePositiveInt(flagString(args.flags, 'articles'), 40),
      maxDirsPerRun: all ? 500 : parsePositiveInt(flagString(args.flags, 'dirs'), 15),
      log: (message) => console.log(message),
    };
    for (const provider of providers) {
      const summary = await runFeaturedProvider(db, provider, options, Date.now());
      printJson(summary);
    }
    return;
  }
  if (sub === 'hydrate') {
    if (args.flags.pause === true || args.flags.resume === true) {
      printJson(await setFeaturedHydrationPaused(db, args.flags.pause === true, Date.now()));
      return;
    }
    const github = buildEngineDeps(db, {
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      fetchImpl: globalThis.fetch.bind(globalThis),
    });
    const light = args.flags.light === true;
    const single = flagString(args.flags, 'full-name') ?? (args.positionals[2] && args.positionals[2].includes('/') ? args.positionals[2] : undefined);
    const targets: string[] = [];
    if (single) {
      targets.push(single);
    } else {
      const limit = args.flags.all === true ? 100000 : parsePositiveInt(flagString(args.flags, 'limit'), 20);
      const rows = await db
        .prepare(
          `SELECT fe.repo_full_name_lower AS lower, MAX(fe.repo_full_name) AS name
           FROM featured_entries fe JOIN featured_collections fc ON fc.id = fe.collection_id
           WHERE fe.repo_id IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM collection_tasks ct
               WHERE ct.task_type = 'FEATURED_HYDRATE' AND ct.target_key = fe.repo_full_name_lower AND ct.status IN ('pending', 'running', 'succeeded')
             )
           GROUP BY fe.repo_full_name_lower
           ORDER BY MAX(COALESCE(fc.published_at, 0)) DESC, MAX(COALESCE(fc.issue_number, 0)) DESC, fe.repo_full_name_lower ASC
           LIMIT ?`,
        )
        .bind(limit)
        .all<{ lower: string; name: string }>();
      targets.push(...rows.results.map((row) => row.name));
    }
    let hydrated = 0;
    let skipped = 0;
    let failed = 0;
    for (const fullName of targets) {
      try {
        const result = await hydrateFeaturedRepo(db, github, { fullName }, { light, log: (message) => console.log(message) }, Date.now());
        if (result.status === 'hydrated') {
          hydrated++;
          console.log(`hydrated ${result.full_name} repo=${result.repo_id} created=${result.created ? 'yes' : 'no'} readme=${result.readme_fetched ? 'yes' : 'no'}`);
        } else {
          skipped++;
          console.log(`skipped ${result.full_name} reason=${result.reason}`);
        }
      } catch (error) {
        failed++;
        console.log(`failed ${fullName}: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof GitHubError && (error.rateLimited || error.status === 403 || error.status === 429)) {
          console.log('GitHub 配额/限流触发，停止本次回填，稍后可继续执行。');
          break;
        }
      }
    }
    printJson({ targets: targets.length, hydrated, skipped, failed });
    return;
  }
  throw new Error('用法: featured status | featured sync [monthly|articles|explainer|all] | featured hydrate [--limit N] [--full-name owner/repo] [--light] [--pause|--resume]');
}

async function cmdServe(dbPath: string, args: ParsedArgs): Promise<void> {
  loadDevVars();
  const port = Math.max(1, Math.min(Math.trunc(Number(flagString(args.flags, 'port') ?? '8787') || 8787), 65535));
  const host = flagString(args.flags, 'host') ?? '127.0.0.1';
  const db = openDb(dbPath);
  const handler = createApiHandler({
    db: asDb(db),
    env: {
      APP_ENV: 'local',
      ENGINE_SECRET: process.env.ENGINE_SECRET,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      GITHUB_SEARCH_FALLBACK: process.env.GITHUB_SEARCH_FALLBACK,
      GITHUB_SEARCH_CACHE_TTL_SECONDS: process.env.GITHUB_SEARCH_CACHE_TTL_SECONDS,
      GITHUB_SEARCH_TIMEOUT_MS: process.env.GITHUB_SEARCH_TIMEOUT_MS,
      APP_UPDATE_REPO: process.env.APP_UPDATE_REPO,
      APP_UPDATE_CACHE_SECONDS: process.env.APP_UPDATE_CACHE_SECONDS,
    },
  });
  const server = createServer(async (req, res) => {
    try {
      const url = `http://${req.headers.host ?? `${host}:${port}`}${req.url ?? '/'}`;
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) for (const item of value) headers.append(key, item);
        else headers.set(key, value);
      }
      let body: Buffer | undefined;
      if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        body = Buffer.concat(chunks);
      }
      const request = new Request(url, { method: req.method ?? 'GET', headers, body: body && body.length > 0 ? body : undefined });
      const response = await handler(request);
      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));
      const buffer = Buffer.from(await response.arrayBuffer());
      res.end(buffer);
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { code: 'INTERNAL', message: error instanceof Error ? error.message : 'server error' } }));
    }
  });
  await new Promise<void>((resolveListen) => server.listen(port, host, resolveListen));
  console.log(`GitNote local API listening on http://${host}:${port} (db=${dbPath})`);
  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function printHelp(): void {
  console.log(`GitNote CLI

用法: node apps/cli/src/main.ts <command> [options]

命令:
  migrate                         应用 migrations/*.sql（幂等）
  seed-config                     写入分类/Topics/评分配置/发现源种子
  sources list                   列出发现源
  sources enable|disable <id>     启用/停用发现源
  sources interval <id> <min>     设置发现源间隔
  import <owner/repo...>          手动收录项目（入队 FETCH_REPO）
  discover [--source id] [--run] [--limit N]
                                  入队到期发现源任务；--run 立即执行
  tick [--limit N] [--discover]   执行采集与确定性内容提取任务队列
  review list [--status draft]    查看内容审核队列
  review approve <content_id>     通过内容并发布到信息流/搜索
  review reject <content_id>      拒绝内容并下架
  review takedown <owner/repo>    下架项目（移除信息流/搜索）
  repos [--limit N]               列出仓库与评分/内容状态
  tasks [--status pending]        列出任务队列
  metrics [--day YYYY-MM-DD]      查看每日指标摘要
  maintenance                     清理过期数据并输出指标
  featured status                 HelloGitHub 精选频道同步状态与最近日志
  featured sync [provider] [--all] [--volumes N] [--articles N] [--dirs N]
                                  同步 HelloGitHub 月刊/文章/讲解元数据（--all 全量历史）
  featured hydrate [--limit N] [--full-name owner/repo] [--light] [--pause|--resume]
                                  用 GitHub 官方数据回填精选项目实体与详情内容（支持暂停/恢复）
  backup [--out file.sqlite]      本地 SQLite VACUUM INTO 逻辑备份
  verify-restore <backup.sqlite>  复制到临时目录并校验完整性
  serve [--port 8787]             启动本地 API 服务
  help                            显示帮助

全局选项:
  --db <path>   SQLite 文件路径（默认 ${join(BACKEND_ROOT, '.data', 'gitnote.sqlite')}）

说明: GitHub Token 仅从环境变量或未提交的 .dev.vars/.env 读取；AI 功能由用户在客户端自行配置 API，不经 GitNote 服务端。`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const command = args.positionals[0] ?? 'help';
  const dbPath = flagString(args.flags, 'db') ?? join(BACKEND_ROOT, '.data', 'gitnote.sqlite');
  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }
  if (command === 'migrate') return cmdMigrate(dbPath);
  if (command === 'seed-config') return cmdSeedConfig(dbPath);
  if (command === 'backup') return cmdBackup(dbPath, args);
  if (command === 'verify-restore') {
    const backup = args.positionals[1];
    if (!backup) throw new Error('用法: verify-restore <backup.sqlite>');
    return cmdVerifyRestore(backup);
  }
  if (command === 'serve') return cmdServe(dbPath, args);

  const db = openDb(dbPath);
  try {
    switch (command) {
      case 'sources':
        return await cmdSources(db, args);
      case 'import':
        return await cmdImport(db, args.positionals.slice(1));
      case 'discover':
        return await cmdDiscover(db, args);
      case 'tick':
        return await cmdTick(db, args);
      case 'review':
        return await cmdReview(db, args);
      case 'metrics':
        return await cmdMetrics(db, args);
      case 'tasks':
        return await cmdTasks(db, args);
      case 'repos':
        return await cmdRepos(db, args);
      case 'maintenance':
        return await cmdMaintenance(db);
      case 'featured':
        return await cmdFeatured(db, args);
      default:
        printHelp();
        throw new Error(`未知命令: ${command}`);
    }
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
