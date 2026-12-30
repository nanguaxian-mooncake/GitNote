import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, FIXED_NOW, MockGitHub, makeRepo, makeSearchItem, makeReadme, makeAiOutput, makeMockAi, makeDeps, makeClock } from './helpers.ts';
import type { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { assessCandidateMetadata, assessRepoQuality, candidateMetadataFromGitHub, candidateMetadataFromSearchItem } from '../packages/engine-core/src/index.ts';
import type { ScoreInputs } from '../packages/engine-core/src/index.ts';
import {
  addDynamicTopic,
  finishDiscoverySourceRun,
  enqueueDiscoveryTasks,
  enqueueManualRepo,
  enqueueTask,
  getDiscoveryStatus,
  getLatestQualityScore,
  getRepositoryByFullName,
  getRepositoryById,
  getSource,
  listTopicScans,
  recordGithubApiUsage,
  getRecommendationMetrics,
  saveQuotaState,
  scheduleCandidateReevaluations,
  schedulePendingEvaluations,
  scheduleTrackedRefresh,
  setCandidateEvaluation,
  updateSource,
} from '../packages/adapters/src/storage.ts';
import { processTasks, runOneTask } from '../packages/adapters/src/pipeline.ts';
import { processSearchItems } from '../packages/adapters/src/discovery/shared.ts';
import { GitHubClient, GitHubError } from '../packages/adapters/src/github.ts';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { anonymousAuth, recordImpressions } from '../packages/adapters/src/api-store.ts';
import { dayKeyUtc } from '../packages/domain/src/time.ts';

const DAY = 86_400_000;

function baseScoreInputs(overrides: Partial<ScoreInputs> = {}): ScoreInputs {
  return {
    stars: 60,
    forks: 5,
    contributors: 4,
    releases12m: 2,
    pushedAt: FIXED_NOW - DAY,
    createdAt: FIXED_NOW - 30 * DAY,
    archived: false,
    readmeBytes: 3200,
    readmeHeadings: ['Features', 'Installation', 'Usage'],
    hasInstall: true,
    hasUsage: true,
    hasFeatures: true,
    hasScreenshots: true,
    hasDemo: true,
    hasHomepage: true,
    hasDescription: true,
    hasTopics: true,
    hasLicense: true,
    hasRelease: true,
    hasChangelog: false,
    hasDocs: true,
    validImages: 2,
    stars7dAgo: null,
    now: FIXED_NOW,
    ...overrides,
  };
}

async function enqueueDiscoverTask(db: NodeSqliteD1, sourceId: string, sourceType: string, now = FIXED_NOW, params: Record<string, unknown> = {}, payload: Record<string, unknown> = {}): Promise<string> {
  const result = await enqueueTask(
    db,
    {
      taskType: 'DISCOVER',
      targetType: 'source',
      targetKey: sourceId,
      payload: { source_id: sourceId, source_type: sourceType, params, ...payload },
      priority: 5,
      idempotencyKey: `test-discover:${sourceId}:${now}:${Math.random()}`,
    },
    now,
  );
  return result.id;
}

async function runQueue(db: NodeSqliteD1, deps: ReturnType<typeof makeDeps>, limit = 12): Promise<Awaited<ReturnType<typeof processTasks>>['results']> {
  const results: Awaited<ReturnType<typeof processTasks>>['results'] = [];
  for (let i = 0; i < limit; i++) {
    const batch = await processTasks(db, deps, { limit: 1 });
    if (batch.processed === 0) break;
    results.push(...batch.results);
  }
  return results;
}

test('discovery: layered quality evaluation accepts new low-star projects and rejects thin/archived repos', () => {
  const metaNew = assessCandidateMetadata(
    { full_name: 'acme/fresh', description: 'A brand new local-first markdown tool', topics: ['markdown', 'notes'], archived: false, stars: 8, createdAt: FIXED_NOW - 10 * DAY, pushedAt: FIXED_NOW - DAY, hasLicense: true, hasHomepage: false, language: 'TypeScript' },
    FIXED_NOW,
  );
  assert.equal(metaNew.pass, true);
  assert.ok(metaNew.flags.includes('new_project'));
  assert.ok(metaNew.flags.includes('low_stars'));

  const metaEmpty = assessCandidateMetadata({ full_name: 'acme/empty', description: '', topics: [], archived: false, stars: 3 }, FIXED_NOW);
  assert.equal(metaEmpty.pass, false);
  assert.ok(metaEmpty.reasons.includes('low_signal'));

  const metaArchived = assessCandidateMetadata({ full_name: 'acme/old', description: 'Archived tool for something', topics: ['cli'], archived: true, stars: 400 }, FIXED_NOW);
  assert.equal(metaArchived.pass, false);

  assert.equal(candidateMetadataFromGitHub(makeRepo({ stargazers_count: 30 }), FIXED_NOW).hasLicense, true);
  assert.equal(candidateMetadataFromSearchItem(makeSearchItem(makeRepo()), FIXED_NOW).topics?.length, 3);

  const newLowStar = assessRepoQuality({ ...baseScoreInputs({ stars: 35, forks: 3, contributors: 2 }), forks: 3, isTemplate: false, isFork: false, descriptionPresent: true, homepagePresent: true, licensePresent: true, language: 'TypeScript', topics: ['notes', 'markdown'] });
  assert.equal(newLowStar.verdict, 'recommend');
  assert.equal(newLowStar.eligibility, 'publish');
  assert.equal(newLowStar.lowQuality, false);

  const thin = assessRepoQuality({ ...baseScoreInputs({ readmeBytes: 40, hasInstall: false, hasUsage: false, hasFeatures: false, hasScreenshots: false, hasDocs: false, hasChangelog: false, aiValueScore: null, aiPresentationScore: null, validImages: 0 }), forks: 1, isTemplate: false, isFork: false, descriptionPresent: false, homepagePresent: false, licensePresent: false });
  assert.equal(thin.lowQuality, true);
  assert.equal(thin.eligibility, 'reject');

  const archived = assessRepoQuality({ ...baseScoreInputs({ archived: true }), forks: 5, isTemplate: false, isFork: false, descriptionPresent: true, homepagePresent: true, licensePresent: true, language: 'TypeScript', topics: ['cli'] });
  assert.equal(archived.eligibility, 'reject');
  assert.equal(archived.verdict, 'reject');

  const gem = assessRepoQuality({ ...baseScoreInputs({ stars: 120, forks: 8, contributors: 3, createdAt: FIXED_NOW - 500 * DAY, pushedAt: FIXED_NOW - 3 * DAY, releases12m: 1 }), forks: 8, isTemplate: false, isFork: false, descriptionPresent: true, homepagePresent: true, licensePresent: true, language: 'TypeScript', topics: ['cli', 'productivity'] });
  assert.equal(gem.hiddenGem, true);
  assert.equal(gem.verdict, 'recommend');
});

test('discovery: search finds a brand-new low-star repo, cross-source dedupe works, provenance and candidate lifecycle recorded, and it reaches the feed pool', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const fresh = makeRepo({
    id: 8801,
    full_name: 'fresh/notes-cli',
    name: 'notes-cli',
    description: '本地优先 Markdown 命令行笔记工具，支持标签与全文检索',
    topics: ['markdown', 'notes', 'cli', 'productivity'],
    language: 'TypeScript',
    stargazers_count: 48,
    forks_count: 4,
    created_at: new Date(FIXED_NOW - 12 * DAY).toISOString(),
    updated_at: new Date(FIXED_NOW - DAY).toISOString(),
    pushed_at: new Date(FIXED_NOW - DAY).toISOString(),
  });
  github.addFixture({ repo: fresh, searchItem: makeSearchItem(fresh) });
  github.searchItems = [makeSearchItem(fresh)];
  const clock = makeClock();
  const deps = makeDeps(github, [makeMockAi(undefined, (input) => makeAiOutput(input, input.repo.full_name === 'fresh/notes-cli' ? { category: '效率工具', topics: ['productivity', 'cli', 'notes', 'markdown'] } : {}))], { now: clock.now });

  await enqueueDiscoverTask(db, 'topic_new_productivity', 'SEARCH_TOPIC_NEW', FIXED_NOW, { topic: 'productivity', category_slug: 'productivity', created_days: 7, min_stars: 20, per_page: 20, max_pages: 2, sort: 'updated' });
  const first = await processTasks(db, deps, { limit: 1 });
  assert.equal(first.succeeded, 1, JSON.stringify(first.results));
  const discoverResult = first.results[0]!.result!;
  assert.equal(discoverResult.discovered, 1);
  assert.equal(discoverResult.newRepos, 1);
  assert.equal(discoverResult.enqueued, 1);
  assert.equal(github.calls.searchRepositories, 1);
  assert.match(github.lastSearchQuery ?? '', /topic:productivity/);
  const repoAfterDiscover = await getRepositoryByFullName(db, 'fresh/notes-cli');
  assert.ok(repoAfterDiscover);
  assert.equal(repoAfterDiscover.candidate_status, 'pending_eval');
  assert.equal(repoAfterDiscover.stars, 48);

  // A second source returns the same GitHub repository: no duplicate row, provenance accumulates, same FETCH_REPO task reused.
  await enqueueDiscoverTask(db, 'language_active_typescript', 'SEARCH_LANGUAGE_ACTIVE', FIXED_NOW, { language: 'TypeScript', category_slug: 'productivity', pushed_days: 3, min_stars: 100, per_page: 20, max_pages: 1, sort: 'updated' });
  const second = await processTasks(db, deps, { limit: 1 });
  assert.equal(second.succeeded, 1, JSON.stringify(second.results));
  assert.equal(second.results[0]!.result!.discovered, 1);
  assert.equal(second.results[0]!.result!.newRepos, 0);
  assert.equal(second.results[0]!.result!.duplicates, 1);
  const repoCount = await db.prepare("SELECT COUNT(*) AS n FROM repositories WHERE full_name_lower = 'fresh/notes-cli'").first<{ n: number }>();
  assert.equal(repoCount?.n, 1);
  const provenance = await db.prepare('SELECT * FROM repository_discovery_sources WHERE repo_id = ? ORDER BY source_id').bind(repoAfterDiscover.id).all<{ source_id: string; source_type: string; seen_count: number }>();
  assert.equal(provenance.results.length, 2);
  assert.deepEqual(provenance.results.map((row) => row.source_id).sort(), ['language_active_typescript', 'topic_new_productivity']);
  const fetchTasks = await db.prepare("SELECT id FROM collection_tasks WHERE task_type = 'FETCH_REPO'").all();
  assert.equal(fetchTasks.results.length, 1);
  const runs = await db.prepare('SELECT source_id, status, new_repos, duplicates, api_calls FROM discovery_runs ORDER BY rowid ASC').all<{ source_id: string; status: string; new_repos: number; duplicates: number; api_calls: number }>();
  assert.equal(runs.results.length, 2);
  assert.equal(runs.results[0]!.status, 'succeeded');
  assert.equal(runs.results[0]!.api_calls, 1);
  const dedupeRun = runs.results.find((row) => row.source_id === 'language_active_typescript');
  assert.equal(dedupeRun?.duplicates, 1);
  assert.equal(dedupeRun?.new_repos, 0);

  // Continue the queue: FETCH_REPO -> AI_GENERATE -> optional similar expansion.
  await runQueue(db, deps, 8);
  const scored = await getRepositoryById(db, repoAfterDiscover.id);
  assert.ok(scored);
  assert.ok(scored.eval_score !== null && scored.eval_score > 0);
  assert.ok(scored.eval_json?.includes('dimensions'));
  assert.equal(scored.candidate_status, 'recommended');
  const pool = await db.prepare('SELECT * FROM feed_pool WHERE repo_id = ?').bind(scored.id).first<Record<string, unknown>>();
  assert.ok(pool, 'low-star new project should enter feed pool after full evaluation');
  assert.equal(pool.category_slug, 'productivity');
  const sourceRow = await getSource(db, 'topic_new_productivity');
  assert.ok(sourceRow && sourceRow.total_runs >= 1 && sourceRow.total_new_repos === 1);
  assert.equal(sourceRow.last_error, null);
});

test('discovery: new low-star emerging repo without AI provider still gets evaluated and rule content is non-blocking', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const fresh = makeRepo({
    id: 8802,
    full_name: 'fresh/tiny-cli',
    name: 'tiny-cli',
    description: '轻量命令行启动器，帮助整理日常脚本',
    topics: ['cli', 'productivity'],
    language: 'Rust',
    stargazers_count: 22,
    forks_count: 2,
    created_at: new Date(FIXED_NOW - 20 * DAY).toISOString(),
    pushed_at: new Date(FIXED_NOW - DAY).toISOString(),
  });
  github.addFixture({ repo: fresh });
  const deps = makeDeps(github, []);
  await enqueueManualRepo(db, 'fresh/tiny-cli', 10, FIXED_NOW);
  const results = await runQueue(db, deps, 8);
  assert.ok(results.some((row) => row.task_type === 'FETCH_REPO' && row.status === 'succeeded'));
  const ai = results.find((row) => row.task_type === 'AI_GENERATE');
  assert.ok(ai);
  assert.equal(ai!.result?.fallback, false);
  assert.equal(ai!.result?.model_id, 'rules-v1');
  assert.equal(ai!.result?.generation_mode, 'rules');
  const repo = (await getRepositoryByFullName(db, 'fresh/tiny-cli'))!;
  assert.ok(repo.eval_verdict);
  assert.ok(['qualified', 'not_recommended', 'recommended'].includes(repo.candidate_status));
});

test('discovery: source failure backs off, records failure and recovers; quota guard avoids burning requests', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const clock = makeClock();
  const deps = makeDeps(github, [makeMockAi()], { now: clock.now });
  const sourceId = 'topic_new_design';
  const before = await getSource(db, sourceId);
  assert.ok(before);

  github.failures.set('searchRepositories', new GitHubError('GitHub API rate limit exceeded', 429, { rateLimited: true, retryAfterMs: 120_000 }));
  await enqueueDiscoverTask(db, sourceId, 'SEARCH_TOPIC_NEW', FIXED_NOW, { topic: 'design', category_slug: 'design', created_days: 7, min_stars: 20, per_page: 20, max_pages: 2, sort: 'updated' });
  const failed = await processTasks(db, deps, { limit: 1 });
  assert.equal(failed.processed, 1);
  assert.equal(failed.results[0]!.status, 'retry');
  const failedRun = await db.prepare('SELECT status, error_code, error_message FROM discovery_runs ORDER BY started_at DESC, rowid DESC LIMIT 1').first<{ status: string; error_code: string; error_message: string }>();
  assert.equal(failedRun?.status, 'limited');
  assert.equal(failedRun?.error_code, 'rate_limited');
  const afterFailure = await getSource(db, sourceId);
  assert.equal(afterFailure?.consecutive_failures, 1);
  assert.ok(afterFailure?.last_error?.includes('rate limit'));
  assert.ok(Number(afterFailure?.next_run_at) > FIXED_NOW + 60_000);
  assert.equal(afterFailure?.total_runs, 1);
  const taskAfterFail = await db.prepare("SELECT status, run_after, attempts FROM collection_tasks WHERE task_type = 'DISCOVER'").first<{ status: string; run_after: number; attempts: number }>();
  assert.equal(taskAfterFail?.status, 'pending');
  assert.ok(Number(taskAfterFail?.run_after) >= FIXED_NOW + 120_000);

  // Recover after retry delay: source interval decays back and failures reset.
  github.failures.delete('searchRepositories');
  clock.set(FIXED_NOW + 121_000);
  const recovered = await processTasks(db, deps, { limit: 1 });
  assert.equal(recovered.succeeded, 1, JSON.stringify(recovered.results));
  const afterRecover = await getSource(db, sourceId);
  assert.equal(afterRecover?.consecutive_failures, 0);
  assert.equal(afterRecover?.total_runs, 2);
  assert.equal(afterRecover?.last_error, null);

  // Quota blocked: handler must not call GitHub at all.
  const focusId = 'topic_new_education';
  await saveQuotaState(db, 'github_search', { remaining: 0, limit_value: 30, reset_at: FIXED_NOW + 600_000, blocked_until: FIXED_NOW + 600_000, updated_at: FIXED_NOW });
  const callsBefore = github.calls.searchRepositories ?? 0;
  await enqueueDiscoverTask(db, focusId, 'SEARCH_TOPIC_NEW', FIXED_NOW + 121_000, { topic: 'education', category_slug: 'education', created_days: 7, min_stars: 20, per_page: 20, max_pages: 2, sort: 'updated' });
  const blocked = await processTasks(db, deps, { limit: 1 });
  assert.equal(blocked.results[0]!.status, 'retry');
  assert.match(blocked.results[0]!.error ?? '', /配额|限流/);
  assert.equal(github.calls.searchRepositories ?? 0, callsBefore);
  const blockedRun = await db.prepare('SELECT status, error_code FROM discovery_runs ORDER BY started_at DESC, rowid DESC LIMIT 1').first<{ status: string; error_code: string }>();
  assert.equal(blockedRun?.status, 'failed');

  // Fatal non-retryable error dead-letters instead of retrying forever.
  await saveQuotaState(db, 'github_search', { remaining: 20, limit_value: 30, reset_at: FIXED_NOW + 600_000, blocked_until: null, updated_at: FIXED_NOW });
  clock.set(FIXED_NOW + 200_000);
  github.failures.set('searchRepositories', new GitHubError('Bad credentials', 401));
  await enqueueDiscoverTask(db, 'topic_new_security', 'SEARCH_TOPIC_NEW', FIXED_NOW + 200_000, { topic: 'security', category_slug: 'security', created_days: 7, min_stars: 20, per_page: 20, max_pages: 2, sort: 'updated' });
  const fatal = await processTasks(db, deps, { limit: 1 });
  assert.equal(fatal.results[0]!.status, 'dead');
});

test('discovery: public events + topic scan cursor/rotation + dynamic topic expansion', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const eventRepo = makeRepo({ id: 8820, full_name: 'maker/event-tool', name: 'event-tool', description: 'Event discovered open source utility', topics: ['cli'], stargazers_count: 55 });
  const otherRepo = makeRepo({ id: 8821, full_name: 'maker/other-tool', name: 'other-tool', description: 'Another useful project from events', topics: ['cli'], stargazers_count: 66 });
  github.addFixture({ repo: eventRepo });
  github.addFixture({ repo: otherRepo });
  github.publicEvents = [
    { id: 'e1', type: 'PushEvent', repo: { name: 'maker/event-tool' }, created_at: new Date(FIXED_NOW).toISOString() },
    { id: 'e2', type: 'PushEvent', repo: { name: 'maker/event-tool' }, created_at: new Date(FIXED_NOW).toISOString() },
    { id: 'e3', type: 'CreateEvent', repo: { name: 'github/internal' }, created_at: new Date(FIXED_NOW).toISOString() },
    { id: 'e4', type: 'WatchEvent', repo: { name: 'maker/other-tool' }, created_at: new Date(FIXED_NOW).toISOString() },
    { id: 'e5', type: 'ForksEvent', repo: { name: 'bad' }, created_at: new Date(FIXED_NOW).toISOString() },
  ];
  const deps = makeDeps(github, [makeMockAi()]);

  await enqueueDiscoverTask(db, 'public_events', 'PUBLIC_EVENTS', FIXED_NOW, { per_page: 30, max_pages: 2 });
  const eventsRun = await processTasks(db, deps, { limit: 1 });
  assert.equal(eventsRun.succeeded, 1, JSON.stringify(eventsRun.results));
  const eventsResult = eventsRun.results[0]!.result!;
  assert.equal(eventsResult.discovered, 2);
  assert.equal(eventsResult.enqueued, 2);
  assert.equal(eventsResult.nextPage, 1);
  const fetchTasks = await db.prepare("SELECT target_key, payload_json FROM collection_tasks WHERE task_type = 'FETCH_REPO' ORDER BY target_key").all<{ target_key: string; payload_json: string }>();
  assert.deepEqual(fetchTasks.results.map((row) => row.target_key).sort(), ['maker/event-tool', 'maker/other-tool']);
  assert.ok(fetchTasks.results.every((row) => JSON.parse(row.payload_json).source_type === 'PUBLIC_EVENTS'));
  const source = await getSource(db, 'public_events');
  assert.equal(source?.total_runs, 1);
  assert.equal(source?.total_discovered, 2);
  assert.equal(source?.total_new_repos, 0);

  // Topic scan: search results import repos and expand github_topics with unseen topics; cursor page advances.
  const scanRepo = makeRepo({ id: 8830, full_name: 'topic/devtool-scan', name: 'devtool-scan', description: 'A focused developer utility for topic scanning', topics: ['fresh-topic-x', 'fresh-topic-y'], language: 'Go', stargazers_count: 120, created_at: new Date(FIXED_NOW - 40 * DAY).toISOString() });
  github.addFixture({ repo: scanRepo });
  github.searchItems = [makeSearchItem(scanRepo)];
  const beforeTopics = await listTopicScans(db);
  const scanSource = 'topic:developer-tools';
  await enqueueDiscoverTask(db, scanSource, 'TOPIC_SCAN', FIXED_NOW, { max_pages: 2 }, { topic: 'developer-tools', page: 0, max_pages: 2 });
  const scan = await processTasks(db, deps, { limit: 1 });
  assert.equal(scan.succeeded, 1, JSON.stringify(scan.results));
  const scanResult = scan.results[0]!.result!;
  assert.equal(scanResult.newRepos, 1);
  assert.equal(scanResult.nextPage, 1);
  assert.match(github.lastSearchQuery ?? '', /topic:developer-tools pushed:>=/);
  const scanRows = await listTopicScans(db);
  assert.equal(scanRows.length, beforeTopics.length + 2);
  const dynamic = scanRows.filter((row) => row.topic === 'fresh-topic-x' || row.topic === 'fresh-topic-y');
  assert.equal(dynamic.length, 2);
  assert.ok(dynamic.every((row) => row.source_origin === 'discovered'));
  const baseTopic = scanRows.find((row) => row.topic === 'developer-tools');
  assert.equal(baseTopic?.cursor_page, 1);
  assert.equal(baseTopic?.scanned_count, 1);
  assert.equal(baseTopic?.new_repo_count, 1);
  assert.ok((await getRepositoryByFullName(db, 'topic/devtool-scan'))?.id);

  // Dynamic topic dedupe
  assert.equal(await addDynamicTopic(db, 'fresh-topic-x', 'developer-tools', FIXED_NOW), false);
});

test('discovery: similar repo expansion, cooldown, and tracked refresh star growth + archive handling', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const mainRepo = makeRepo({
    id: 8840,
    full_name: 'acme/notes-main',
    name: 'notes-main',
    description: '开源笔记工具，支持 Markdown 与本地同步',
    topics: ['markdown', 'notes', 'productivity'],
    stargazers_count: 1200,
    created_at: new Date(FIXED_NOW - 200 * DAY).toISOString(),
    pushed_at: new Date(FIXED_NOW - 2 * DAY).toISOString(),
  });
  github.addFixture({ repo: mainRepo });
  const clock = makeClock();
  const deps = makeDeps(github, [makeMockAi()], { now: clock.now });
  await enqueueManualRepo(db, 'acme/notes-main', 10, FIXED_NOW);
  const publishResults = await runQueue(db, deps, 8);
  assert.ok(publishResults.some((row) => row.task_type === 'AI_GENERATE' && row.status === 'succeeded'));
  const main = (await getRepositoryByFullName(db, 'acme/notes-main'))!;
  assert.ok(await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(main.id).first());

  // Similar expansion uses topic+language search and author repos; adds useful candidates and stores last_expanded_at.
  const similarA = makeRepo({ id: 8841, full_name: 'acme/notes-main', name: 'notes-main' });
  const similarB = makeRepo({ id: 8842, full_name: 'acme/notes-pro', name: 'notes-pro', description: '高级本地笔记与知识管理工具', topics: ['markdown', 'notes'], language: 'TypeScript', stargazers_count: 90 });
  const similarC = makeRepo({ id: 8843, full_name: 'other/notes-extra', name: 'notes-extra', description: '轻量 Markdown 笔记命令行增强工具', topics: ['markdown', 'notes'], language: 'TypeScript', stargazers_count: 140 });
  github.addFixture({ repo: similarB });
  github.addFixture({ repo: similarC });
  github.searchItems = [makeSearchItem(similarA), makeSearchItem(similarB), makeSearchItem(similarC)];
  github.userRepos = [similarB];
  await enqueueTask(db, { taskType: 'EXPAND_SIMILAR', targetType: 'repo', targetKey: main.id, payload: { repo_id: main.id }, priority: 6, idempotencyKey: 'expand-1' }, FIXED_NOW);
  const expand = await processTasks(db, deps, { limit: 1 });
  assert.equal(expand.succeeded, 1, JSON.stringify(expand.results));
  const expandResult = expand.results[0]!.result!;
  assert.equal(expandResult.newRepos, 2);
  assert.equal(expandResult.enqueued, 2);
  assert.match(github.lastSearchQuery ?? '', /topic:markdown/);
  assert.match(github.lastSearchQuery ?? '', /language:Kotlin/);
  const expandedMain = (await getRepositoryById(db, main.id))!;
  assert.ok(expandedMain.last_expanded_at !== null);
  assert.ok(await getRepositoryByFullName(db, 'other/notes-extra'));
  const similarRun = await db.prepare("SELECT status, source_type, discovered, new_repos FROM discovery_runs WHERE source_type = 'SIMILAR_REPO' ORDER BY started_at DESC LIMIT 1").first<{ status: string; discovered: number; new_repos: number }>();
  assert.equal(similarRun?.status, 'succeeded');
  assert.ok(Number(similarRun?.new_repos) === 2);

  // Second expansion within 14 days is skipped.
  await enqueueTask(db, { taskType: 'EXPAND_SIMILAR', targetType: 'repo', targetKey: main.id, payload: { repo_id: main.id }, priority: 6, idempotencyKey: 'expand-2' }, FIXED_NOW);
  const expandAgain = await processTasks(db, deps, { limit: 1 });
  assert.equal(expandAgain.succeeded, 1);
  assert.equal(expandAgain.results[0]!.result!.skipped, 'recently_expanded');
  assert.equal(github.calls.searchRepositories, 1);
  // Drain follow-up tasks queued by similar expansion before testing tracked refresh.
  await runQueue(db, deps, 10);

  // Tracked refresh: star growth tracked against 7-day snapshot, feed_pool growth columns updated.
  clock.advance(8 * DAY);
  const grownStars = 1500;
  github.addFixture({ repo: makeRepo({ ...mainRepo, stargazers_count: grownStars, pushed_at: new Date(clock.now() - DAY).toISOString() }) });
  await enqueueTask(db, { taskType: 'REFRESH_TRACKED', targetType: 'repo', targetKey: main.id, payload: { repo_id: main.id }, priority: 2, idempotencyKey: 'refresh-1' }, clock.now());
  const refresh = await processTasks(db, deps, { limit: 1 });
  assert.equal(refresh.succeeded, 1, JSON.stringify(refresh.results));
  const pool = await db.prepare('SELECT stars, growth_score, star_delta_7d, stars_7d_ago, lifecycle FROM feed_pool WHERE repo_id = ?').bind(main.id).first<{ stars: number; growth_score: number; star_delta_7d: number; stars_7d_ago: number; lifecycle: string }>();
  assert.ok(pool);
  assert.equal(pool!.stars, grownStars);
  assert.equal(pool!.stars_7d_ago, 1200);
  assert.equal(pool!.star_delta_7d, 300);
  assert.ok(pool!.growth_score > 0);
  const refreshed = (await getRepositoryById(db, main.id))!;
  assert.equal(refreshed.candidate_status, 'recommended');

  // Refresh schedule only selects stale repos and is idempotent per day.
  const scheduled = await scheduleTrackedRefresh(db, clock.now() + 2 * DAY, 24);
  assert.ok(scheduled.enqueued >= 1);
  // Drop scheduler probes before the archive scenario so it runs deterministically.
  await db.prepare("DELETE FROM collection_tasks WHERE status = 'pending'").run();

  // Archived repo removed from feed/search and lifecycle archived.
  clock.advance(2 * DAY);
  github.addFixture({ repo: makeRepo({ ...mainRepo, archived: true, stargazers_count: grownStars }) });
  await enqueueTask(db, { taskType: 'REFRESH_TRACKED', targetType: 'repo', targetKey: main.id, payload: { repo_id: main.id }, priority: 2, idempotencyKey: 'refresh-archive' }, clock.now());
  const archivedRefresh = await processTasks(db, deps, { limit: 1 });
  assert.equal(archivedRefresh.succeeded, 1, JSON.stringify(archivedRefresh.results));
  assert.equal(archivedRefresh.results[0]!.result!.archived, true);
  assert.equal(await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(main.id).first(), null);
  const archivedRepo = (await getRepositoryById(db, main.id))!;
  assert.equal(archivedRepo.candidate_status, 'archived');
  assert.equal(archivedRepo.lifecycle, 'archived');

  // 404 archived handling also removes pool.
  const manualTwo = makeRepo({ id: 8845, full_name: 'acme/gone', name: 'gone', description: '将被上游删除的项目示例描述', topics: ['cli', 'tools'], stargazers_count: 300 });
  github.addFixture({ repo: manualTwo });
  await enqueueManualRepo(db, 'acme/gone', 10, clock.now());
  await runQueue(db, deps, 8);
  const gone = (await getRepositoryByFullName(db, 'acme/gone'))!;
  assert.ok(await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(gone.id).first());
  github.fixtures.delete('acme/gone');
  await enqueueTask(db, { taskType: 'REFRESH_TRACKED', targetType: 'repo', targetKey: gone.id, payload: { repo_id: gone.id }, priority: 2, idempotencyKey: 'refresh-gone' }, clock.now());
  const goneRefresh = await processTasks(db, deps, { limit: 1 });
  assert.equal(goneRefresh.succeeded, 1, JSON.stringify(goneRefresh.results));
  assert.equal((await getRepositoryById(db, gone.id))?.candidate_status, 'archived');
  assert.equal(await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(gone.id).first(), null);
});

test('discovery: rejected candidates are re-evaluated when changed and can transition into recommendation pool', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const weak = makeRepo({
    id: 8850,
    full_name: 'acme/skeleton',
    name: 'skeleton',
    description: '早期空项目，尚无说明文档',
    topics: ['cli', 'tools'],
    stargazers_count: 15,
    created_at: new Date(FIXED_NOW - 30 * DAY).toISOString(),
    pushed_at: new Date(FIXED_NOW - 2 * DAY).toISOString(),
  });
  github.addFixture({ repo: weak, readme: '# skeleton\nTODO\n', ogImage: null, releases: [], contributors: [] });
  const clock = makeClock();
  const deps = makeDeps(github, [makeMockAi()], { now: clock.now });
  await enqueueManualRepo(db, 'acme/skeleton', 10, FIXED_NOW);
  const results = await runQueue(db, deps, 8);
  assert.ok(results.some((row) => row.task_type === 'FETCH_REPO' && row.status === 'succeeded'));
  const rejected = (await getRepositoryByFullName(db, 'acme/skeleton'))!;
  assert.equal(rejected.candidate_status, 'not_recommended');
  assert.ok(rejected.eval_verdict === 'reject' || rejected.eval_verdict === 'review');
  assert.ok(rejected.next_eval_at !== null && rejected.next_eval_at > FIXED_NOW);
  assert.equal(await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(rejected.id).first(), null);

  // Not due yet: scheduler does not enqueue.
  const notDue = await scheduleCandidateReevaluations(db, FIXED_NOW + DAY, 10);
  assert.equal(notDue.enqueued, 0);

  // Project improves; 14 days later it is queued, re-evaluated, estimated and enters feed pool.
  const improved = makeRepo({
    ...weak,
    description: '完整可用的命令行任务管理工具，支持标签、过滤与脚本自动化',
    stargazers_count: 65,
    pushed_at: new Date(FIXED_NOW + 15 * DAY).toISOString(),
  });
  github.addFixture({ repo: improved });
  clock.set(FIXED_NOW + 15 * DAY);
  const due = await scheduleCandidateReevaluations(db, clock.now(), 10);
  assert.equal(due.enqueued, 1);
  const recheck = (await getRepositoryById(db, rejected.id))!;
  assert.equal(recheck.candidate_status, 'recheck');
  await runQueue(db, deps, 8);
  const evaluated = (await getRepositoryById(db, rejected.id))!;
  assert.equal(evaluated.candidate_status, 'recommended');
  const pool = await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(rejected.id).first();
  assert.ok(pool, 'rejected repo should be re-evaluated after improvement and enter pool');
  const runs = await db.prepare("SELECT source_type FROM discovery_runs WHERE source_type = 'SIMILAR_REPO'").all();
  void runs;

  // Direct lifecycle transition helper keeps timestamps and status consistent.
  await setCandidateEvaluation(db, rejected.id, { status: 'pending_eval', verdict: null, score: null, version: 'rules-v2', assessment: {}, evaluatedAt: null, nextEvalAt: clock.now(), now: clock.now() });
  const pending = (await getRepositoryById(db, rejected.id))!;
  assert.equal(pending.candidate_status, 'pending_eval');
});

test('discovery: GitHub ETag conditional requests reuse cache on 304 and record request usage', async () => {
  const store = new Map<string, { etag: string; bodyJson: string }>();
  const requests: { url: string; ifNoneMatch: string | null }[] = [];
  const events: { resource: string; status: number }[] = [];
  const repoPayload = makeRepo({ id: 8860, full_name: 'acme/etag', name: 'etag' });
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    requests.push({ url, ifNoneMatch: headers['If-None-Match'] ?? null });
    if (headers['If-None-Match'] === 'W/"repo-v1"') {
      return new Response(null, { status: 304, headers: { etag: 'W/"repo-v1"' } });
    }
    return new Response(JSON.stringify(repoPayload), { status: 200, headers: { 'content-type': 'application/json', etag: 'W/"repo-v1"', 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '4999' } });
  }) as typeof fetch;
  const client = new GitHubClient({
    fetchImpl,
    etagStore: {
      async get(key) {
        const hit = store.get(key);
        return hit ? { etag: hit.etag, bodyJson: hit.bodyJson } : null;
      },
      async put(key, etag, bodyJson) {
        store.set(key, { etag, bodyJson });
      },
    },
    onRequest(resource, status) {
      events.push({ resource, status });
    },
  });
  const first = await client.getRepo('acme', 'etag');
  assert.equal(first.full_name, 'acme/etag');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.ifNoneMatch, null);
  assert.equal(store.size, 1);
  assert.equal(client.requestCount, 1);

  const second = await client.getRepo('acme', 'etag');
  assert.equal(second.full_name, 'acme/etag');
  assert.equal(store.size, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]!.ifNoneMatch, 'W/"repo-v1"');
  assert.equal(client.requestCount, 2);
  assert.deepEqual(events, [{ resource: 'github_core', status: 200 }, { resource: 'github_core', status: 304 }]);

  // Search endpoints are not eligible for repo-detail ETag caching and still fetch normally.
  const searchClient = new GitHubClient({ fetchImpl: fetchImpl as typeof fetch, etagStore: { async get() { return { etag: 'W/"bad"', bodyJson: '{"items":[]}' }; }, async put() {} } });
  const url = 'https://api.github.com/search/repositories?q=x';
  let captured: HeadersInit | undefined;
  const testClient = new GitHubClient({
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured = init?.headers;
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    etagStore: { async get() { return { etag: 'W/"bad"', bodyJson: '{"items":[]}' }; }, async put() {} },
  });
  void searchClient;
  void url;
  const items = await testClient.searchRepositories('topic:cli');
  assert.equal(items.length, 0);
  assert.equal((captured as Record<string, string> | undefined)?.['If-None-Match'], undefined);
});

test('discovery: scheduler rotates pages, respects budgets, enforces hourly cap and reports admin status/metrics', async () => {
  const db = await setupDb();
  const now = FIXED_NOW;
  const source = (await getSource(db, 'topic_new_android'))!;
  await db.prepare('UPDATE discovery_sources SET next_run_at = ? WHERE id = ?').bind(now, source.id).run();
  const queued = await enqueueDiscoveryTasks(db, now, ['topic_new_android']);
  assert.equal(queued.created, 1);
  const task = await db.prepare('SELECT payload_json FROM collection_tasks WHERE task_type = ?').bind('DISCOVER').first<{ payload_json: string }>();
  assert.equal(JSON.parse(task!.payload_json).page, 0);
  // Simulate completed run and next due time: page rotates.
  await db.prepare('UPDATE discovery_sources SET total_runs = 1, next_run_at = ? WHERE id = ?').bind(now, source.id).run();
  const second = await enqueueDiscoveryTasks(db, now + 60_000, ['topic_new_android']);
  assert.equal(second.created, 1);
  const tasks = await db.prepare('SELECT payload_json FROM collection_tasks WHERE task_type = ? ORDER BY created_at ASC, id ASC').bind('DISCOVER').all<{ payload_json: string }>();
  const pages = tasks.results.map((row) => JSON.parse(row.payload_json).page);
  assert.ok(pages.includes(0) && pages.includes(1));

  // Hourly budget check per-source: source with hourly_budget 1 and already one task in last hour is deferred.
  const design = (await getSource(db, 'topic_new_design'))!;
  await db.prepare('UPDATE discovery_sources SET hourly_budget = 1, next_run_at = ? WHERE id = ?').bind(now, design.id).run();
  const third = await enqueueDiscoveryTasks(db, now + 120_000, ['topic_new_design']);
  assert.equal(third.created, 1);
  await db.prepare('UPDATE discovery_sources SET next_run_at = ? WHERE id = ?').bind(now + 120_000, design.id).run();
  const fourth = await enqueueDiscoveryTasks(db, now + 180_000, ['topic_new_design']);
  assert.equal(fourth.created, 0);
  const deferred = await getSource(db, design.id);
  assert.ok(Number(deferred?.next_run_at) > now + 180_000);

  // Source yield/failure dynamic intervals.
  await finishDiscoverySourceRun(db, 'topic_new_design', { ok: true, discovered: 20, newRepos: 12, apiCalls: 1, now });
  const highYield = await getSource(db, 'topic_new_design');
  assert.ok(highYield!.avg_yield > 0);
  assert.ok(Number(highYield!.next_run_at) - now < highYield!.interval_minutes * 60_000);
  await finishDiscoverySourceRun(db, 'topic_new_design', { ok: false, discovered: 0, newRepos: 0, errorMessage: 'boom', now });
  const failedAgain = await getSource(db, 'topic_new_design');
  assert.ok(failedAgain && Number(failedAgain.next_run_at) - now > Number(highYield!.next_run_at) - now);

  // API usage and admin observability.
  await recordGithubApiUsage(db, { resource: 'github_search', bucket: 'engine', status: 200, now });
  await recordGithubApiUsage(db, { resource: 'github_search', bucket: 'engine', status: 403, now });
  const status = await getDiscoveryStatus(db, now);
  assert.ok(Array.isArray(status.sources));
  assert.ok((status.sources as unknown[]).length >= 77);
  assert.ok(Array.isArray(status.topics));
  assert.ok(status.recent_runs !== undefined);
  assert.equal((status.api_usage_today as { requests: number; errors: number }[])[0]!.requests, 2);
  assert.equal((status.api_usage_today as { requests: number; errors: number }[])[0]!.errors, 1);

  const handler = createApiHandler({ db, env: { APP_ENV: 'test', ENGINE_SECRET: 'internal-secret', now: () => now } });
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await handler(new Request(`https://api.gitnote.test${path}`, init));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  assert.equal((await call('/internal/discovery/status')).status, 403);
  assert.equal((await call('/internal/discovery/status', { headers: { Authorization: 'Bearer wrong' } })).status, 403);
  const auth = { Authorization: 'Bearer internal-secret' };
  const statusRes = await call('/internal/discovery/status', { headers: auth });
  assert.equal(statusRes.status, 200);
  assert.ok(Array.isArray(statusRes.body.data.sources));
  assert.ok(statusRes.body.data.candidate_counts !== undefined);

  // Manual trigger enables disabled source, resets due time and enqueues exactly one bounded task.
  const disabledId = 'topic_new_system-tools';
  await updateSource(db, disabledId, { enabled: false }, now);
  await db.prepare('UPDATE discovery_sources SET next_run_at = ? WHERE id = ?').bind(now - 60_000, disabledId).run();
  const trigger = await call('/internal/discovery/run', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ source_id: disabledId }) });
  assert.equal(trigger.status, 200, JSON.stringify(trigger.body));
  assert.ok(trigger.body.data.enqueued.created >= 1);
  const triggeredSource = await getSource(db, disabledId);
  assert.equal(triggeredSource?.enabled, 1);

  // Manual topic scan trigger.
  await db.prepare('UPDATE github_topics SET next_scan_at = ? WHERE topic = ?').bind(now - 60_000, 'design').run();
  const topicTrigger = await call('/internal/discovery/run', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: 'design' }) });
  assert.equal(topicTrigger.status, 200, JSON.stringify(topicTrigger.body));
  const topicTask = await db.prepare("SELECT payload_json FROM collection_tasks WHERE task_type = 'DISCOVER' AND payload_json LIKE '%TOPIC_SCAN%' AND payload_json LIKE '%design%' ORDER BY created_at DESC LIMIT 1").first<{ payload_json: string }>();
  assert.ok(topicTask);
});

test('discovery: per-user home exposure recording feeds recommendation metrics', async () => {
  const db = await setupDb();
  const user = (await anonymousAuth(db, { device_id: 'metrics-device-1', app_version: '0.2.2', device_model: 'test' }, FIXED_NOW)).user_id;
  const repoId = 'repo-metrics-1';
  await db.prepare('INSERT INTO repositories (id, github_id, owner_login, name, full_name, full_name_lower, html_url, stars, forks, lifecycle, source, first_seen_at, repo_created_at, repo_pushed_at, last_synced_at, created_at, updated_at, candidate_status) VALUES (?, 99001, ?, ?, ?, ?, ?, 500, 20, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(repoId, 'metric', 'tool', 'metric/tool', 'metric/tool', 'https://github.com/metric/tool', 'active', 'test', FIXED_NOW, FIXED_NOW - 30 * DAY, FIXED_NOW - DAY, FIXED_NOW, FIXED_NOW, FIXED_NOW, 'recommended').run();
  await db.prepare('INSERT INTO feed_pool (repo_id, category_slug, quality_score, popularity_score, lifecycle, published_at, title_zh, tagline_zh, stars, topics_json, freshness_bucket, updated_at, growth_score, star_delta_7d, first_published_at) VALUES (?, ?, 70, 50, ?, ?, ?, ?, 500, ?, 0, ?, 30, 10, ?)')
    .bind(repoId, 'productivity', 'active', FIXED_NOW - 2 * DAY, '工具', '简介', '["productivity"]', FIXED_NOW, FIXED_NOW - 2 * DAY).run();
  await recordImpressions(db, user, { session_id: 's1', items: [{ repo_id: repoId, position: 0, rank_reason: ['for_you'], shown_at: FIXED_NOW }] }, FIXED_NOW);
  const exposures = await db.prepare('SELECT * FROM feed_exposures WHERE user_id = ?').bind(user).all<{ repo_id: string; slot: string; day_key: string }>();
  assert.equal(exposures.results.length, 1);
  assert.equal(exposures.results[0]!.repo_id, repoId);
  assert.equal(exposures.results[0]!.slot, 'for_you');
  const day = dayKeyUtc(FIXED_NOW);
  await db.prepare('INSERT INTO user_interactions (id, user_id, repo_id, event_type, created_at, tags_json) VALUES (?, ?, ?, ?, ?, ?)').bind('e-open', user, repoId, 'open', FIXED_NOW, '[]').run();
  await db.prepare('INSERT INTO user_interactions (id, user_id, repo_id, event_type, created_at, tags_json) VALUES (?, ?, ?, ?, ?, ?)').bind('e-bookmark', user, repoId, 'bookmark', FIXED_NOW, '[]').run();
  await db.prepare('INSERT INTO user_interactions (id, user_id, repo_id, event_type, created_at, tags_json) VALUES (?, ?, ?, ?, ?, ?)').bind('e-hide', user, repoId, 'hide', FIXED_NOW, '[]').run();
  const metrics = await getRecommendationMetrics(db, day);
  const recommendation = metrics.recommendation as Record<string, number | null>;
  assert.equal(metrics.day_key, day);
  assert.equal(recommendation.exposures, 1);
  assert.equal(recommendation.unique_exposed, 1);
  assert.equal(recommendation.new_project_exposure_ratio, 1);
  assert.equal(recommendation.ctr, 1);
  assert.equal(recommendation.bookmark_rate, 1);
  assert.equal(recommendation.hide_rate, 1);
  assert.equal(recommendation.repeat_exposure_rate, 0);
  const metricsRes = await (async () => {
    const handler = createApiHandler({ db, env: { APP_ENV: 'test', ENGINE_SECRET: 'secret2', now: () => FIXED_NOW } });
    const res = await handler(new Request(`https://api.gitnote.test/internal/recommendation/metrics?day=${day}`, { headers: { Authorization: 'Bearer secret2' } }));
    return { status: res.status, body: (await res.json()) as any };
  })();
  assert.equal(metricsRes.status, 200);
  assert.equal(metricsRes.body.data.day_key, day);
});


test('discovery: backpressure caps per-scan enqueue and pending sweep recovers un-enqueued candidates', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const clock = makeClock();
  const deps = makeDeps(github, [makeMockAi()], { now: clock.now });
  const source = (await getSource(db, 'topic_new_data'))!;
  await db.prepare('UPDATE discovery_sources SET next_run_at = ? WHERE id = ?').bind(FIXED_NOW - 60_000, source.id).run();

  // Fill backlog above the auto-scheduling threshold: automatic scheduling pauses, manual trigger still works.
  for (let i = 0; i < 60; i++) {
    await enqueueTask(db, { taskType: 'FETCH_REPO', targetType: 'repo', targetKey: `backlog/repo-${i}`, payload: { owner: 'backlog', name: `repo-${i}` }, priority: 1, idempotencyKey: `backlog-${i}` }, FIXED_NOW);
  }
  const paused = await enqueueDiscoveryTasks(db, FIXED_NOW);
  assert.equal(paused.created, 0);
  assert.equal(paused.sources, 0);
  const manual = await enqueueDiscoveryTasks(db, FIXED_NOW, [source.id]);
  assert.equal(manual.created, 1);
  await db.prepare("DELETE FROM collection_tasks WHERE status = 'pending'").run();

  // Build 20 fresh search items; with queue depth >=80 only 4 FETCH_REPO tasks are enqueued,
  // but all 20 candidates are still recorded in the candidate pool with provenance.
  const items = Array.from({ length: 20 }, (_, index) => {
    const repo = makeRepo({
      id: 9700 + index,
      full_name: `batch/tool-${index}`,
      name: `tool-${index}`,
      description: `批量发现测试项目 ${index}，提供实用的本地功能`,
      topics: ['developer-tools', 'cli', 'productivity'],
      stargazers_count: 30 + index,
      created_at: new Date(FIXED_NOW - 10 * DAY).toISOString(),
      pushed_at: new Date(FIXED_NOW - DAY).toISOString(),
    });
    return repo;
  });
  const ctx = {
    db,
    github: github.asClient(),
    now: FIXED_NOW,
    runId: 'run_bp_test',
    sourceId: 'topic_new_data',
    sourceType: 'SEARCH_TOPIC_NEW',
    source: null,
    payload: {},
    params: {},
    categoryHint: 'data',
    page: 0,
  };
  for (let i = 0; i < 80; i++) {
    await enqueueTask(db, { taskType: 'FETCH_REPO', targetType: 'repo', targetKey: `deep/repo-${i}`, payload: { owner: 'deep', name: `repo-${i}` }, priority: 1, idempotencyKey: `deep-${i}` }, FIXED_NOW);
  }
  const stats = await processSearchItems(ctx, items.map((repo) => makeSearchItem(repo)), { priority: 3 });
  assert.equal(stats.discovered, 20);
  assert.equal(stats.newRepos, 20);
  assert.equal(stats.enqueued, 4);
  const inserted = await db.prepare("SELECT COUNT(*) AS n FROM repositories WHERE full_name_lower LIKE 'batch/tool-%'").first<{ n: number }>();
  assert.equal(inserted?.n, 20);
  const provenance = await db.prepare("SELECT COUNT(*) AS n FROM repository_discovery_sources WHERE source_id = 'topic_new_data'").first<{ n: number }>();
  assert.equal(provenance?.n, 20);

  // After queue clears, pending-evaluation sweep enqueues the remaining un-evaluated candidates in bounded batches.
  await db.prepare("DELETE FROM collection_tasks WHERE status = 'pending'").run();
  const sweep = await schedulePendingEvaluations(db, FIXED_NOW + 60_000, 10);
  assert.equal(sweep.enqueued, 10);
  const sweepAgain = await schedulePendingEvaluations(db, FIXED_NOW + 120_000, 10);
  assert.equal(sweepAgain.enqueued, 10);
  const third = await schedulePendingEvaluations(db, FIXED_NOW + 180_000, 10);
  assert.equal(third.enqueued, 0);
  const pendingFetch = await db.prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FETCH_REPO' AND status = 'pending' AND target_key IN (SELECT id FROM repositories WHERE full_name_lower LIKE 'batch/tool-%')").first<{ n: number }>();
  assert.equal(pendingFetch?.n, 20);
});
