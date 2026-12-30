import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { GitHubError } from '../packages/adapters/src/github.ts';
import type { SearchResultItem } from '../packages/domain/src/types.ts';
import { enqueueManualRepo, getLatestQualityScore, getRepositoryByFullName } from '../packages/adapters/src/storage.ts';
import { processTasks } from '../packages/adapters/src/pipeline.ts';
import { sha256Hex } from '../packages/domain/src/id.ts';
import { FIXED_NOW, MockGitHub, makeDeps, makeRepo, setupDb } from './helpers.ts';
import type { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';

interface ApiResponse {
  status: number;
  headers: Headers;
  body: Record<string, any> | null;
  text: string;
}

async function call(handler: (request: Request) => Promise<Response>, path: string, init: RequestInit = {}): Promise<ApiResponse> {
  const response = await handler(new Request(`https://api.gitnote.test${path}`, init));
  const text = await response.text();
  let body: Record<string, any> | null = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, headers: response.headers, body, text };
}

function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function jsonInit(method: string, body: unknown, token?: string): RequestInit {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(token ? auth(token) : {}) };
  return { method, headers, body: typeof body === 'string' ? body : JSON.stringify(body) };
}

const AI_CONFIGS: Record<string, Record<string, unknown>> = {
  'acme/notely': { title_zh: 'notely 轻量笔记工具', tagline_zh: '轻量高效的本地优先开源工具', category: 'Android', topics: ['kotlin', 'android', 'note-taking'] },
  'acme/cli-kit': { title_zh: 'clikit 命令行工具', tagline_zh: '高效命令行工作流', category: '开发工具', topics: ['cli', 'typescript', 'developer-tools'] },
  'acme/chat-llm': { title_zh: 'chatllm AI 助手', tagline_zh: '本地运行的大模型对话工具', category: 'AI', topics: ['ai', 'llm', 'python'] },
  'acme/lowconf': { title_zh: 'lowconf 测试草稿', tagline_zh: '等待人工审核的内容', category: 'Android', topics: ['kotlin', 'android', 'notes'], confidence: 0.4 },
};

interface Seeded {
  db: NodeSqliteD1;
  handler: (request: Request) => Promise<Response>;
  ids: { notely: string; cli: string; chat: string; lowconf: string };
}

async function seedPublished(): Promise<Seeded> {
  const db = await setupDb();
  const github = new MockGitHub();
  github.addFixture({ repo: makeRepo() });
  github.addFixture({
    repo: makeRepo({
      id: 102,
      full_name: 'acme/cli-kit',
      name: 'cli-kit',
      language: 'TypeScript',
      description: '高效命令行工作流工具，支持插件与脚本',
      homepage: 'https://cli.example.com',
      topics: ['cli', 'typescript', 'developer-tools'],
      stargazers_count: 5000,
      forks_count: 300,
      subscribers_count: 80,
      html_url: 'https://github.com/acme/cli-kit',
    }),
    readme: '# cli-kit\n\n高效命令行工作流工具，支持插件与脚本。\n\n## Features\n- 插件系统\n- 脚本编排\n',
    ogImage: null,
  });
  github.addFixture({
    repo: makeRepo({
      id: 103,
      full_name: 'acme/chat-llm',
      name: 'chat-llm',
      language: 'Python',
      description: '本地运行的大模型对话工具，支持知识库',
      homepage: 'https://chat.example.com',
      topics: ['ai', 'llm', 'python'],
      stargazers_count: 8000,
      forks_count: 600,
      subscribers_count: 150,
      html_url: 'https://github.com/acme/chat-llm',
    }),
    readme: '# chat-llm\n\n本地运行的大模型对话工具，支持知识库。\n\n## Features\n- 本地对话\n- 知识库检索\n',
    ogImage: null,
  });
  github.addFixture({
    repo: makeRepo({
      id: 104,
      full_name: 'acme/lowconf',
      name: 'lowconf',
      language: 'Kotlin',
      description: '低置信度示例项目，等待人工审核',
      homepage: 'https://lowconf.example.com',
      topics: ['kotlin', 'android', 'notes'],
      stargazers_count: 900,
      forks_count: 40,
      html_url: 'https://github.com/acme/lowconf',
    }),
    ogImage: null,
  });
  const deps = makeDeps(github);
  for (const repo of ['acme/notely', 'acme/cli-kit', 'acme/chat-llm', 'acme/lowconf']) {
    await enqueueManualRepo(db, repo, 10, FIXED_NOW);
  }
  for (let i = 0; i < 6; i++) {
    const processed = await processTasks(db, deps, { limit: 10 });
    if (processed.processed === 0) break;
  }
  const lowconfRow = (await getRepositoryByFullName(db, 'acme/lowconf'))!;
  await db.prepare("UPDATE project_contents SET status = 'draft', reviewed_at = NULL WHERE repo_id = ? AND status = 'approved'").bind(lowconfRow.id).run();
  await db.prepare('DELETE FROM feed_pool WHERE repo_id = ?').bind(lowconfRow.id).run();
  await db.prepare('DELETE FROM search_fts WHERE repo_id = ?').bind(lowconfRow.id).run();
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', ENGINE_SECRET: 'test-secret', now: () => FIXED_NOW } });
  const notely = (await getRepositoryByFullName(db, 'acme/notely'))!;
  const cli = (await getRepositoryByFullName(db, 'acme/cli-kit'))!;
  const chat = (await getRepositoryByFullName(db, 'acme/chat-llm'))!;
  const lowconf = (await getRepositoryByFullName(db, 'acme/lowconf'))!;
  return { db, handler, ids: { notely: notely.id, cli: cli.id, chat: chat.id, lowconf: lowconf.id } };
}

async function login(handler: (request: Request) => Promise<Response>, deviceId: string): Promise<{ token: string; userId: string }> {
  const res = await call(handler, '/v1/auth/anonymous', jsonInit('POST', { device_id: deviceId, app_version: '0.1.0', device_model: 'Pixel' }));
  assert.equal(res.status, 200, res.text);
  return { token: res.body!.data.token, userId: res.body!.data.user_id };
}

test('API: health, config, categories, topics, and caching headers', async () => {
  const { handler } = await seedPublished();
  const health = await call(handler, '/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.body?.data.status, 'ok');
  assert.equal(health.body?.data.db, 'ok');
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.ok(health.body?.meta.request_id.startsWith('req_'));

  const config = await call(handler, '/v1/config');
  assert.equal(config.status, 200);
  assert.equal(config.headers.get('cache-control'), 'public, max-age=300');
  const etag = config.headers.get('etag');
  assert.ok(etag);
  assert.equal(config.body?.data.feed.max_limit, 50);
  assert.equal(config.body?.data.cover.width, 1200);
  assert.ok(config.body?.data.categories.some((item: { slug: string }) => item.slug === 'android'));
  const notModified = await call(handler, '/v1/config', { headers: { 'If-None-Match': etag! } });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.text, '');

  const categories = await call(handler, '/v1/categories');
  assert.equal(categories.status, 200);
  assert.equal(categories.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(categories.body?.data.items.length, 23);
  const android = categories.body?.data.items.find((item: { slug: string }) => item.slug === 'android');
  assert.equal(android.repo_count, 1);
  const devtools = categories.body?.data.items.find((item: { slug: string }) => item.slug === 'developer-tools');
  assert.equal(devtools.repo_count, 1);
  const ai = categories.body?.data.items.find((item: { slug: string }) => item.slug === 'ai');
  assert.equal(ai.repo_count, 1);

  const topics = await call(handler, '/v1/topics?category=android');
  assert.equal(topics.status, 200);
  assert.ok(topics.body?.data.items.length >= 1);
  const topicSearch = await call(handler, '/v1/topics?q=note');
  assert.ok(topicSearch.body?.data.items.some((item: { slug: string }) => item.slug === 'note-taking'));
});

test('API: anonymous auth, session hashing, profile and preferences', async () => {
  const { db, handler } = await seedPublished();
  const invalid = await call(handler, '/v1/auth/anonymous', jsonInit('POST', { device_id: 'short' }));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body?.error.code, 'INVALID_REQUEST');
  assert.ok(invalid.body?.error.request_id);
  assert.equal(invalid.body?.data, undefined);

  const nonJson = await call(handler, '/v1/auth/anonymous', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"device_id":"device-12345678"}' });
  assert.equal(nonJson.status, 400);
  const badJson = await call(handler, '/v1/auth/anonymous', jsonInit('POST', '{not-json'));
  assert.equal(badJson.status, 400);
  const huge = await call(handler, '/v1/auth/anonymous', jsonInit('POST', { device_id: 'device-12345678', pad: 'x'.repeat(70_000) }));
  assert.equal(huge.status, 400);

  const first = await call(handler, '/v1/auth/anonymous', jsonInit('POST', { device_id: 'device-12345678', app_version: '0.1.0', device_model: 'Pixel 9' }));
  assert.equal(first.status, 200);
  const { token, user_id: userId, expires_at: expiresAt, is_new: isNew } = first.body!.data;
  assert.equal(isNew, true);
  assert.ok(expiresAt.endsWith('Z'));
  assert.ok(token.length >= 40);
  const sessions = await db.prepare('SELECT * FROM auth_sessions WHERE user_id = ?').bind(userId).all<Record<string, unknown>>();
  assert.equal(sessions.results.length, 1);
  assert.notEqual(sessions.results[0]!.token_hash, token);
  assert.equal(sessions.results[0]!.token_hash, await sha256Hex(token));
  const rawDevice = await db.prepare('SELECT provider_subject FROM users WHERE id = ?').bind(userId).first<{ provider_subject: string }>();
  assert.ok(rawDevice && !rawDevice.provider_subject.includes('device-12345678'));

  const collections = await call(handler, '/v1/bookmark-collections', { headers: auth(token) });
  assert.equal(collections.status, 200);
  assert.equal(collections.body?.data.items.length, 1);
  assert.equal(collections.body?.data.items[0].name, '默认收藏');
  assert.equal(collections.body?.data.items[0].is_default, true);

  const second = await call(handler, '/v1/auth/anonymous', jsonInit('POST', { device_id: 'device-12345678' }));
  assert.equal(second.body?.data.user_id, userId);
  assert.equal(second.body?.data.is_new, false);

  assert.equal((await call(handler, '/v1/me')).status, 401);
  const badToken = await call(handler, '/v1/me', { headers: auth('invalid-token-aaaaaaaaaaaaaaaaaaaaaaaaaa') });
  assert.equal(badToken.status, 401);
  assert.equal(badToken.body?.error.code, 'UNAUTHENTICATED');
  const me = await call(handler, '/v1/me', { headers: auth(token) });
  assert.equal(me.status, 200);
  assert.equal(me.body?.data.user_id, userId);
  assert.equal(me.body?.data.stats.bookmarks, 0);
  assert.equal(me.headers.get('cache-control'), 'private, no-store');

  const patchBad = await call(handler, '/v1/me', { ...jsonInit('PATCH', { display_name: '' }, token) });
  assert.equal(patchBad.status, 400);
  const patchUnknown = await call(handler, '/v1/me', { ...jsonInit('PATCH', { unknown: 1 }, token) });
  assert.equal(patchUnknown.status, 400);
  const patched = await call(handler, '/v1/me', { ...jsonInit('PATCH', { display_name: '笔记达人' }, token) });
  assert.equal(patched.body?.data.display_name, '笔记达人');

  const prefs = await call(handler, '/v1/me/preferences', { headers: auth(token) });
  assert.equal(prefs.status, 200);
  assert.equal(prefs.body?.data.theme, 'system');
  assert.equal(prefs.body?.data.analytics_enabled, false);
  assert.equal(prefs.body?.data.weights.interest, 0.5);
  const prefsBad = await call(handler, '/v1/me/preferences', jsonInit('PUT', { theme: 'neon' }, token));
  assert.equal(prefsBad.status, 400);
  const prefsUpdated = await call(handler, '/v1/me/preferences', jsonInit('PUT', { theme: 'dark', glass_enabled: false, weights: { interest: 0.6, popularity: 0.25, discovery: 0.15 }, onboarding_topics: ['android', 'ai'] }, token));
  assert.equal(prefsUpdated.status, 200);
  assert.equal(prefsUpdated.body?.data.theme, 'dark');
  assert.equal(prefsUpdated.body?.data.glass_enabled, false);
  assert.deepEqual(prefsUpdated.body?.data.onboarding_topics, ['android', 'ai']);
  const meWithTopics = await call(handler, '/v1/me', { headers: auth(token) });
  assert.equal(meWithTopics.body?.data.stats.interests, 2);
  const prefsNarrowed = await call(handler, '/v1/me/preferences', jsonInit('PUT', { onboarding_topics: ['ai'] }, token));
  assert.deepEqual(prefsNarrowed.body?.data.onboarding_topics, ['ai']);
  assert.equal((await call(handler, '/v1/me', { headers: auth(token) })).body?.data.stats.interests, 1);
  const interestRows = await db.prepare('SELECT topic_key, explicit, removed FROM user_interests WHERE user_id = ? ORDER BY topic_key').bind(userId).all<{ topic_key: string; explicit: number; removed: number }>();
  assert.deepEqual(interestRows.results, [
    { topic_key: 'ai', explicit: 1, removed: 0 },
    { topic_key: 'android', explicit: 0, removed: 1 },
  ]);

  const deleted = await call(handler, '/v1/me', { method: 'DELETE', headers: auth(token) });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body?.data.deleted, true);
  assert.equal((await call(handler, '/v1/me', { headers: auth(token) })).status, 401);
  const remainingUser = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
  assert.equal(remainingUser, null);
  const remainingPrefs = await db.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId).first();
  assert.equal(remainingPrefs, null);
});

test('API: feed requires auth, sorts by quality, paginates with cursor, and filters', async () => {
  const { db, handler, ids } = await seedPublished();
  const anonymous = await call(handler, '/v1/feed');
  assert.equal(anonymous.status, 401);
  const { token } = await login(handler, 'device-feed-0001');

  const scores = new Map<string, number>();
  for (const id of [ids.notely, ids.cli, ids.chat]) {
    const score = await getLatestQualityScore(db, id);
    scores.set(id, score?.quality_score ?? 0);
  }
  const expectedOrder = [ids.notely, ids.cli, ids.chat].sort((a, b) => (scores.get(b)! - scores.get(a)!) || 0);

  const first = await call(handler, '/v1/feed?limit=2', { headers: auth(token) });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.equal(first.headers.get('etag'), null);
  assert.equal(first.body?.data.items.length, 2);
  assert.equal(first.body?.meta.has_more, true);
  assert.ok(first.body?.meta.cursor);
  assert.deepEqual(first.body!.data.items.map((item: { repo_id: string }) => item.repo_id), expectedOrder.slice(0, 2));
  const card = first.body!.data.items[0];
  assert.ok(card.title_zh && card.tagline_zh && card.category && card.cover.url.startsWith('https://'));
  assert.equal(card.cover.storage_mode, 'external');
  assert.ok(card.images_count >= 1);
  assert.ok(Array.isArray(card.rank_reason) && card.rank_reason.length > 0);
  assert.equal(card.repo_pushed_at.endsWith('Z'), true);

  const second = await call(handler, `/v1/feed?limit=2&cursor=${first.body!.meta.cursor}`, { headers: auth(token) });
  assert.equal(second.status, 200);
  assert.equal(second.body?.data.items.length, 1);
  assert.equal(second.body?.meta.has_more, false);
  assert.equal(second.body?.meta.cursor, null);
  const combined = [...first.body!.data.items, ...second.body!.data.items].map((item: { repo_id: string }) => item.repo_id);
  assert.deepEqual(combined, expectedOrder);

  const badCursor = await call(handler, '/v1/feed?cursor=not-a-cursor', { headers: auth(token) });
  assert.equal(badCursor.status, 400);
  const mismatch = await call(handler, `/v1/feed?channel=hot&cursor=${first.body!.meta.cursor}`, { headers: auth(token) });
  assert.equal(mismatch.status, 400);
  const badLimit = await call(handler, '/v1/feed?limit=999', { headers: auth(token) });
  assert.equal(badLimit.status, 400);
  const badChannel = await call(handler, '/v1/feed?channel=weird', { headers: auth(token) });
  assert.equal(badChannel.status, 400);

  const hot = await call(handler, '/v1/feed?channel=hot', { headers: auth(token) });
  assert.equal(hot.status, 200);
  const hotStars = hot.body!.data.items.map((item: { stars: number }) => item.stars);
  assert.deepEqual(hotStars, [...hotStars].sort((a: number, b: number) => b - a));

  const android = await call(handler, '/v1/feed?category=android', { headers: auth(token) });
  assert.deepEqual(android.body!.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.notely]);
  const python = await call(handler, '/v1/feed?language=python', { headers: auth(token) });
  assert.deepEqual(python.body!.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.chat]);
  const empty = await call(handler, '/v1/feed?category=music', { headers: auth(token) });
  assert.equal(empty.body?.data.items.length, 0);

  const trending = await call(handler, '/v1/repos/trending?window=7d&limit=2');
  assert.equal(trending.status, 200);
  assert.equal(trending.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(trending.body?.data.items.length, 2);
  assert.equal((await call(handler, '/v1/repos/trending?window=bad')).status, 400);
  const fresh = await call(handler, '/v1/repos/new?category=android');
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body?.data.items.length, 1);
});

test('API: detail, sub-resources, viewer state, cache headers, and cover SVG', async () => {
  const { handler, ids } = await seedPublished();
  const { token } = await login(handler, 'device-detail-0001');
  const detail = await call(handler, '/v1/repos/acme/notely');
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.headers.get('cache-control'), 'public, max-age=300');
  const etag = detail.headers.get('etag');
  assert.ok(etag);
  assert.equal((await call(handler, '/v1/repos/acme/notely', { headers: { 'If-None-Match': etag! } })).status, 304);
  const data = detail.body!.data;
  assert.equal(data.repo_id, ids.notely);
  assert.equal(data.full_name, 'acme/notely');
  assert.equal(data.content.title_zh, 'notely');
  assert.equal(data.content.category, 'Android');
  assert.equal(data.content.model_id, 'rules-v1');
  assert.ok(data.content.highlights.length >= 1);
  assert.ok(data.content.features.length >= 1);
  const featureNames = new Set(data.content.features.map((item: { name: string }) => item.name));
  assert.ok(data.content.highlights.every((item: { name: string }) => !featureNames.has(item.name)));
  assert.ok(data.images.length >= 1);
  assert.equal(data.images[0].url.includes('raw.githubusercontent.com'), true);
  assert.equal(data.releases.length, 3);
  assert.equal(data.releases[0].tag, 'v1.2.0');
  assert.equal(data.releases[0].is_latest, true);
  assert.equal(data.releases[1].is_latest, false);
  assert.equal('scores' in data, false);
  assert.equal(data.links.github, 'https://github.com/acme/notely');
  assert.equal(data.readme.has_excerpt, true);
  assert.equal(data.viewer.bookmarked, false);
  assert.ok(data.similar.length >= 2);
  assert.ok(data.similar.every((item: { repo_id: string }) => item.repo_id !== ids.notely));

  const authedDetail = await call(handler, '/v1/repos/acme/notely', { headers: auth(token) });
  assert.equal(authedDetail.status, 200);
  assert.equal(authedDetail.headers.get('cache-control'), 'private, no-store');

  const readme = await call(handler, '/v1/repos/acme/notely/readme');
  assert.equal(readme.status, 200);
  assert.equal(readme.body?.data.html_allowed, false);
  assert.ok(readme.body?.data.summary_zh.includes('轻量开源笔记应用'));
  assert.ok(readme.body?.data.excerpt.includes('Notely'));
  const releases = await call(handler, '/v1/repos/acme/notely/releases');
  assert.equal(releases.body?.data.items.length, 3);
  assert.equal(releases.body?.data.items[0].is_latest, true);
  assert.equal(releases.body?.data.items[1].is_latest, false);
  const similar = await call(handler, '/v1/repos/acme/notely/similar');
  assert.ok(similar.body?.data.items.length >= 2);
  const stats = await call(handler, '/v1/repos/acme/notely/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.body?.data.items.length, 1);
  assert.match(stats.body?.data.items[0].week_start, /^\d{4}-\d{2}-\d{2}$/);

  const draftDetail = await call(handler, '/v1/repos/acme/lowconf');
  assert.equal(draftDetail.status, 404);
  assert.equal(draftDetail.body?.error.code, 'NOT_FOUND');
  const missing = await call(handler, '/v1/repos/acme/missing');
  assert.equal(missing.status, 404);
  const invalidName = await call(handler, '/v1/repos/acme/bad%24name');
  assert.equal(invalidName.status, 400);

  const cover = await call(handler, `/v1/covers/${ids.notely}.svg`);
  assert.equal(cover.status, 200);
  assert.equal(cover.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.ok(cover.headers.get('cache-control')?.includes('public'));
  assert.ok(cover.text.startsWith('<svg'));
  assert.ok(cover.text.includes('notely'));
  const coverEtag = cover.headers.get('etag')!;
  assert.equal((await call(handler, `/v1/covers/${ids.notely}.svg`, { headers: { 'If-None-Match': coverEtag } })).status, 304);
  assert.equal((await call(handler, '/v1/covers/unknown-id.svg')).status, 404);
});

test('API: search supports Chinese bigram FTS, single-char LIKE fallback, filters, and sorting', async () => {
  const { handler, ids } = await seedPublished();
  const zh = await call(handler, `/v1/search?q=${encodeURIComponent('笔记')}`);
  assert.equal(zh.status, 200, zh.text);
  assert.equal(zh.body?.data.mode, 'fts');
  assert.deepEqual(zh.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.notely]);

  const single = await call(handler, `/v1/search?q=${encodeURIComponent('笔')}`);
  assert.equal(single.status, 200);
  assert.equal(single.body?.data.mode, 'like');
  assert.deepEqual(single.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.notely]);

  const ascii = await call(handler, '/v1/search?q=cli');
  assert.equal(ascii.status, 200);
  assert.ok(ascii.body?.data.items.some((item: { repo_id: string }) => item.repo_id === ids.cli));
  const ai = await call(handler, '/v1/search?q=AI');
  assert.ok(ai.body?.data.items.some((item: { repo_id: string }) => item.repo_id === ids.chat));
  const draft = await call(handler, '/v1/search?q=lowconf');
  assert.equal(draft.body?.data.items.length, 0);
  const none = await call(handler, `/v1/search?q=${encodeURIComponent('完全不存在的关键词xyz')}`);
  assert.equal(none.body?.data.items.length, 0);

  const filtered = await call(handler, `/v1/search?q=${encodeURIComponent('笔记')}&category=android`);
  assert.deepEqual(filtered.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.notely]);
  const minStars = await call(handler, `/v1/search?q=${encodeURIComponent('工具')}&min_stars=2000&sort=stars`);
  const minIds = minStars.body!.data.items.map((item: { repo_id: string }) => item.repo_id);
  assert.ok(!minIds.includes(ids.notely));
  assert.ok(minIds.includes(ids.cli) && minIds.includes(ids.chat));
  const starValues = minStars.body!.data.items.map((item: { stars: number }) => item.stars);
  assert.deepEqual(starValues, [...starValues].sort((a: number, b: number) => b - a));
  const tooRecent = await call(handler, `/v1/search?q=${encodeURIComponent('工具')}&created_days=1`);
  assert.equal(tooRecent.body?.data.items.length, 0);
  const python = await call(handler, '/v1/search?q=AI&language=python');
  assert.ok(python.body?.data.items.some((item: { repo_id: string }) => item.repo_id === ids.chat));

  const pagedFirst = await call(handler, `/v1/search?q=${encodeURIComponent('工具')}&limit=1&sort=stars`);
  assert.equal(pagedFirst.body?.meta.has_more, true);
  const pagedSecond = await call(handler, `/v1/search?q=${encodeURIComponent('工具')}&limit=1&sort=stars&cursor=${pagedFirst.body!.meta.cursor}`);
  assert.notEqual(pagedFirst.body!.data.items[0].repo_id, pagedSecond.body!.data.items[0].repo_id);

  assert.equal((await call(handler, '/v1/search')).status, 400);
  assert.equal((await call(handler, '/v1/search?q=')).status, 400);
  assert.equal((await call(handler, `/v1/search?q=${'a'.repeat(101)}`)).status, 400);
  assert.equal((await call(handler, '/v1/search?q=cli&min_stars=abc')).status, 400);
  assert.equal((await call(handler, '/v1/search?q=cli&sort=weird')).status, 400);
  assert.equal((await call(handler, '/v1/search?q=cli&cursor=bad')).status, 400);
});

function githubSearchItem(id: number, fullName: string, overrides: Partial<SearchResultItem> = {}): SearchResultItem {
  const [owner, name] = fullName.split('/') as [string, string];
  return {
    id,
    full_name: fullName,
    name,
    owner: { login: owner },
    html_url: `https://github.com/${fullName}`,
    description: `${name} realtime GitHub project`,
    homepage: null,
    language: 'Zig',
    license: { spdx_id: 'MIT', name: 'MIT License' },
    topics: ['zig', 'cli'],
    default_branch: 'main',
    stargazers_count: 1200,
    forks_count: 50,
    open_issues_count: 5,
    archived: false,
    fork: false,
    is_template: false,
    created_at: '2025-06-01T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    pushed_at: '2026-12-20T00:00:00Z',
    ...overrides,
  };
}

test('API: search falls back to live GitHub results with cache, pagination, dedupe, and filters', async () => {
  const { db, ids } = await seedPublished();
  const calls: { query: string; options: Record<string, unknown> }[] = [];
  const github = {
    async searchRepositories(query: string, options: Record<string, unknown> = {}) {
      calls.push({ query, options });
      const page = Number(options.page ?? 0);
      if (query.startsWith('zig-lang')) {
        if (page === 0) return [githubSearchItem(999, 'acme/notely'), githubSearchItem(201, 'acme/zig-a', { stargazers_count: 4321, topics: ['zig', 'database'], description: '  Zig   database tool  ' })];
        if (page === 1) return [githubSearchItem(202, 'acme/zig-b')];
        return [];
      }
      if (query.startsWith('cli')) {
        if (page === 0) return [githubSearchItem(210, 'acme/cli-kit'), githubSearchItem(211, 'acme/fallback-1'), githubSearchItem(212, 'acme/fallback-2')];
        if (page === 1) return [githubSearchItem(213, 'acme/fallback-3')];
        return [];
      }
      return [];
    },
  };
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });

  const first = await call(handler, '/v1/search?q=zig-lang&limit=2');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body?.data.mode, 'github');
  assert.equal(first.body?.meta.fallback, 'github');
  assert.equal(first.body?.meta.has_more, true);
  assert.equal(first.body?.data.items.length, 1);
  const fallbackCard = first.body!.data.items[0];
  assert.equal(fallbackCard.repo_id, 'gh_201');
  assert.equal(fallbackCard.full_name, 'acme/zig-a');
  assert.equal(fallbackCard.title_zh, 'zig-a');
  assert.equal(fallbackCard.tagline_zh, 'Zig database tool');
  assert.equal(fallbackCard.language, 'Zig');
  assert.equal(fallbackCard.stars, 4321);
  assert.equal(fallbackCard.cover.storage_mode, 'generated');
  assert.deepEqual(fallbackCard.rank_reason, ['github_live']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.query, 'zig-lang archived:false');
  assert.deepEqual(calls[0]!.options, { perPage: 2, page: 0, sort: 'best-match' });

  const second = await call(handler, `/v1/search?q=zig-lang&limit=2&cursor=${first.body!.meta.cursor}`);
  assert.equal(second.status, 200, second.text);
  assert.equal(second.body?.data.mode, 'github');
  assert.deepEqual(second.body?.data.items.map((item: { repo_id: string }) => item.repo_id), ['gh_202']);
  assert.equal(second.body?.meta.has_more, false);
  assert.equal(second.body?.meta.fallback, 'github');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]!.options, { perPage: 2, page: 1, sort: 'best-match' });

  const cached = await call(handler, '/v1/search?q=zig-lang&limit=2');
  assert.equal(cached.status, 200);
  assert.equal(cached.body?.meta.fallback, 'cache');
  assert.equal(cached.body?.data.items[0].repo_id, 'gh_201');
  assert.equal(calls.length, 2);

  const filtered = await call(handler, '/v1/search?q=zig-filter&language=Zig&category=developer-tools&min_stars=100&max_stars=9000&created_days=30&sort=stars&limit=5');
  assert.equal(filtered.status, 200, filtered.text);
  assert.equal(filtered.body?.data.items.length, 0);
  assert.equal(filtered.body?.meta.has_more, false);
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.query, 'zig-filter language:Zig topic:developer-tools stars:>=100 stars:<=9000 created:>=2026-11-28 archived:false');
  assert.deepEqual(calls[2]!.options, { perPage: 5, page: 0, sort: 'stars' });

  const hybrid = await call(handler, '/v1/search?q=cli&limit=3');
  assert.equal(hybrid.status, 200, hybrid.text);
  assert.equal(hybrid.body?.data.mode, 'fts+github');
  assert.equal(hybrid.body?.meta.fallback, 'github');
  assert.equal(hybrid.body?.meta.has_more, true);
  const hybridIds = hybrid.body!.data.items.map((item: { repo_id: string }) => item.repo_id);
  assert.equal(hybridIds.length, 3);
  assert.equal(hybridIds[0], ids.cli);
  assert.ok(hybridIds.includes('gh_211') && hybridIds.includes('gh_212'));
  assert.ok(!hybridIds.includes('gh_210'));
  assert.ok(!hybridIds.includes('gh_999'));

  const hybridNext = await call(handler, `/v1/search?q=cli&limit=3&cursor=${hybrid.body!.meta.cursor}`);
  assert.equal(hybridNext.status, 200, hybridNext.text);
  assert.deepEqual(hybridNext.body?.data.items.map((item: { repo_id: string }) => item.repo_id), ['gh_213']);
  assert.equal(hybridNext.body?.meta.has_more, false);
});

test('API: search fallback degrades gracefully on GitHub errors and can be disabled', async () => {
  const { db } = await seedPublished();
  let calls = 0;
  const failingGithub = {
    async searchRepositories(): Promise<SearchResultItem[]> {
      calls++;
      throw new GitHubError('GitHub API 429: rate limit exceeded', 429, { rateLimited: true, retryAfterMs: 60_000 });
    },
  };
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github: failingGithub, now: () => FIXED_NOW } });
  const degraded = await call(handler, '/v1/search?q=unmatched-term');
  assert.equal(degraded.status, 200, degraded.text);
  assert.equal(degraded.body?.data.items.length, 0);
  assert.equal(degraded.body?.meta.fallback, 'error');
  assert.match(degraded.body?.meta.fallback_reason, /GitHub API 429/);
  assert.equal(degraded.body?.meta.has_more, false);
  assert.equal(calls, 1);

  const localOnError = await call(handler, '/v1/search?q=cli');
  assert.equal(localOnError.status, 200);
  assert.equal(localOnError.body?.data.items.length, 1);
  assert.equal(localOnError.body?.meta.fallback, 'error');
  assert.equal(localOnError.body?.data.items[0].full_name, 'acme/cli-kit');

  const disabledHandler = createApiHandler({ db, env: { APP_ENV: 'test', GITHUB_SEARCH_FALLBACK: '0', github: failingGithub, now: () => FIXED_NOW } });
  const disabled = await call(disabledHandler, '/v1/search?q=unmatched-other');
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body?.data.items.length, 0);
  assert.equal(disabled.body?.meta.fallback, undefined);
  assert.equal(calls, 2);
});

test('API: live search fallback detail is imported on demand and remains interactive', async () => {
  const { db } = await seedPublished();
  const detailFixture = makeRepo({
    id: 301,
    full_name: 'acme/live-detail',
    name: 'live-detail',
    language: 'Zig',
    description: 'Live detail tool for Zig projects',
    topics: ['zig', 'cli'],
    stargazers_count: 2500,
    forks_count: 120,
  });
  let searchCalls = 0;
  let getRepoCalls = 0;
  const github = {
    async searchRepositories() {
      searchCalls++;
      return [githubSearchItem(301, 'acme/live-detail', { language: 'Zig', description: 'Live detail tool for Zig projects', stargazers_count: 2500, forks_count: 120 })];
    },
    async getRepo(owner: string, name: string) {
      getRepoCalls++;
      assert.equal(`${owner}/${name}`, 'acme/live-detail');
      return detailFixture;
    },
  };
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });
  const { token } = await login(handler, 'device-live-detail');

  const search = await call(handler, '/v1/search?q=live-detail&limit=5');
  assert.equal(search.status, 200, search.text);
  assert.equal(search.body?.data.items[0].repo_id, 'gh_301');
  assert.equal(searchCalls, 1);
  const seen = await db.prepare('SELECT full_name_lower, github_id FROM github_search_items WHERE full_name_lower = ?').bind('acme/live-detail').first<{ full_name_lower: string; github_id: number }>();
  assert.deepEqual(seen, { full_name_lower: 'acme/live-detail', github_id: 301 });

  const unseen = await call(handler, '/v1/repos/acme/never-seen', { headers: auth(token) });
  assert.equal(unseen.status, 404);
  assert.equal(getRepoCalls, 0);

  const detail = await call(handler, '/v1/repos/acme/live-detail', { headers: auth(token) });
  assert.equal(detail.status, 200, detail.text);
  assert.equal(getRepoCalls, 1);
  assert.equal(detail.body?.data.repo_id, 'gh_301');
  assert.equal(detail.body?.data.full_name, 'acme/live-detail');
  assert.equal(detail.body?.data.stats.stars, 2500);
  assert.match(detail.body?.data.content.title_zh, /live-detail/);
  assert.equal(detail.body?.data.sections, undefined);
  assert.equal(detail.body?.data.viewer.liked, false);

  const cachedDetail = await call(handler, '/v1/repos/acme/live-detail', { headers: auth(token) });
  assert.equal(cachedDetail.status, 200);
  assert.equal(getRepoCalls, 1);

  const readme = await call(handler, '/v1/repos/acme/live-detail/readme');
  assert.equal(readme.status, 200, readme.text);
  assert.ok(readme.body?.data.summary_zh);
  const releases = await call(handler, '/v1/repos/acme/live-detail/releases');
  assert.equal(releases.status, 200);
  assert.deepEqual(releases.body?.data.items, []);

  const liked = await call(handler, '/v1/repos/gh_301/like', { method: 'PUT', headers: auth(token) });
  assert.equal(liked.status, 200, liked.text);
  assert.equal(liked.body?.data.liked, true);
  const followed = await call(handler, '/v1/follows/gh_301', { method: 'PUT', headers: auth(token) });
  assert.equal(followed.status, 200, followed.text);
  assert.equal(followed.body?.data.followed, true);
  const follows = await call(handler, '/v1/follows', { headers: auth(token) });
  assert.equal(follows.status, 200, follows.text);
  assert.ok(follows.body?.data.items.some((item: { repo_id: string }) => item.repo_id === 'gh_301'));

  const collections = await call(handler, '/v1/bookmark-collections', { headers: auth(token) });
  const defaultId = collections.body!.data.items[0].id;
  const bookmarked = await call(handler, '/v1/bookmarks/gh_301', jsonInit('PUT', { collection_ids: [defaultId] }, token));
  assert.equal(bookmarked.status, 200, bookmarked.text);
  const bookmarks = await call(handler, '/v1/bookmarks', { headers: auth(token) });
  assert.ok(bookmarks.body?.data.items.some((item: { repo_id: string }) => item.repo_id === 'gh_301'));
});

test('API: on-demand fallback detail surfaces upstream rate limits gracefully', async () => {
  const { db } = await seedPublished();
  const github = {
    async searchRepositories() {
      return [githubSearchItem(302, 'acme/limited-live')];
    },
    async getRepo(): Promise<never> {
      throw new GitHubError('GitHub API 429: rate limit exceeded', 429, { rateLimited: true, retryAfterMs: 45_000 });
    },
  };
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });
  await call(handler, '/v1/search?q=limited-live&limit=5');
  const detail = await call(handler, '/v1/repos/acme/limited-live');
  assert.equal(detail.status, 503, detail.text);
  assert.equal(detail.body?.error.code, 'UPSTREAM_LIMITED');
  assert.equal(detail.headers.get('retry-after'), '45');
});

test('API: authenticated reads survive session touch write failures', async () => {
  const { db, handler } = await seedPublished();
  const first = await call(handler, '/v1/auth/anonymous', jsonInit('POST', { device_id: 'device-readonly-quota' }));
  assert.equal(first.status, 200);
  const token = first.body!.data.token as string;
  const userId = first.body!.data.user_id as string;
  await db.prepare('UPDATE auth_sessions SET last_used_at = ? WHERE user_id = ?').bind(FIXED_NOW - 3_600_000, userId).run();
  const failingDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (sql.includes('UPDATE auth_sessions SET last_used_at')) {
            return {
              bind() {
                return {
                  async run() {
                    throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit.");
                  },
                };
              },
            };
          }
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const quotaHandler = createApiHandler({ db: failingDb, env: { now: () => FIXED_NOW } });
  const home = await call(quotaHandler, '/v1/feed/home', { headers: auth(token) });
  assert.equal(home.status, 200, JSON.stringify(home.body));
  const me = await call(quotaHandler, '/v1/me', { headers: auth(token) });
  assert.equal(me.status, 200, JSON.stringify(me.body));
});

test('API: bookmark collections, bookmarks, likes/follows, and strict user isolation', async () => {
  const { handler, ids } = await seedPublished();
  const alice = await login(handler, 'device-alice-0001');
  const bob = await login(handler, 'device-bob-00001');

  assert.equal((await call(handler, '/v1/bookmark-collections')).status, 401);
  const aliceCollections = (await call(handler, '/v1/bookmark-collections', { headers: auth(alice.token) })).body!.data.items;
  const defaultId = aliceCollections[0].id;

  const createBad = await call(handler, '/v1/bookmark-collections', jsonInit('POST', { name: '' }, alice.token));
  assert.equal(createBad.status, 400);
  const created = await call(handler, '/v1/bookmark-collections', jsonInit('POST', { name: '学习清单', icon: 'star' }, alice.token));
  assert.equal(created.status, 201);
  const studyId = created.body!.data.id;
  const dup = await call(handler, '/v1/bookmark-collections', jsonInit('POST', { name: '学习清单' }, alice.token));
  assert.equal(dup.status, 409);
  assert.equal(dup.body?.error.code, 'CONFLICT');
  const deleteDefault = await call(handler, `/v1/bookmark-collections/${defaultId}`, { method: 'DELETE', headers: auth(alice.token) });
  assert.equal(deleteDefault.status, 403);
  const rename = await call(handler, `/v1/bookmark-collections/${studyId}`, jsonInit('PATCH', { name: '待学习' }, alice.token));
  assert.equal(rename.status, 200);
  assert.equal(rename.body?.data.name, '待学习');

  const putEmpty = await call(handler, `/v1/bookmarks/${ids.notely}`, jsonInit('PUT', { collection_ids: [] }, alice.token));
  assert.equal(putEmpty.status, 400);
  const putMissing = await call(handler, `/v1/bookmarks/${ids.notely}`, jsonInit('PUT', { collection_ids: [defaultId] }, alice.token));
  assert.equal(putMissing.status, 200, putMissing.text);
  const putStudy = await call(handler, `/v1/bookmarks/${ids.notely}`, jsonInit('PUT', { collection_ids: [defaultId, studyId] }, alice.token));
  assert.equal(putStudy.status, 200);
  assert.deepEqual(new Set(putStudy.body!.data.collection_ids), new Set([defaultId, studyId]));
  const putUnknownRepo = await call(handler, '/v1/bookmarks/nope', jsonInit('PUT', { collection_ids: [defaultId] }, alice.token));
  assert.equal(putUnknownRepo.status, 404);

  const bookmarks = await call(handler, '/v1/bookmarks', { headers: auth(alice.token) });
  assert.equal(bookmarks.status, 200);
  assert.equal(bookmarks.body?.data.items.length, 1);
  assert.equal(bookmarks.body?.data.items[0].repo_id, ids.notely);
  const bookmarksStudy = await call(handler, `/v1/bookmarks?collection_id=${studyId}&sort=stars`, { headers: auth(alice.token) });
  assert.equal(bookmarksStudy.body?.data.items.length, 1);
  assert.equal((await call(handler, '/v1/bookmarks?sort=weird', { headers: auth(alice.token) })).status, 400);
  assert.equal((await call(handler, '/v1/bookmarks?collection_id=nope', { headers: auth(alice.token) })).status, 404);

  const collectionsAfter = (await call(handler, '/v1/bookmark-collections', { headers: auth(alice.token) })).body!.data.items;
  assert.equal(collectionsAfter.find((item: { id: string }) => item.id === defaultId).repo_count, 1);
  assert.equal(collectionsAfter.find((item: { id: string }) => item.id === studyId).repo_count, 1);

  const viewer = (await call(handler, '/v1/repos/acme/notely', { headers: auth(alice.token) })).body!.data.viewer;
  assert.equal(viewer.bookmarked, true);
  assert.deepEqual(new Set(viewer.bookmark_collection_ids), new Set([defaultId, studyId]));

  return (async () => {
    // Bob cannot see or mutate Alice's bookmarks/collections.
    const bobCollections = (await call(handler, '/v1/bookmark-collections', { headers: auth(bob.token) })).body!.data.items;
    assert.equal(bobCollections.length, 1);
    const bobDefault = bobCollections[0].id;
    assert.equal((await call(handler, '/v1/bookmarks', { headers: auth(bob.token) })).body!.data.items.length, 0);
    const bobUseAliceCollection = await call(handler, `/v1/bookmarks/${ids.notely}`, jsonInit('PUT', { collection_ids: [studyId] }, bob.token));
    assert.equal(bobUseAliceCollection.status, 403);
    const bobRenameAlice = await call(handler, `/v1/bookmark-collections/${studyId}`, jsonInit('PATCH', { name: 'hacked' }, bob.token));
    assert.equal(bobRenameAlice.status, 404);
    const bobDeleteAlice = await call(handler, `/v1/bookmark-collections/${studyId}`, { method: 'DELETE', headers: auth(bob.token) });
    assert.equal(bobDeleteAlice.status, 404);
    const bobRemoveAliceBookmark = await call(handler, `/v1/bookmarks/${ids.notely}`, { method: 'DELETE', headers: auth(bob.token) });
    assert.equal(bobRemoveAliceBookmark.body?.data.removed, 0);
    assert.equal((await call(handler, '/v1/bookmarks', { headers: auth(alice.token) })).body!.data.items.length, 1);
    // Bob's own bookmarking works independently.
    const bobPut = await call(handler, `/v1/bookmarks/${ids.cli}`, jsonInit('PUT', { collection_ids: [bobDefault] }, bob.token));
    assert.equal(bobPut.status, 200);
    assert.equal((await call(handler, '/v1/bookmarks', { headers: auth(bob.token) })).body!.data.items[0].repo_id, ids.cli);
    assert.equal((await call(handler, '/v1/bookmarks', { headers: auth(alice.token) })).body!.data.items.length, 1);

    const removeStudy = await call(handler, `/v1/bookmarks/${ids.notely}?collection_id=${studyId}`, { method: 'DELETE', headers: auth(alice.token) });
    assert.equal(removeStudy.body?.data.removed, 1);
    assert.equal((await call(handler, `/v1/bookmarks?collection_id=${studyId}`, { headers: auth(alice.token) })).body!.data.items.length, 0);
    assert.equal((await call(handler, `/v1/bookmarks?collection_id=${defaultId}`, { headers: auth(alice.token) })).body!.data.items.length, 1);
    const removeAll = await call(handler, `/v1/bookmarks/${ids.notely}`, { method: 'DELETE', headers: auth(alice.token) });
    assert.equal(removeAll.body?.data.removed, 1);
    const viewerAfter = (await call(handler, '/v1/repos/acme/notely', { headers: auth(alice.token) })).body!.data.viewer;
    assert.equal(viewerAfter.bookmarked, false);
    const removeBobCollection = await call(handler, `/v1/bookmark-collections/${studyId}`, { method: 'DELETE', headers: auth(alice.token) });
    assert.equal(removeBobCollection.status, 200);

    // Likes and follows.
    assert.equal((await call(handler, `/v1/repos/${ids.notely}/like`, { method: 'PUT' })).status, 401);
    const liked = await call(handler, `/v1/repos/${ids.notely}/like`, { method: 'PUT', headers: auth(alice.token) });
    assert.equal(liked.status, 200);
    assert.equal(liked.body?.data.liked, true);
    const followed = await call(handler, `/v1/follows/${ids.notely}`, { method: 'PUT', headers: auth(alice.token) });
    assert.equal(followed.status, 200);
    const detailLiked = (await call(handler, '/v1/repos/acme/notely', { headers: auth(alice.token) })).body!.data.viewer;
    assert.equal(detailLiked.liked, true);
    assert.equal(detailLiked.followed, true);
    const follows = await call(handler, '/v1/follows', { headers: auth(alice.token) });
    assert.deepEqual(follows.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.notely]);
    const meAfter = await call(handler, '/v1/me', { headers: auth(alice.token) });
    assert.deepEqual(meAfter.body?.data.stats, { bookmarks: 0, liked: 1, follows: 1, interests: 0 });
    assert.equal((await call(handler, `/v1/repos/${ids.notely}/like`, { method: 'DELETE', headers: auth(alice.token) })).body?.data.liked, false);
    assert.equal((await call(handler, `/v1/follows/${ids.notely}`, { method: 'DELETE', headers: auth(alice.token) })).body?.data.followed, false);
  })();
});

test('API: internal endpoints require secret, support review, takedown, enqueue, and metrics', async () => {
  const { db, handler, ids } = await seedPublished();
  assert.equal((await call(handler, '/internal/metrics/daily')).status, 403);
  assert.equal((await call(handler, '/internal/metrics/daily', { headers: auth('wrong-secret') })).status, 403);
  const noSecretHandler = createApiHandler({ db, env: { APP_ENV: 'test', now: () => FIXED_NOW } });
  assert.equal((await call(noSecretHandler, '/internal/metrics/daily', { headers: auth('test-secret') })).status, 403);
  const internal = { Authorization: 'Bearer test-secret' };

  const metrics = await call(handler, '/internal/metrics/daily', { headers: internal });
  assert.equal(metrics.status, 200, metrics.text);
  assert.equal(metrics.body?.data.feed_pool_count, 3);
  assert.equal(metrics.body?.data.approved_content_total, 3);
  assert.equal(metrics.body?.data.draft_queue, 1);
  assert.equal(metrics.body?.data.ai_usage.requests, 0);

  const queue = await call(handler, '/internal/content/queue?status=draft', { headers: internal });
  assert.equal(queue.status, 200);
  assert.equal(queue.body?.data.items.length, 1);
  assert.equal(queue.body?.data.items[0].repo_id, ids.lowconf);
  const lowconfContentId = queue.body!.data.items[0].id;
  const approve = await call(handler, '/internal/content/review', jsonInit('POST', { action: 'approve', content_id: lowconfContentId, note: '人工通过' }, 'test-secret'));
  assert.equal(approve.status, 200, approve.text);
  const detailLow = await call(handler, '/v1/repos/acme/lowconf');
  assert.equal(detailLow.status, 200);
  const queueAfter = await call(handler, '/internal/content/queue?status=draft', { headers: internal });
  assert.equal(queueAfter.body?.data.items.length, 0);

  const reject = await call(handler, '/internal/content/review', jsonInit('POST', { action: 'reject', content_id: lowconfContentId, note: '人工拒绝' }, 'test-secret'));
  assert.equal(reject.status, 200);
  assert.equal((await call(handler, '/v1/repos/acme/lowconf')).status, 404);

  const takedown = await call(handler, '/internal/content/review', jsonInit('POST', { action: 'takedown', full_name: 'acme/notely', note: '下架测试' }, 'test-secret'));
  assert.equal(takedown.status, 200, takedown.text);
  assert.equal((await call(handler, '/v1/repos/acme/notely')).status, 404);
  const searchAfter = await call(handler, `/v1/search?q=${encodeURIComponent('笔记')}`);
  assert.ok(!searchAfter.body!.data.items.some((item: { repo_id: string }) => item.repo_id === ids.notely));

  const enqueue = await call(handler, '/internal/tasks/enqueue', jsonInit('POST', { manual_repo: 'acme/new-proj' }, 'test-secret'));
  assert.equal(enqueue.status, 200, enqueue.text);
  assert.equal(enqueue.body?.data.created[0].owner, 'acme');
  const claimed = await call(handler, '/internal/tasks/claim', jsonInit('POST', { limit: 1 }, 'test-secret'));
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body?.data.tasks.length, 1);
  const taskId = claimed.body!.data.tasks[0].id;
  const completed = await call(handler, '/internal/tasks/complete', jsonInit('POST', { task_id: taskId, status: 'succeeded', result: { ok: true } }, 'test-secret'));
  assert.equal(completed.status, 200);
  assert.equal(completed.body?.data.status, 'succeeded');
  const tasks = await call(handler, '/internal/tasks?status=succeeded', { headers: internal });
  assert.ok(tasks.body?.data.items.some((item: { id: string }) => item.id === taskId));
  const missingTask = await call(handler, '/internal/tasks/complete', jsonInit('POST', { task_id: 'nope', status: 'succeeded' }, 'test-secret'));
  assert.equal(missingTask.status, 404);
});

test('API: unknown routes and malformed requests return unified error envelope', async () => {
  const { handler } = await seedPublished();
  const notFound = await call(handler, '/v1/unknown');
  assert.equal(notFound.status, 404);
  assert.equal(notFound.body?.error.code, 'NOT_FOUND');
  assert.ok(notFound.body?.error.request_id);
  assert.equal(notFound.body?.data, undefined);
  const wrongMethod = await call(handler, '/v1/health', { method: 'POST' });
  assert.equal(wrongMethod.status, 404);
  const malformedUrl = await call(handler, '/v1/repos/acme/%E0%A4%A');
  assert.equal(malformedUrl.status, 400);
});

test('API: interaction events are idempotent and impressions aggregate per user/day', async () => {
  const { db, handler, ids } = await seedPublished();
  const { token } = await login(handler, 'device-events-0001');
  assert.equal((await call(handler, '/v1/interactions', jsonInit('POST', { events: [] }))).status, 401);
  const badType = await call(handler, '/v1/interactions', jsonInit('POST', { events: [{ client_event_id: 'evt-1', type: 'hack', repo_id: ids.notely, ts: FIXED_NOW }] }, token));
  assert.equal(badType.status, 400);
  const tooMany = await call(handler, '/v1/interactions', jsonInit('POST', { events: Array.from({ length: 51 }, (_, i) => ({ client_event_id: `evt-many-${i}`, type: 'open', repo_id: ids.notely })) }, token));
  assert.equal(tooMany.status, 400);
  const first = await call(handler, '/v1/interactions', jsonInit('POST', { events: [{ client_event_id: 'evt-1', type: 'open', repo_id: ids.notely, source_page: 'home', session_id: 's-1', ts: FIXED_NOW }, { client_event_id: 'evt-2', type: 'read', repo_id: ids.notely, dwell_ms: 12500, session_id: 's-1', ts: FIXED_NOW + 12500 }] }, token));
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(first.body?.data, { accepted: 2, duplicates: 0 });
  const second = await call(handler, '/v1/interactions', jsonInit('POST', { events: [{ client_event_id: 'evt-2', type: 'read', repo_id: ids.notely }, { client_event_id: 'evt-3', type: 'bookmark', repo_id: ids.notely }] }, token));
  assert.deepEqual(second.body?.data, { accepted: 1, duplicates: 1 });
  const rows = await db.prepare('SELECT id, event_type, dwell_ms FROM user_interactions ORDER BY id').all<Record<string, unknown>>();
  assert.equal(rows.results.length, 3);
  assert.equal(rows.results.find((row) => row.id === 'evt-2')?.dwell_ms, 12500);

  assert.equal((await call(handler, '/v1/feed/impressions', jsonInit('POST', { session_id: 's-1', items: [] }))).status, 401);
  const imp1 = await call(handler, '/v1/feed/impressions', jsonInit('POST', { session_id: 's-1', items: [{ repo_id: ids.notely, position: 0, rank_reason: ['quality_high'], shown_at: FIXED_NOW }, { repo_id: ids.cli, position: 1, rank_reason: ['popular'], shown_at: FIXED_NOW }] }, token));
  assert.equal(imp1.status, 200, imp1.text);
  assert.equal(imp1.body?.data.accepted, 2);
  const imp2 = await call(handler, '/v1/feed/impressions', jsonInit('POST', { session_id: 's-2', items: [{ repo_id: ids.chat, position: 0, rank_reason: ['fresh'], shown_at: FIXED_NOW + 1000 }] }, token));
  assert.equal(imp2.body?.data.accepted, 1);
  const stored = await db.prepare('SELECT items_json, day_key FROM feed_impressions').first<{ items_json: string; day_key: string }>();
  const items = JSON.parse(stored!.items_json) as { repo_id: string }[];
  assert.equal(items.length, 3);
  assert.deepEqual(new Set(items.map((item) => item.repo_id)), new Set([ids.notely, ids.cli, ids.chat]));
  const badImp = await call(handler, '/v1/feed/impressions', jsonInit('POST', { session_id: 's-1', items: Array.from({ length: 51 }, (_, i) => ({ repo_id: ids.notely, position: i })) }, token));
  assert.equal(badImp.status, 400);
  const config = await call(handler, '/v1/config');
  assert.equal(config.body?.data.features.interactions, true);
});

test('API: discover browse supports channels, filters, sorting, and cursor validation', async () => {
  const { handler, ids } = await seedPublished();
  const base = await call(handler, '/v1/discover');
  assert.equal(base.status, 200, base.text);
  assert.equal(base.body?.data.mode, 'browse');
  assert.equal(base.body?.data.items.length, 3);
  assert.ok(base.headers.get('cache-control')?.includes('max-age=300'));

  const hot = await call(handler, '/v1/discover?channel=hot');
  const fresh = await call(handler, '/v1/discover?channel=new');
  assert.equal(hot.status, 200);
  assert.equal(fresh.status, 200);
  assert.equal(hot.body?.data.items.length, 3);
  assert.equal(fresh.body?.data.items.length, 3);

  const byLanguage = await call(handler, '/v1/discover?language=Python');
  assert.deepEqual(byLanguage.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.chat]);
  const byCategory = await call(handler, '/v1/discover?category=ai');
  assert.deepEqual(byCategory.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.chat]);
  const byStars = await call(handler, '/v1/discover?min_stars=5000&max_stars=8000&sort=stars');
  assert.deepEqual(byStars.body?.data.items.map((item: { repo_id: string }) => item.repo_id), [ids.chat, ids.cli]);
  const tooNew = await call(handler, '/v1/discover?created_days=30');
  assert.equal(tooNew.body?.data.items.length, 0);
  const recent = await call(handler, '/v1/discover?created_days=600');
  assert.equal(recent.body?.data.items.length, 3);

  const page1 = await call(handler, '/v1/discover?limit=2&sort=stars');
  assert.equal(page1.body?.data.items.length, 2);
  assert.equal(page1.body?.meta.has_more, true);
  const cursor = page1.body?.meta.cursor as string;
  assert.ok(cursor);
  const page2 = await call(handler, `/v1/discover?limit=2&sort=stars&cursor=${encodeURIComponent(cursor)}`);
  assert.equal(page2.body?.data.items.length, 1);
  assert.equal(page2.body?.meta.has_more, false);
  assert.equal(page2.body?.meta.cursor, null);
  assert.equal((await call(handler, `/v1/discover?limit=2&channel=hot&cursor=${encodeURIComponent(cursor)}`)).status, 400);
  assert.equal((await call(handler, '/v1/discover?channel=nope')).status, 400);
  assert.equal((await call(handler, '/v1/discover?sort=nope')).status, 400);
  assert.equal((await call(handler, '/v1/discover?cursor=not-a-cursor')).status, 400);
});
