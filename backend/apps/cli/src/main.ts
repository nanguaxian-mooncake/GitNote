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
import { SiliconFlowProvider } from '../../../packages/adapters/src/siliconflow.ts';
import { SILICONFLOW_TRANSLATE_MODEL } from '../../../packages/adapters/src/ai-policy.ts';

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
  const parts = [
    `GITHUB_TOKEN=${process.env.GITHUB_TOKEN ? 'set' : 'unset'}`,
    `SILICONFLOW_API_KEY=${process.env.SILICONFLOW_API_KEY ? 'set' : 'unset'}`,
    `DEEPSEEK_API_KEY=${process.env.DEEPSEEK_API_KEY ? 'set' : 'unset'}`,
    process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN ? 'WORKERS_AI=set' : 'WORKERS_AI=unset',
  ];
  console.log(`[env] ${parts.join(' ')} (AI 未配置时回退确定性模板内容)`);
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
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL,
    DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    WORKERS_AI_MODEL: process.env.WORKERS_AI_MODEL,
    AI_PROVIDER: process.env.AI_PROVIDER,
    AI_ENABLED: process.env.AI_ENABLED,
    AI_ALLOW_PAID_MODELS: process.env.AI_ALLOW_PAID_MODELS,
    AI_README_TRANSLATE_ENABLED: process.env.AI_README_TRANSLATE_ENABLED,
    AI_CONTENT_ENABLED: process.env.AI_CONTENT_ENABLED,
    AI_EMBEDDING_ENABLED: process.env.AI_EMBEDDING_ENABLED,
    AI_RERANK_ENABLED: process.env.AI_RERANK_ENABLED,
    AI_SIMILARITY_ENABLED: process.env.AI_SIMILARITY_ENABLED,
    SILICONFLOW_API_KEY: process.env.SILICONFLOW_API_KEY,
    SILICONFLOW_BASE_URL: process.env.SILICONFLOW_BASE_URL,
    SILICONFLOW_TRANSLATE_MODEL: process.env.SILICONFLOW_TRANSLATE_MODEL,
    SILICONFLOW_EMBED_MODEL: process.env.SILICONFLOW_EMBED_MODEL,
    SILICONFLOW_RERANK_MODEL: process.env.SILICONFLOW_RERANK_MODEL,
    SILICONFLOW_TIMEOUT_MS: process.env.SILICONFLOW_TIMEOUT_MS,
    SILICONFLOW_MAX_RETRIES: process.env.SILICONFLOW_MAX_RETRIES,
    AI_DAILY_MAX_REQUESTS: process.env.AI_DAILY_MAX_REQUESTS,
    AI_DAILY_MAX_TOKENS: process.env.AI_DAILY_MAX_TOKENS,
    AI_README_TRANSLATE_DAILY_REQUESTS: process.env.AI_README_TRANSLATE_DAILY_REQUESTS,
    AI_README_TRANSLATE_DAILY_TOKENS: process.env.AI_README_TRANSLATE_DAILY_TOKENS,
    AI_CONTENT_DAILY_REQUESTS: process.env.AI_CONTENT_DAILY_REQUESTS,
    AI_EMBEDDING_DAILY_REQUESTS: process.env.AI_EMBEDDING_DAILY_REQUESTS,
    AI_EMBEDDING_DAILY_TOKENS: process.env.AI_EMBEDDING_DAILY_TOKENS,
    AI_RERANK_DAILY_REQUESTS: process.env.AI_RERANK_DAILY_REQUESTS,
    AI_RERANK_DAILY_TOKENS: process.env.AI_RERANK_DAILY_TOKENS,
    AI_MAX_CONCURRENCY: process.env.AI_MAX_CONCURRENCY,
    AI_MAX_INPUT_CHARS: process.env.AI_MAX_INPUT_CHARS,
    AI_CIRCUIT_FAILURE_THRESHOLD: process.env.AI_CIRCUIT_FAILURE_THRESHOLD,
    AI_CIRCUIT_COOLDOWN_SECONDS: process.env.AI_CIRCUIT_COOLDOWN_SECONDS,
    AI_DAILY_BUDGET_MICROS: process.env.AI_DAILY_BUDGET_MICROS,
    AUTO_APPROVE_MIN_CONFIDENCE: process.env.AUTO_APPROVE_MIN_CONFIDENCE,
  });
}

async function cmdAiCheck(): Promise<void> {
  loadDevVars();
  logEnvSummary();
  if (!process.env.SILICONFLOW_API_KEY) {
    throw new Error(
      'SILICONFLOW_API_KEY 未配置。请在 backend/.dev.vars 或环境变量中设置（生产使用 wrangler secret put SILICONFLOW_API_KEY），不要把 Key 提交到仓库。',
    );
  }
  const modelId = process.env.SILICONFLOW_TRANSLATE_MODEL || SILICONFLOW_TRANSLATE_MODEL;
  const provider = new SiliconFlowProvider({
    apiKey: process.env.SILICONFLOW_API_KEY,
    modelId,
    baseUrl: process.env.SILICONFLOW_BASE_URL,
    timeoutMs: Number(process.env.SILICONFLOW_TIMEOUT_MS) || 15_000,
    maxRetries: 0,
  });
  const result = await provider.probe();
  printJson({ provider: 'siliconflow', model_id: modelId, ...result });
  if (!result.ok) process.exitCode = 1;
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
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL,
      DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      WORKERS_AI_MODEL: process.env.WORKERS_AI_MODEL,
      AI_PROVIDER: process.env.AI_PROVIDER,
      AI_ENABLED: process.env.AI_ENABLED,
      AI_ALLOW_PAID_MODELS: process.env.AI_ALLOW_PAID_MODELS,
      AI_README_TRANSLATE_ENABLED: process.env.AI_README_TRANSLATE_ENABLED,
      AI_CONTENT_ENABLED: process.env.AI_CONTENT_ENABLED,
      AI_EMBEDDING_ENABLED: process.env.AI_EMBEDDING_ENABLED,
      AI_RERANK_ENABLED: process.env.AI_RERANK_ENABLED,
      AI_SIMILARITY_ENABLED: process.env.AI_SIMILARITY_ENABLED,
      SILICONFLOW_API_KEY: process.env.SILICONFLOW_API_KEY,
      SILICONFLOW_BASE_URL: process.env.SILICONFLOW_BASE_URL,
      SILICONFLOW_TRANSLATE_MODEL: process.env.SILICONFLOW_TRANSLATE_MODEL,
      SILICONFLOW_EMBED_MODEL: process.env.SILICONFLOW_EMBED_MODEL,
      SILICONFLOW_RERANK_MODEL: process.env.SILICONFLOW_RERANK_MODEL,
      SILICONFLOW_TIMEOUT_MS: process.env.SILICONFLOW_TIMEOUT_MS,
      SILICONFLOW_MAX_RETRIES: process.env.SILICONFLOW_MAX_RETRIES,
      AI_DAILY_MAX_REQUESTS: process.env.AI_DAILY_MAX_REQUESTS,
      AI_DAILY_MAX_TOKENS: process.env.AI_DAILY_MAX_TOKENS,
      AI_README_TRANSLATE_DAILY_REQUESTS: process.env.AI_README_TRANSLATE_DAILY_REQUESTS,
      AI_README_TRANSLATE_DAILY_TOKENS: process.env.AI_README_TRANSLATE_DAILY_TOKENS,
      AI_CONTENT_DAILY_REQUESTS: process.env.AI_CONTENT_DAILY_REQUESTS,
      AI_EMBEDDING_DAILY_REQUESTS: process.env.AI_EMBEDDING_DAILY_REQUESTS,
      AI_EMBEDDING_DAILY_TOKENS: process.env.AI_EMBEDDING_DAILY_TOKENS,
      AI_RERANK_DAILY_REQUESTS: process.env.AI_RERANK_DAILY_REQUESTS,
      AI_RERANK_DAILY_TOKENS: process.env.AI_RERANK_DAILY_TOKENS,
      AI_MAX_CONCURRENCY: process.env.AI_MAX_CONCURRENCY,
      AI_MAX_INPUT_CHARS: process.env.AI_MAX_INPUT_CHARS,
      AI_CIRCUIT_FAILURE_THRESHOLD: process.env.AI_CIRCUIT_FAILURE_THRESHOLD,
      AI_CIRCUIT_COOLDOWN_SECONDS: process.env.AI_CIRCUIT_COOLDOWN_SECONDS,
      README_TRANSLATE_ENABLED: process.env.README_TRANSLATE_ENABLED,
      README_TRANSLATE_DAILY_LIMIT: process.env.README_TRANSLATE_DAILY_LIMIT,
      README_TRANSLATE_MAX_CHARS: process.env.README_TRANSLATE_MAX_CHARS,
      README_TRANSLATE_CHUNKS: process.env.README_TRANSLATE_CHUNKS,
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
  tick [--limit N] [--discover]   执行采集/AI 任务队列
  review list [--status draft]    查看内容审核队列
  review approve <content_id>     通过内容并发布到信息流/搜索
  review reject <content_id>      拒绝内容并下架
  review takedown <owner/repo>    下架项目（移除信息流/搜索）
  repos [--limit N]               列出仓库与评分/内容状态
  tasks [--status pending]        列出任务队列
  metrics [--day YYYY-MM-DD]      查看每日指标摘要
  maintenance                     清理过期数据并输出指标
  ai-check                        使用真实 SiliconFlow Key 做服务可用性检测
  backup [--out file.sqlite]      本地 SQLite VACUUM INTO 逻辑备份
  verify-restore <backup.sqlite>  复制到临时目录并校验完整性
  serve [--port 8787]             启动本地 API 服务
  help                            显示帮助

全局选项:
  --db <path>   SQLite 文件路径（默认 ${join(BACKEND_ROOT, '.data', 'gitnote.sqlite')}）

说明: AI Key / GitHub Token 仅从环境变量或未提交的 .dev.vars/.env 读取。`);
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
  if (command === 'ai-check') return cmdAiCheck();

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
