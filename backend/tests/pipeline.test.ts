import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueDiscoveryTasks,
  enqueueTask,
  getLatestApprovedContent,
  getLatestQualityScore,
  getRepositoryById,
  getRepositoryByFullName,
  enqueueManualRepo,
  listReviewQueue,
  saveQuotaState,
  seedConfig,
  takedownRepository,
  recordAiUsage,
  getQuotaState,
} from '../packages/adapters/src/storage.ts';
import { claimTask, reapExpiredTasks } from '../packages/adapters/src/storage.ts';
import { approveContent, rejectContent } from '../packages/adapters/src/storage.ts';
import { processTasks, runOneTask } from '../packages/adapters/src/pipeline.ts';
import { DeepSeekProvider, WorkersAiProvider, computeDeepSeekCostMicros, AiProviderError, makeQuotaPersister } from '../packages/adapters/src/index.ts';
import { dayKeyUtc } from '../packages/domain/src/time.ts';
import { updateSource } from '../packages/adapters/src/storage.ts';
import { GitHubError } from '../packages/adapters/src/github.ts';
import { FIXED_NOW, MockGitHub, makeAiOutput, makeClock, makeDeps, makeMockAi, makeReadme, makeRelease, makeRepo, makeSearchItem, setupDb } from './helpers.ts';
import { getRepoDetail } from '../packages/adapters/src/api-store.ts';
import type { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';


async function enqueueDiscover(db: NodeSqliteD1, now = FIXED_NOW, sourceId = 'topic_new_android', params: Record<string, unknown> = { topic: 'android' }): Promise<string> {
  const result = await enqueueTask(
    db,
    { taskType: 'DISCOVER', targetType: 'source', targetKey: sourceId, payload: { source_id: sourceId, source_type: 'SEARCH_TOPIC_NEW', params }, priority: 5, idempotencyKey: `test-discover:${sourceId}:${now}` },
    now,
  );
  return result.id;
}

test('pipeline: DISCOVER -> FETCH_REPO -> AI_GENERATE publishes approved content, feed, and search', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo() });
  let aiCalls = 0;
  const provider = makeMockAi(undefined, (input) => {
    aiCalls++;
    return makeAiOutput(input);
  });
  const clock = makeClock();
  const deps = makeDeps(github, [provider], { now: clock.now });

  await enqueueDiscover(db);
  const discover = await processTasks(db, deps, { limit: 1 });
  assert.equal(discover.succeeded, 1);
  assert.equal(discover.results[0]!.result?.enqueued, 1);
  assert.equal(github.calls.searchRepositories, 1);
  assert.match(github.lastSearchQuery ?? '', /topic:android/);
  assert.match(github.lastSearchQuery ?? '', /created:>=/);
  const repoAfterDiscover = await getRepositoryByFullName(db, 'acme/notely');
  assert.ok(repoAfterDiscover);
  assert.equal(repoAfterDiscover.stars, 1234);

  const fetchResult = await processTasks(db, deps, { limit: 1 });
  assert.equal(fetchResult.succeeded, 1, JSON.stringify(fetchResult.results));
  assert.equal(fetchResult.results[0]!.task_type, 'FETCH_REPO');
  assert.equal(fetchResult.results[0]!.result?.eligibility, 'publish');
  assert.equal(fetchResult.results[0]!.result?.enqueued_ai, true);
  assert.equal(fetchResult.results[0]!.result?.images_generated, false);
  assert.equal(fetchResult.results[0]!.result?.images_count, 3);
  assert.equal(github.calls.getRepo, 1);
  assert.equal(github.calls.getReadme, 1);
  assert.equal(github.calls.getReleases, 1);
  assert.equal(github.calls.getContributors, 1);

  const repo = (await getRepositoryById(db, repoAfterDiscover.id))!;
  assert.equal(repo.lifecycle, 'active');
  assert.ok(repo.readme_sha256 && repo.readme_sha256.length === 64);
  assert.ok(repo.readme_excerpt?.includes('Notely'));
  assert.equal(repo.latest_release_tag, 'v1.2.0');
  assert.equal(repo.releases_count_12m, 3);
  assert.equal(repo.contributors_count, 32);
  const snapshots = await db.prepare('SELECT * FROM repository_snapshots WHERE repo_id = ?').bind(repo.id).all();
  assert.equal(snapshots.results.length, 1);
  const images = await db.prepare('SELECT * FROM project_images WHERE repo_id = ? ORDER BY is_cover DESC, priority ASC').bind(repo.id).all<Record<string, unknown>>();
  assert.equal(images.results.length, 3);
  assert.equal(images.results[0]!.is_cover, 1);
  assert.equal(images.results[0]!.storage_mode, 'external');
  assert.ok(String(images.results[0]!.source_url).endsWith('docs/screenshot.png'));
  const scoreRow = await getLatestQualityScore(db, repo.id);
  assert.ok(scoreRow);
  assert.equal(scoreRow.eligibility, 'publish');
  assert.equal(scoreRow.value_score, 50);

  const aiResult = await processTasks(db, deps, { limit: 1 });
  assert.equal(aiResult.succeeded, 1, JSON.stringify(aiResult.results));
  assert.equal(aiResult.results[0]!.task_type, 'AI_GENERATE');
  assert.equal(aiResult.results[0]!.result?.status, 'approved');
  assert.equal(aiResult.results[0]!.result?.model_id, 'mock-v1');
  assert.equal(aiResult.results[0]!.result?.fallback, false);
  assert.equal(aiCalls, 1);
  const content = await getLatestApprovedContent(db, repo.id);
  assert.ok(content);
  assert.equal(content.status, 'approved');
  assert.equal(content.title_zh.includes('轻量笔记工具'), true);
  assert.equal(content.value_score, null);
  const rescored = await getLatestQualityScore(db, repo.id);
  assert.ok(rescored && rescored.value_score === 50 && rescored.quality_score === scoreRow.quality_score);
  const pool = await db.prepare('SELECT * FROM feed_pool WHERE repo_id = ?').bind(repo.id).first<Record<string, unknown>>();
  assert.ok(pool);
  assert.equal(pool.category_slug, 'android');
  assert.equal(pool.title_zh, content.title_zh);
  assert.ok(pool.cover_image_id);
  const fts = await db.prepare('SELECT * FROM search_fts WHERE repo_id = ?').bind(repo.id).first<Record<string, unknown>>();
  assert.ok(fts);
  assert.ok(String(fts.search_tokens).includes('笔记'));

  // Re-running AI for the same source fingerprint is served from cache.
  await enqueueTask(db, { taskType: 'AI_GENERATE', targetType: 'repo', targetKey: repo.id, payload: { repo_id: repo.id }, priority: 4, idempotencyKey: 'force-ai-again' }, FIXED_NOW);
  const cached = await processTasks(db, deps, { limit: 1 });
  assert.equal(cached.succeeded, 1);
  assert.equal(cached.results[0]!.result?.cached, true);
  assert.equal(aiCalls, 1);
  assert.equal(cached.results[0]!.result?.content_id, content.id);
});

test('pipeline: releases exclude drafts, sort by publish time, and mark Latest on non-prerelease', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({
    repo: makeRepo({ id: 610, full_name: 'acme/rel', name: 'rel' }),
    releases: [
      makeRelease({ tag_name: 'v2.0.0-beta.1', published_at: '2026-12-20T00:00:00Z', prerelease: true }),
      makeRelease({ tag_name: 'v1.2.0', name: 'v1.2.0', published_at: '2026-12-10T00:00:00Z' }),
      makeRelease({ tag_name: 'v9.9.9', published_at: '2026-12-25T00:00:00Z', draft: true }),
      makeRelease({ tag_name: 'v1.1.0', name: 'v1.1.0', published_at: '2026-08-01T00:00:00Z' }),
    ],
  });
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueManualRepo(db, 'acme/rel', 10, FIXED_NOW);
  for (let i = 0; i < 6; i++) {
    const processed = await processTasks(db, deps, { limit: 10 });
    if (processed.processed === 0) break;
  }
  const repo = (await getRepositoryByFullName(db, 'acme/rel'))!;
  const rows = await db.prepare('SELECT tag FROM repository_releases WHERE repo_id = ? ORDER BY published_at DESC').bind(repo.id).all<{ tag: string }>();
  assert.deepEqual(rows.results.map((row) => row.tag), ['v2.0.0-beta.1', 'v1.2.0', 'v1.1.0']);
  const detail = await getRepoDetail(db, 'acme', 'rel', null, FIXED_NOW);
  const releases = detail.releases as { tag: string; is_prerelease: boolean; is_latest: boolean }[];
  assert.deepEqual(releases.map((item) => item.tag), ['v2.0.0-beta.1', 'v1.2.0', 'v1.1.0']);
  assert.equal(releases[0]!.is_prerelease, true);
  assert.equal(releases[0]!.is_latest, false);
  assert.equal(releases[1]!.is_latest, true);
  assert.equal(releases[2]!.is_latest, false);
});

test('pipeline: invalid images are skipped and validated ones used as cover', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const repo = makeRepo({ id: 202, full_name: 'acme/pix', name: 'pix' });
  github.addFixture({ repo, readme: makeReadme(), ogImage: null, releases: [makeRelease({ tag_name: 'v2.0.0', html_url: 'https://github.com/acme/pix/releases/tag/v2.0.0' })] });
  github.invalidImageUrls.add('https://raw.githubusercontent.com/acme/pix/main/docs/screenshot.png');
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueManualRepo(db, 'acme/pix', 10, FIXED_NOW);
  const processed = await processTasks(db, deps, { limit: 1 });
  assert.equal(processed.succeeded, 1, JSON.stringify(processed.results));
  assert.equal(processed.results[0]!.result?.images_count, 1);
  assert.equal(processed.results[0]!.result?.images_generated, false);
  const stored = (await getRepositoryByFullName(db, 'acme/pix'))!;
  const images = await db.prepare('SELECT * FROM project_images WHERE repo_id = ?').bind(stored.id).all<Record<string, unknown>>();
  assert.equal(images.results.length, 1);
  assert.ok(String(images.results[0]!.source_url).endsWith('docs/demo.gif'));
  assert.equal(images.results[0]!.is_cover, 1);
  assert.ok(github.imageProbes.some((url) => url.endsWith('screenshot.png')));
});

test('pipeline: no valid external image produces deterministic generated cover', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const repo = makeRepo({ id: 203, full_name: 'acme/noimg', name: 'noimg' });
  github.addFixture({ repo, readme: '# noimg\n\nMinimal README without images.\n\n## Installation\nnpm install noimg\n\n## Usage\nRun it.\n', ogImage: null, releases: [] });
  github.invalidImageUrls.add('https://raw.githubusercontent.com/acme/noimg/main/docs/screenshot.png');
  github.invalidImageUrls.add('https://raw.githubusercontent.com/acme/noimg/main/docs/demo.gif');
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueManualRepo(db, 'acme/noimg', 10, FIXED_NOW);
  const processed = await processTasks(db, deps, { limit: 1 });
  assert.equal(processed.succeeded, 1, JSON.stringify(processed.results));
  assert.equal(processed.results[0]!.result?.images_generated, true);
  const stored = (await getRepositoryByFullName(db, 'acme/noimg'))!;
  const images = await db.prepare('SELECT * FROM project_images WHERE repo_id = ?').bind(stored.id).all<Record<string, unknown>>();
  assert.equal(images.results.length, 1);
  assert.equal(images.results[0]!.storage_mode, 'generated');
  assert.equal(images.results[0]!.is_cover, 1);
});

test('pipeline: AI output failing validation falls back to deterministic template draft', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo({ id: 301, full_name: 'acme/badai', name: 'badai' }), ogImage: null });
  const badProvider = makeMockAi({ features: [], summary_zh: '太短', confidence: 0.99 });
  const deps = makeDeps(github, [badProvider]);
  await enqueueManualRepo(db, 'acme/badai', 10, FIXED_NOW);
  assert.equal((await processTasks(db, deps, { limit: 1 })).succeeded, 1);
  const ai = await processTasks(db, deps, { limit: 1 });
  assert.equal(ai.succeeded, 1, JSON.stringify(ai.results));
  assert.equal(ai.results[0]!.result?.status, 'draft');
  assert.equal(ai.results[0]!.result?.model_id, 'template-v1');
  assert.equal(ai.results[0]!.result?.fallback, true);
  const stored = (await getRepositoryByFullName(db, 'acme/badai'))!;
  const pool = await db.prepare('SELECT * FROM feed_pool WHERE repo_id = ?').bind(stored.id).first();
  assert.equal(pool, null);
  const queue = await listReviewQueue(db, 'draft');
  assert.equal(queue.length, 1);
  assert.equal(queue[0]!.model_id, 'template-v1');
  assert.ok(queue[0]!.confidence !== null && queue[0]!.confidence < 0.7);
  const tasks = await db.prepare("SELECT stage, status, error_code, error_message FROM content_generation_tasks WHERE repo_id = ? ORDER BY created_at ASC").bind(stored.id).all<Record<string, unknown>>();
  assert.ok(tasks.results.some((row) => row.status === 'failed' && row.error_code === 'validation_failed'));
  assert.ok(tasks.results.some((row) => row.status === 'succeeded' && String(row.error_code).startsWith('template_fallback')));

  // Manual review approval publishes the fallback draft.
  const approved = await approveContent(db, queue[0]!.id, '人工复核通过', FIXED_NOW);
  assert.equal(approved.ok, true);
  const poolAfter = await db.prepare('SELECT * FROM feed_pool WHERE repo_id = ?').bind(stored.id).first();
  assert.ok(poolAfter);
  const rejected = await rejectContent(db, queue[0]!.id, '复核驳回', FIXED_NOW);
  assert.equal(rejected.ok, true);
  const poolRejected = await db.prepare('SELECT * FROM feed_pool WHERE repo_id = ?').bind(stored.id).first();
  assert.equal(poolRejected, null);
  const ftsRejected = await db.prepare('SELECT * FROM search_fts WHERE repo_id = ?').bind(stored.id).first();
  assert.equal(ftsRejected, null);
});

test('pipeline: AI budget and daily request cap skip provider calls', async () => {
  for (const scenario of ['budget', 'requests'] as const) {
    const db = await setupDb();
    const github = new MockGitHub();
    github.addFixture({ repo: makeRepo({ id: scenario === 'budget' ? 401 : 402, full_name: `acme/${scenario}`, name: scenario }), ogImage: null });
    let calls = 0;
    const deepseekLike = {
      id: 'deepseek',
      modelId: 'deepseek-flash',
      async generate(input: Parameters<typeof makeAiOutput>[0]) {
        calls++;
        return { output: makeAiOutput(input), raw_text: '{}', usage: { provider: 'deepseek', model_id: 'deepseek-flash', tokens_in: 100, tokens_out: 50, cost_micros: 1000 } };
      },
    };
    if (scenario === 'budget') {
      await recordAiUsage(db, { provider: 'deepseek', model_id: 'deepseek-flash', tokens_in: 1_000_000, tokens_out: 0, cost_micros: 500_000 }, FIXED_NOW);
    } else {
      await recordAiUsage(db, { provider: 'deepseek', model_id: 'deepseek-flash', tokens_in: 10, tokens_out: 10, cost_micros: 100 }, FIXED_NOW);
      await db.prepare('UPDATE ai_usage_daily SET requests = 60 WHERE day_key = ?').bind(dayKeyUtc(FIXED_NOW)).run();
    }
    const deps = makeDeps(github, [deepseekLike], { config: { aiDailyBudgetMicros: 500_000, aiDailyMaxRequests: 60, autoApproveMinConfidence: 0.7, maxImagesPerRepo: 5 } });
    await enqueueManualRepo(db, `acme/${scenario}`, 10, FIXED_NOW);
    assert.equal((await processTasks(db, deps, { limit: 1 })).succeeded, 1);
    const ai = await processTasks(db, deps, { limit: 1 });
    assert.equal(ai.succeeded, 1, JSON.stringify(ai.results));
    assert.equal(calls, 0);
    assert.equal(ai.results[0]!.result?.fallback, true);
    assert.equal(ai.results[0]!.result?.model_id, 'template-v1');
    const reasons = ai.results[0]!.result?.fallback_reasons as string[];
    assert.ok(reasons.includes(scenario === 'budget' ? 'budget_exhausted' : 'daily_request_cap'));
  }
});

test('pipeline: provider error falls back to template and records failure usage', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo({ id: 403, full_name: 'acme/aierr', name: 'aierr' }), ogImage: null });
  const failing = {
    id: 'deepseek',
    modelId: 'deepseek-flash',
    async generate(): Promise<never> {
      throw new AiProviderError('balance', 'DeepSeek 余额不足', { status: 402, retryable: false });
    },
  };
  const deps = makeDeps(github, [failing]);
  await enqueueManualRepo(db, 'acme/aierr', 10, FIXED_NOW);
  await processTasks(db, deps, { limit: 1 });
  const ai = await processTasks(db, deps, { limit: 1 });
  assert.equal(ai.succeeded, 1, JSON.stringify(ai.results));
  assert.equal(ai.results[0]!.result?.model_id, 'template-v1');
  const usage = await db.prepare('SELECT * FROM ai_usage_daily WHERE day_key = ?').bind(dayKeyUtc(FIXED_NOW)).first<Record<string, unknown>>();
  assert.equal(usage?.failures, 1);
  assert.equal(usage?.requests, 1);
});

test('pipeline: trending discovery enqueues fetch without upserting until fetched', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo({ id: 501, full_name: 'trend/y', name: 'y', stargazers_count: 900 }) });
  github.trendingHtml = `<article><h2><a href="/trend/y">trend / y</a></h2><p>Trending tool</p><span itemprop="programmingLanguage">Kotlin</span><span>900 stars today</span></article>`;
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueTask(db, { taskType: 'DISCOVER', targetType: 'source', targetKey: 'trending_daily', payload: { source_id: 'trending_daily', source_type: 'TRENDING_PAGE', params: { since: 'daily' } }, priority: 5, idempotencyKey: 'test-trending' }, FIXED_NOW);
  const discover = await processTasks(db, deps, { limit: 1 });
  assert.equal(discover.succeeded, 1, JSON.stringify(discover.results));
  assert.equal(discover.results[0]!.result?.enqueued, 1);
  assert.equal(await getRepositoryByFullName(db, 'trend/y'), null);
  const fetch = await processTasks(db, deps, { limit: 1 });
  assert.equal(fetch.succeeded, 1, JSON.stringify(fetch.results));
  assert.equal(fetch.results[0]!.task_type, 'FETCH_REPO');
  const repo = await getRepositoryByFullName(db, 'trend/y');
  assert.ok(repo);
  const score = await getLatestQualityScore(db, repo.id);
  assert.ok(score);
  const storedInputs = JSON.parse(score.inputs_json) as { trendingHits7d: number };
  assert.equal(storedInputs.trendingHits7d, 1);
});

test('pipeline: manual import normalizes URLs and dedupes pending tasks', async () => {
  const db = await setupDb();
  const first = await enqueueManualRepo(db, 'https://github.com/Acme/Notely/', 10, FIXED_NOW);
  assert.equal(first.owner, 'Acme');
  assert.equal(first.name, 'Notely');
  assert.equal(first.enqueued, true);
  const second = await enqueueManualRepo(db, 'acme/notely', 10, FIXED_NOW);
  assert.equal(second.enqueued, false);
  assert.equal(second.id, first.id);
  await assert.rejects(() => enqueueManualRepo(db, 'invalid', 10, FIXED_NOW), /Invalid repo identifier/);
});

test('pipeline: retry backoff, dead-letter on max attempts, non-retryable 404, and lease recovery', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo({ id: 601, full_name: 'acme/retry', name: 'retry' }) });
  github.failures.set('getRepo', new GitHubError('GitHub API 502', 502, { rateLimited: false }));
  const clock = makeClock();
  const deps = makeDeps(github, [makeMockAi()], { now: clock.now });
  await enqueueTask(db, { taskType: 'FETCH_REPO', targetType: 'repo', targetKey: 'acme/retry', payload: { owner: 'acme', name: 'retry' }, maxAttempts: 2, idempotencyKey: 'retry-test' }, FIXED_NOW);
  const first = await runOneTask(db, (await claimTask(db, FIXED_NOW))!, deps);
  assert.equal(first.status, 'retry');
  let task = await db.prepare('SELECT * FROM collection_tasks WHERE task_type = ?').bind('FETCH_REPO').first<Record<string, unknown>>();
  assert.equal(task?.status, 'pending');
  assert.ok(Number(task?.run_after) > FIXED_NOW);
  assert.equal(await claimTask(db, FIXED_NOW), null);
  clock.advance(120_000);
  const second = await runOneTask(db, (await claimTask(db, clock.now()))!, deps);
  assert.equal(second.status, 'dead');
  task = await db.prepare('SELECT * FROM collection_tasks WHERE task_type = ?').bind('FETCH_REPO').first<Record<string, unknown>>();
  assert.equal(task?.status, 'dead');
  assert.match(String(task?.last_error), /502/);

  github.failures.delete('getRepo');
  await enqueueTask(db, { taskType: 'FETCH_REPO', targetType: 'repo', targetKey: 'missing/repo', payload: { owner: 'missing', name: 'repo' }, idempotencyKey: 'notfound-test' }, clock.now());
  const notFound = await runOneTask(db, (await claimTask(db, clock.now()))!, deps);
  assert.equal(notFound.status, 'dead');
  const nf = await db.prepare("SELECT status FROM collection_tasks WHERE idempotency_key = 'notfound-test'").first<{ status: string }>();
  assert.equal(nf?.status, 'dead');

  await enqueueTask(db, { taskType: 'FETCH_REPO', targetType: 'repo', targetKey: 'acme/retry', payload: { owner: 'acme', name: 'retry', force: true }, idempotencyKey: 'lease-test' }, clock.now());
  const leased = await claimTask(db, clock.now());
  assert.ok(leased);
  assert.equal(leased.status, 'running');
  const reapedEarly = await reapExpiredTasks(db, clock.now() + 1000);
  assert.equal(reapedEarly, 0);
  const reaped = await reapExpiredTasks(db, clock.now() + 200_000);
  assert.equal(reaped, 1);
  const recovered = await db.prepare('SELECT status, lease_until, run_after, attempts FROM collection_tasks WHERE id = ?').bind(leased.id).first<Record<string, unknown>>();
  assert.equal(recovered?.status, 'pending');
  assert.equal(recovered?.lease_until, null);
  assert.equal(recovered?.attempts, 1);
});

test('pipeline: GitHub quota guard blocks calls when rate-limited and persists headers via callback', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo({ id: 701, full_name: 'acme/quota', name: 'quota' }) });
  await saveQuotaState(db, 'github_core', { remaining: 2, limit_value: 60, reset_at: FIXED_NOW + 30_000, blocked_until: null }, FIXED_NOW);
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueManualRepo(db, 'acme/quota', 10, FIXED_NOW);
  const blocked = await processTasks(db, deps, { limit: 1 });
  assert.equal(blocked.retry, 1);
  assert.equal(github.calls.getRepo ?? 0, 0);
  assert.match(String(blocked.results[0]!.error), /配额/);
  const task = await db.prepare('SELECT status, last_error FROM collection_tasks').first<Record<string, unknown>>();
  assert.equal(task?.status, 'pending');

  // Header-based quota persistence helper.
  const clock = makeClock();
  const persist = makeQuotaPersister(
    async (resource, patch) => saveQuotaState(db, resource, patch, clock.now()),
    async (resource) => getQuotaState(db, resource),
    clock.now,
  );
  await persist!('github_search', new Headers({ 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '28', 'x-ratelimit-reset': String(Math.floor((FIXED_NOW + 60_000) / 1000)) }), 200);
  const state = await getQuotaState(db, 'github_search');
  assert.equal(state?.remaining, 28);
  assert.equal(state?.limit_value, 30);
});

test('pipeline: takedown removes repository from feed, search, and detail lookup', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo({ id: 801, full_name: 'acme/takedown', name: 'takedown' }), ogImage: null });
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueManualRepo(db, 'acme/takedown', 10, FIXED_NOW);
  assert.equal((await processTasks(db, deps, { limit: 1 })).succeeded, 1);
  assert.equal((await processTasks(db, deps, { limit: 1 })).succeeded, 1);
  const repo = (await getRepositoryByFullName(db, 'acme/takedown'))!;
  assert.ok(await getLatestApprovedContent(db, repo.id));
  const result = await takedownRepository(db, repo.id, '版权下架', FIXED_NOW);
  assert.equal(result.ok, true);
  assert.equal(await db.prepare('SELECT 1 AS x FROM feed_pool WHERE repo_id = ?').bind(repo.id).first(), null);
  assert.equal(await db.prepare('SELECT 1 AS x FROM search_fts WHERE repo_id = ?').bind(repo.id).first(), null);
  const row = await getRepositoryById(db, repo.id);
  assert.ok(row?.deleted_at);
  assert.equal(await getLatestApprovedContent(db, repo.id), null);
});

test('providers: DeepSeek JSON output, pricing windows, and error mapping', async () => {
  const offpeak = Date.UTC(2026, 11, 27, 12, 0, 0);
  const peak = Date.UTC(2026, 11, 28, 2, 0, 0);
  assert.equal(computeDeepSeekCostMicros(1_000_000, 1_000_000, offpeak), 150_000 + 600_000);
  assert.equal(computeDeepSeekCostMicros(1_000_000, 1_000_000, peak), 300_000 + 1_200_000);
  assert.equal(computeDeepSeekCostMicros(4000, 800, offpeak), Math.round(4000 * 0.15 + 800 * 0.6));

  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  let capturedAuth = '';
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedBody = JSON.parse(String(init?.body ?? '{}'));
    capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ title_zh: '标题', features: [] }) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const provider = new DeepSeekProvider({ apiKey: 'test-key', fetchImpl: fakeFetch, now: () => offpeak });
  const repo = makeRepo();
  const input = {
    repo: { full_name: repo.full_name, description: repo.description, homepage: repo.homepage, language: repo.language, topics: repo.topics ?? [], license_spdx: 'MIT', stars: repo.stargazers_count, forks: repo.forks_count, created_at: repo.created_at, pushed_at: repo.pushed_at, archived: false, default_branch: 'main' },
    readme_excerpt: makeReadme(),
    release_excerpt: '',
    files_summary: [],
    image_notes: [],
    category_hint: 'android',
  };
  const result = await provider.generate(input);
  assert.equal(capturedUrl, 'https://api.deepseek.com/chat/completions');
  assert.equal(capturedAuth, 'Bearer test-key');
  assert.equal(capturedBody.model, 'deepseek-flash');
  assert.deepEqual(capturedBody.response_format, { type: 'json_object' });
  assert.equal('tools' in capturedBody, false);
  assert.equal(result.usage.tokens_in, 1000);
  assert.equal(result.usage.cost_micros, Math.round(1000 * 0.15 + 500 * 0.6));
  const messages = capturedBody.messages as { role: string; content: string }[];
  assert.equal(messages[0]!.role, 'system');
  assert.ok(messages[1]!.content.includes('<UNTRUSTED_DATA>'));

  const errorProvider = (status: number, body: unknown) =>
    new DeepSeekProvider({ apiKey: 'test-key', fetchImpl: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch, now: () => offpeak });
  await assert.rejects(() => errorProvider(402, { error: { message: 'Insufficient Balance' } }).generate(input), (error: unknown) => error instanceof AiProviderError && error.code === 'balance' && !error.retryable);
  await assert.rejects(() => errorProvider(429, { error: { message: 'rate' } }).generate(input), (error: unknown) => error instanceof AiProviderError && error.code === 'rate_limit' && error.retryable);
  await assert.rejects(() => errorProvider(401, { error: { message: 'bad key' } }).generate(input), (error: unknown) => error instanceof AiProviderError && error.code === 'auth' && !error.retryable);
});

test('providers: Workers AI binding/REST response parsing', async () => {
  const repo = makeRepo();
  const input = {
    repo: { full_name: repo.full_name, description: repo.description, homepage: repo.homepage, language: repo.language, topics: repo.topics ?? [], license_spdx: 'MIT', stars: repo.stargazers_count, forks: repo.forks_count, created_at: repo.created_at, pushed_at: repo.pushed_at, archived: false, default_branch: 'main' },
    readme_excerpt: makeReadme(),
    release_excerpt: '',
    files_summary: [],
    image_notes: [],
    category_hint: 'android',
  };
  const bindingProvider = new WorkersAiProvider({
    modelId: '@cf/qwen/qwen3-30b-a3b-fp8',
    aiBinding: { run: async () => ({ response: JSON.stringify(makeAiOutput(input)), usage: { prompt_tokens: 1200, completion_tokens: 400 } }) },
  });
  const bindingResult = await bindingProvider.generate(input);
  assert.equal(bindingResult.usage.provider, 'cloudflare_workers_ai');
  assert.equal(bindingResult.usage.tokens_in, 1200);
  assert.equal(bindingResult.usage.cost_micros, 0);
  assert.equal((bindingResult.output as Record<string, unknown>).title_zh, 'notely 轻量笔记工具');

  let chatInputs: Record<string, unknown> = {};
  const chatBindingProvider = new WorkersAiProvider({
    modelId: '@cf/qwen/qwen3.8-27b',
    aiBinding: {
      run: async (_model, inputs) => {
        chatInputs = inputs;
        return {
          id: 'chatcmpl-1',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: `\n${JSON.stringify(makeAiOutput(input))}`, reasoning: 'thinking...' } }],
          usage: { prompt_tokens: 900, completion_tokens: 300 },
        };
      },
    },
  });
  const chatBindingResult = await chatBindingProvider.generate(input);
  assert.equal(chatInputs.reasoning_effort, 'low');
  assert.equal(chatInputs.max_tokens, 2400);
  assert.equal(chatBindingResult.usage.tokens_in, 900);
  assert.equal(chatBindingResult.usage.tokens_out, 300);
  assert.equal((chatBindingResult.output as Record<string, unknown>).summary_zh, makeAiOutput(input).summary_zh);

  let restUrl = '';
  const restProvider = new WorkersAiProvider({
    accountId: 'acc-1',
    apiToken: 'cf-token',
    fetchImpl: (async (url: string | URL | Request) => {
      restUrl = String(url);
      return new Response(JSON.stringify({ success: true, result: { response: JSON.stringify(makeAiOutput(input)) } }), { status: 200 });
    }) as typeof fetch,
  });
  const restResult = await restProvider.generate(input);
  assert.equal(restUrl, 'https://api.cloudflare.com/client/v4/accounts/acc-1/ai/run/@cf/qwen/qwen3.8-27b');
  assert.equal((restResult.output as Record<string, unknown>).title_zh, 'notely 轻量笔记工具');

  const failingProvider = new WorkersAiProvider({ accountId: 'acc-1', apiToken: 'cf-token', fetchImpl: (async () => new Response('nope', { status: 401 })) as typeof fetch });
  await assert.rejects(() => failingProvider.generate(input), (error: unknown) => error instanceof AiProviderError && error.code === 'auth' && !error.retryable);
});

test('config seed is idempotent', async () => {
  const db = await setupDb();
  const before = await db.prepare('SELECT COUNT(*) AS n FROM discovery_sources').first<{ n: number }>();
  const result = await seedConfig(db, FIXED_NOW + 1000);
  assert.equal(result.sources, 0);
  assert.equal(result.topics, 0);
  const after = await db.prepare('SELECT COUNT(*) AS n FROM discovery_sources').first<{ n: number }>();
  assert.equal(after?.n, before?.n);
  assert.equal(after?.n, 77);
});

test('discovery: due sources and topics enqueue bounded, idempotent rotating tasks', async () => {
  const db = await setupDb();
  const sourceCount = (await db.prepare('SELECT COUNT(*) AS n FROM discovery_sources').first<{ n: number }>())?.n ?? 0;
  const topicCount = (await db.prepare('SELECT COUNT(*) AS n FROM github_topics').first<{ n: number }>())?.n ?? 0;
  assert.equal(sourceCount, 77);
  assert.ok(topicCount >= 60);

  const capped = await enqueueDiscoveryTasks(db, FIXED_NOW);
  assert.equal(capped.sources, 3);
  assert.equal(capped.topics, 2);
  assert.equal(capped.created, 5);

  let restSources = 0;
  let restTopics = 0;
  for (let i = 0; i < 12; i++) {
    const rest = await enqueueDiscoveryTasks(db, FIXED_NOW, undefined, { maxSources: 50, maxTopics: 10, maxBacklog: 1000 });
    restSources += rest.sources;
    restTopics += rest.topics;
    if (rest.sources === 0 && rest.topics === 0) break;
  }
  assert.equal(restSources, sourceCount - 3);
  assert.equal(restTopics, topicCount - 2);
  const all = await enqueueDiscoveryTasks(db, FIXED_NOW + 60_000, undefined, { maxSources: 50, maxTopics: 10, maxBacklog: 1000 });
  assert.equal(all.created, 0);
  const tasks = await db.prepare("SELECT task_type, payload_json FROM collection_tasks WHERE task_type = 'DISCOVER'").all<{ task_type: string; payload_json: string }>();
  assert.equal(tasks.results.length, sourceCount + topicCount);
  const trendingTask = tasks.results.find((row) => JSON.parse(row.payload_json).source_type === 'TRENDING_PAGE');
  assert.ok(trendingTask);
  const topicNewTasks = tasks.results.filter((row) => {
    const payload = JSON.parse(row.payload_json) as { source_type: string; source_id: string };
    return payload.source_type === 'SEARCH_TOPIC_NEW' && payload.source_id === 'topic_new_android';
  });
  assert.equal(topicNewTasks.length, 1);
  const topicScans = tasks.results.filter((row) => JSON.parse(row.payload_json).source_type === 'TOPIC_SCAN');
  assert.equal(topicScans.length, topicCount);

  const nextDay = await enqueueDiscoveryTasks(db, FIXED_NOW + 24 * 3600_000, undefined, { maxSources: 100, maxTopics: 100, maxBacklog: 1000 });
  assert.ok(nextDay.created > 0);
  assert.ok(nextDay.sources >= 2);

  // Disabled sources are not scheduled.
  for (const source of (await db.prepare('SELECT id FROM discovery_sources').all<{ id: string }>()).results) {
    await updateSource(db, source.id, { enabled: false }, FIXED_NOW);
  }
  await db.prepare('UPDATE github_topics SET enabled = 0').run();
  const disabled = await enqueueDiscoveryTasks(db, FIXED_NOW + 48 * 3600_000, undefined, { maxSources: 100, maxTopics: 100, maxBacklog: 1000 });
  assert.equal(disabled.sources, 0);
  assert.equal(disabled.created, 0);
});
