import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { anonymousAuth } from '../packages/adapters/src/api-store.ts';
import { processTasks } from '../packages/adapters/src/pipeline.ts';
import { getRepositoryByFullName } from '../packages/adapters/src/storage.ts';
import {
  FEATURED_ARTICLES_PROVIDER,
  FEATURED_EXPLAINER_PROVIDER,
  FEATURED_MONTHLY_PROVIDER,
  featuredSyncOverview,
  getFeaturedSyncState,
  hydrateFeaturedRepo,
  runFeaturedDueSchedules,
  scheduleFeaturedHydration,
  setFeaturedHydrationPaused,
  syncFeaturedArticles,
  syncFeaturedExplainerRepo,
  syncFeaturedMonthly,
} from '../packages/adapters/src/featured/sync.ts';
import {
  HelloGitHubAdapter,
  classifyArticleKind,
  extractGitHubReposFromMarkdown,
  parseHelloGitHubVolumeHtml,
} from '../packages/adapters/src/featured/hellogithub.ts';
import { FIXED_NOW, MockGitHub, makeDeps, makeReadme, makeRelease, makeRepo, setupDb } from './helpers.ts';
import type { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';

function jsonResponse(value: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } });
}

function htmlResponse(html: string, etag: string): Response {
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html', ETag: etag } });
}

function volumeHtml(issue: number, publishAt: string, categories: { name: string; items: { fullName: string; stars?: number }[] }[]): string {
  const data = categories.map((category) => ({
    category_name: category.name,
    items: category.items.map((item) => ({
      name: item.fullName.split('/')[1],
      full_name: item.fullName,
      github_url: `https://github.com/${item.fullName}`,
      stars: item.stars ?? 999,
      description: 'HelloGitHub 编辑简介（不应入库）',
    })),
  }));
  const nextData = {
    props: {
      pageProps: {
        volume: { success: true, total: issue, page_total: issue, current_num: issue, publish_at: publishAt, data },
      },
    },
  };
  return `<!DOCTYPE html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;
}

interface HelloFixture {
  volumes: Record<number, { lastmod: string; html: string; etag: string }>;
  articles: { aid: string; title: string; publish_at: string; author?: string; is_hot?: boolean }[];
  details: Record<string, string>;
  explainerTree: { path: string; sha: string; type: string }[];
  explainerReadme: string;
  explainerFiles: Record<string, string>;
  explainerCommits: Record<string, string>;
  periodicalFails?: boolean;
  articleIndexFails?: boolean;
  volumeStatusOverride?: Record<number, number>;
}

function defaultHelloFixture(): HelloFixture {
  return {
    volumes: {
      2: {
        lastmod: '2026-11-28T08:00:00',
        etag: '"vol-2"',
        html: volumeHtml(2, '2026-11-28T08:00:00', [
          { name: 'Python 项目', items: [{ fullName: 'acme/shared', stars: 10 }, { fullName: 'acme/extra', stars: 11 }] },
          { name: 'Go 项目', items: [{ fullName: 'acme/hotonly', stars: 12 }] },
        ]),
      },
      1: {
        lastmod: '2016-04-28T08:15:00',
        etag: '"vol-1"',
        html: volumeHtml(1, '2016-04-28T08:15:00', [{ name: '其它', items: [{ fullName: 'acme/legacy', stars: 5 }] }]),
      },
    },
    articles: [
      { aid: 'hot1', title: '本周很火的开源项目「GitHub 热点速览」', publish_at: '2026-12-01T08:00:00', author: '卤蛋', is_hot: false },
      { aid: 'site1', title: '一款笔记项目背后的故事', publish_at: '2026-11-20T08:00:00', author: '卤蛋', is_hot: true },
      { aid: 'empty1', title: '没有仓库的随笔', publish_at: '2026-10-01T08:00:00', author: '卤蛋' },
    ],
    details: {
      hot1: '## 1. 热门开源项目\n\n> GitHub 地址→[github.com/acme/shared](https://github.com/acme/shared)\n\n> GitHub 地址→[github.com/acme/hotonly](https://github.com/acme/hotonly)\n\n也提到 [HelloGitHub](https://github.com/521xueweihan/HelloGitHub) 与 [自身](https://github.com/HelloGitHub-Team/Article)。',
      site1: '> 项目地址：https://github.com/acme/siteonly\n\n更多链接 [self](https://github.com/HelloGitHub-Team/Article)。',
      empty1: '这是一篇没有 GitHub 仓库链接的文章。',
    },
    explainerTree: [
      { path: 'contents/Python/Demo/content.md', sha: 'blob-demo-1', type: 'blob' },
      { path: 'contents/Python/NoRepo/content.md', sha: 'blob-norepo-1', type: 'blob' },
      { path: 'README.md', sha: 'blob-readme', type: 'blob' },
    ],
    explainerReadme: '## 目录\n\n1. [Demo 讲解系列](contents/Python/Demo/content.md)\n2. [没有项目](contents/Python/NoRepo/content.md)\n',
    explainerFiles: {
      'contents/Python/Demo/content.md': '# Demo 讲解系列\n\n这里是 HelloGitHub 推出的讲解系列。\n\n> 项目地址：https://github.com/acme/shared\n\n正文内容不应入库。',
      'contents/Python/NoRepo/content.md': '# 没有项目\n\n这里没有 GitHub 项目地址。',
    },
    explainerCommits: {
      'contents/Python/Demo': '2021-06-23T02:57:56Z',
    },
  };
}

function makeHelloFetch(fixture: HelloFixture) {
  let calls = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    calls++;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const parsed = new URL(url);
    if (parsed.hostname === 'api.hellogithub.com') {
      if (parsed.pathname === '/v1/periodical/') {
        if (fixture.periodicalFails) return new Response('boom', { status: 502 });
        return jsonResponse({
          success: true,
          repo_total: 100,
          categories: [{ name: 'Python 项目' }],
          volumes: Object.entries(fixture.volumes).map(([num, value]) => ({ num: Number(num), lastmod: value.lastmod })),
        });
      }
      if (parsed.pathname === '/v1/article/') {
        if (fixture.articleIndexFails) return jsonResponse({ success: false });
        const sort = parsed.searchParams.get('sort_by') ?? 'last';
        const page = Number(parsed.searchParams.get('page') ?? '1');
        const rows = sort === 'hot' ? fixture.articles.filter((item) => item.is_hot) : fixture.articles;
        return jsonResponse({
          success: true,
          page,
          has_more: false,
          data: page === 1 ? rows.map((item) => ({ aid: item.aid, title: item.title, desc: '摘要', publish_at: item.publish_at, author: item.author ?? '卤蛋', is_hot: Boolean(item.is_hot), clicks_count: 1 })) : [],
        });
      }
      if (parsed.pathname.startsWith('/v1/article/')) {
        const aid = decodeURIComponent(parsed.pathname.slice('/v1/article/'.length));
        const summary = fixture.articles.find((item) => item.aid === aid);
        const content = fixture.details[aid];
        if (!summary || content === undefined) return jsonResponse({ detail: 'Not Found' }, {}).clone();
        return jsonResponse({ success: true, data: { aid, title: summary.title, desc: '摘要', content } });
      }
    }
    if (parsed.hostname === 'hellogithub.com') {
      const match = /^\/periodical\/volume\/(\d+)$/.exec(parsed.pathname);
      if (match) {
        const num = Number(match[1]);
        const override = fixture.volumeStatusOverride?.[num];
        if (override === 500) return new Response('server error', { status: 500 });
        const volume = fixture.volumes[num];
        if (!volume) return new Response('not found', { status: 404 });
        const etagHeader = headers['If-None-Match'] ?? headers['if-none-match'];
        if (etagHeader && etagHeader === volume.etag) return new Response(null, { status: 304, headers: { ETag: volume.etag } });
        return htmlResponse(volume.html, volume.etag);
      }
    }
    if (parsed.hostname === 'api.github.com' && parsed.pathname === '/repos/HelloGitHub-Team/Article/git/trees/master') {
      return jsonResponse({ tree: fixture.explainerTree, truncated: false });
    }
    if (parsed.hostname === 'api.github.com' && parsed.pathname === '/repos/HelloGitHub-Team/Article/commits') {
      const path = parsed.searchParams.get('path') ?? '';
      const date = fixture.explainerCommits[path];
      return jsonResponse(date ? [{ commit: { author: { date } } }] : []);
    }
    if (parsed.hostname === 'raw.githubusercontent.com') {
      const prefix = '/HelloGitHub-Team/Article/master/';
      if (parsed.pathname === `${prefix}README.md`) return new Response(fixture.explainerReadme, { status: 200 });
      if (parsed.pathname.startsWith(prefix)) {
        const filePath = decodeURIComponent(parsed.pathname.slice(prefix.length));
        const text = fixture.explainerFiles[filePath];
        if (text !== undefined) return new Response(text, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }
    return new Response('unexpected url ' + url, { status: 500 });
  };
  return { fetchImpl, getCalls: () => calls };
}

function makeGithub(): MockGitHub {
  const github = new MockGitHub();
  const fixtures = [
    { id: 501, full_name: 'acme/shared', description: '共享项目官方描述', language: 'Python', stars: 1234, forks: 56 },
    { id: 502, full_name: 'acme/extra', description: '额外项目', language: 'Go', stars: 300, forks: 30 },
    { id: 503, full_name: 'acme/hotonly', description: '热点文章项目', language: 'Rust', stars: 400, forks: 40 },
    { id: 504, full_name: 'acme/siteonly', description: '文章项目', language: 'TypeScript', stars: 500, forks: 50 },
    { id: 505, full_name: 'acme/legacy', description: '历史月刊项目', language: 'C', stars: 600, forks: 60 },
  ];
  for (const item of fixtures) {
    github.addFixture({
      repo: makeRepo({
        id: item.id,
        full_name: item.full_name,
        name: item.full_name.split('/')[1],
        owner: { login: 'acme' },
        description: item.description,
        language: item.language,
        stargazers_count: item.stars,
        forks_count: item.forks,
        html_url: `https://github.com/${item.full_name}`,
      }),
      readme: makeReadme('## Overview\n简介内容来自 GitHub README。\n'),
      releases: [makeRelease({ tag_name: 'v1.0.0' })],
    });
  }
  return github;
}

async function callApi(handler: (request: Request) => Promise<Response>, path: string, init: RequestInit = {}) {
  const response = await handler(new Request(`https://api.gitnote.test${path}`, init));
  const text = await response.text();
  let body: Record<string, any> | null = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

test('featured adapter: parses monthly volume HTML and rejects broken or empty structures', () => {
  const html = volumeHtml(129, '2026-12-28T08:10:42', [
    { name: 'Python 项目', items: [{ fullName: 'acme/a' }, { fullName: 'acme/b' }] },
    { name: 'Go 项目', items: [{ fullName: 'acme/a' }, { fullName: 'acme/c' }] },
  ]);
  const parsed = parseHelloGitHubVolumeHtml(html, 129);
  assert.equal(parsed.issueNumber, 129);
  assert.equal(parsed.publishAt, Date.parse('2026-12-28T08:10:42'));
  assert.deepEqual(parsed.items.map((item) => item.fullName), ['acme/a', 'acme/b', 'acme/c']);
  assert.equal(parsed.items[0]!.category, 'Python 项目');
  assert.equal(parsed.items[2]!.category, 'Go 项目');
  assert.equal(parsed.items[2]!.position, 2);
  assert.throws(() => parseHelloGitHubVolumeHtml('<html>changed</html>', 129), /缺少 __NEXT_DATA__/);
  const empty = volumeHtml(129, '2026-12-28T08:10:42', []);
  assert.throws(() => parseHelloGitHubVolumeHtml(empty, 129), /未解析到任何有效 GitHub 仓库/);
});

test('featured adapter: extracts repository links from articles and classifications', () => {
  const hot = '## 热门\n\n> GitHub 地址→[github.com/acme/shared](https://github.com/acme/shared)\n\n随机链接 [other](https://github.com/acme/side) 与 [self](https://github.com/HelloGitHub-Team/Article)';
  const repos = extractGitHubReposFromMarkdown(hot);
  assert.deepEqual(repos.map((item) => item.fullName), ['acme/shared']);
  const fallback = extractGitHubReposFromMarkdown('介绍 [repo](https://github.com/acme/foo) 和 [topics](https://github.com/topics/ai)', { preferredSlug: 'foo' });
  assert.deepEqual(fallback.map((item) => item.fullName), ['acme/foo']);
  assert.equal(classifyArticleKind('本周很火「GitHub 热点速览」', '正文'), 'weekly_hot');
  assert.equal(classifyArticleKind('项目故事', '这是 GitHub 热点速览 的文章'), 'weekly_hot');
  assert.equal(classifyArticleKind('项目故事', '普通讲解文章'), 'explainer');
});

test('featured adapter: monthly volume supports ETag 304 and article index dedupes sorts', async () => {
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const adapter = new HelloGitHubAdapter({ fetchImpl, token: 't' });
  const first = await adapter.fetchMonthlyVolume(2);
  assert.ok(!('notModified' in first));
  assert.equal(first.etag, '"vol-2"');
  const second = await adapter.fetchMonthlyVolume(2, { etag: '"vol-2"' });
  assert.deepEqual(second, { notModified: true });
  const index = await adapter.fetchArticleIndex();
  assert.equal(index.length, 3);
  assert.equal(index[0]!.aid, 'hot1');
});

test('featured sync: imports history, dedupes repos across sources, hydrates without touching home feed', async () => {
  const db = await setupDb();
  const github = makeGithub();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const now = () => FIXED_NOW;
  const options = { fetchImpl, token: 'test-token', maxVolumesPerRun: 10, maxDirsPerRun: 10 };

  const monthly = await syncFeaturedMonthly(db, options, FIXED_NOW);
  assert.equal(monthly.status, 'succeeded');
  assert.equal(monthly.collections_new, 2);
  assert.equal(monthly.entries_seen, 4);
  const articles = await syncFeaturedArticles(db, options, FIXED_NOW);
  assert.equal(articles.status, 'succeeded');
  assert.equal(articles.collections_new, 2);
  assert.equal(Number(articles.detail?.skipped_no_repos), 1);
  const explainer = await syncFeaturedExplainerRepo(db, options, FIXED_NOW);
  assert.equal(explainer.status, 'succeeded');
  assert.equal(explainer.collections_new, 1);
  assert.equal(Number(explainer.detail?.skipped_no_repos), 1);

  const entries = (await db.prepare('SELECT fe.repo_full_name_lower, fe.source_kind, fc.published_at FROM featured_entries fe JOIN featured_collections fc ON fc.id = fe.collection_id').all<Record<string, unknown>>()).results;
  const sharedEntries = entries.filter((row) => row.repo_full_name_lower === 'acme/shared');
  assert.equal(sharedEntries.length, 3);
  assert.deepEqual(new Set(sharedEntries.map((row) => row.source_kind)), new Set(['monthly', 'weekly_hot', 'explainer']));
  const repoCountBefore = Number((await db.prepare('SELECT COUNT(*) AS n FROM repositories').first<{ n: number }>())?.n ?? 0);
  assert.equal(repoCountBefore, 0, 'metadata sync must not create project entities without GitHub data');

  const schedule = await scheduleFeaturedHydration(db, FIXED_NOW, { dailyBudget: 50 });
  assert.equal(schedule.enqueued, 5, 'shared repo across 3 sources is hydrated once');
  const deps = makeDeps(github, { now });
  const processed = await processTasks(db, deps, { limit: 15 });
  assert.equal(processed.processed, 5);
  assert.equal(processed.succeeded, 5, JSON.stringify(processed.results));

  const repoCountAfter = Number((await db.prepare('SELECT COUNT(*) AS n FROM repositories').first<{ n: number }>())?.n ?? 0);
  assert.equal(repoCountAfter, 5);
  const sharedRepo = await getRepositoryByFullName(db, 'acme/shared');
  assert.ok(sharedRepo);
  assert.equal(sharedRepo!.stars, 1234, 'GitHub stars are primary instead of HelloGitHub stars');
  assert.equal(sharedRepo!.candidate_status, 'featured');
  const sharedLinks = (await db.prepare('SELECT DISTINCT repo_id FROM featured_entries WHERE repo_full_name_lower = ?').bind('acme/shared').all<{ repo_id: string }>()).results;
  assert.equal(sharedLinks.length, 1);
  assert.equal(sharedLinks[0]!.repo_id, sharedRepo!.id);
  const feedPool = await db.prepare('SELECT COUNT(*) AS n FROM feed_pool').first<{ n: number }>();
  assert.equal(Number(feedPool?.n ?? 0), 0, 'featured projects must not enter home feed');
  const approved = await db.prepare("SELECT COUNT(*) AS n FROM project_contents WHERE status = 'approved'").first<{ n: number }>();
  assert.equal(Number(approved?.n ?? 0), 5);
  const descLeak = await db.prepare("SELECT COUNT(*) AS n FROM project_contents WHERE summary_zh LIKE '%HelloGitHub 编辑简介%' OR title_zh LIKE '%编辑简介%'").first<{ n: number }>();
  assert.equal(Number(descLeak?.n ?? 0), 0, 'HelloGitHub editorial prose is never stored');
  const collection = await db.prepare("SELECT meta_json FROM featured_collections WHERE id = 'hg:monthly:2'").first<{ meta_json: string }>();
  assert.ok(!collection!.meta_json.includes('HelloGitHub 编辑简介'));

  // Re-hydrating the same repository must not create a second project entity or content.
  const again = await hydrateFeaturedRepo(db, deps, { fullName: 'acme/shared' }, {}, FIXED_NOW);
  assert.equal(again.status, 'hydrated');
  assert.equal(again.repo_id, sharedRepo!.id);
  assert.equal(again.content_created, false);
  const reposAfterAgain = Number((await db.prepare('SELECT COUNT(*) AS n FROM repositories').first<{ n: number }>())?.n ?? 0);
  assert.equal(reposAfterAgain, 5);

  // Existing project detail page works for featured repos and exposes source records.
  const handler = createApiHandler({ db });
  const detail = await callApi(handler, '/v1/repos/acme/shared');
  assert.equal(detail.status, 200);
  assert.equal(detail.body!.data.full_name, 'acme/shared');
  assert.equal(detail.body!.data.stats.stars, 1234);
  assert.ok(detail.body!.data.content.title_zh.length > 0);
  assert.equal(detail.body!.data.releases.length, 1, 'featured hydration persists GitHub releases');
  assert.equal(detail.body!.data.releases[0].tag, 'v1.0.0');
  assert.ok(detail.body!.data.images.length > 0, 'featured hydration persists validated images');
  assert.equal(detail.body!.data.images[0].storage_mode, 'external');
  assert.equal(detail.body!.data.stats.contributors_count, 32, 'featured hydration stores contributors');
  assert.equal(detail.body!.data.featured_sources.length, 3);
  assert.ok(detail.body!.data.featured_sources.some((item: any) => item.source_kind === 'monthly' && item.url === 'https://hellogithub.com/periodical/volume/2'));
  assert.ok(detail.body!.data.featured_sources.some((item: any) => item.source_kind === 'weekly_hot' && item.url === 'https://hellogithub.com/article/hot1'));
  assert.ok(detail.body!.data.featured_sources.some((item: any) => item.source_kind === 'explainer' && item.url.includes('HelloGitHub-Team/Article')));

  // Public channel API: meta, collections, feed filters, grouping and multi-source info.
  const meta = await callApi(handler, '/v1/featured/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.body!.data.attribution.provider, 'hellogithub');
  const monthlyMeta = meta.body!.data.sources.find((item: any) => item.kind === 'monthly');
  assert.equal(monthlyMeta.collections_count, 2);
  assert.equal(monthlyMeta.entries_count, 4);
  assert.equal(monthlyMeta.resolved_entries, 4);
  const weeklyMeta = meta.body!.data.sources.find((item: any) => item.kind === 'weekly_hot');
  assert.equal(weeklyMeta.collections_count, 1);
  const explainerMeta = meta.body!.data.sources.find((item: any) => item.kind === 'explainer');
  assert.equal(explainerMeta.collections_count, 2);
  assert.equal(meta.body!.data.latest_success_at !== null, true);

  const collections = await callApi(handler, '/v1/featured/collections?source=monthly&limit=10');
  assert.equal(collections.body!.data.items.length, 2);
  assert.equal(collections.body!.data.items[0].issue_number, 2);
  assert.equal(collections.body!.data.items[1].issue_number, 1);

  const monthlyFeed = await callApi(handler, '/v1/featured/feed?source=monthly&collection=hg%3Amonthly%3A2');
  assert.equal(monthlyFeed.status, 200);
  assert.equal(monthlyFeed.body!.data.collections.length, 1);
  const group = monthlyFeed.body!.data.collections[0];
  assert.equal(group.source_kind, 'monthly');
  assert.equal(group.issue_number, 2);
  assert.equal(group.items.length, 3);
  const sharedCard = group.items.find((item: any) => item.card.full_name === 'acme/shared');
  assert.ok(sharedCard);
  assert.equal(sharedCard.card.stars, 1234);
  assert.equal(sharedCard.source.issue_number, 2);
  assert.equal(sharedCard.source.url, 'https://hellogithub.com/periodical/volume/2');
  assert.equal(sharedCard.sources.length, 3, 'card exposes all collections that included the repo');

  const hotFeed = await callApi(handler, '/v1/featured/feed?source=weekly_hot');
  assert.equal(hotFeed.status, 200);
  assert.equal(hotFeed.body!.data.collections[0].source_kind, 'weekly_hot');
  assert.equal(hotFeed.body!.data.collections[0].title.includes('热点速览'), true);
  assert.equal(hotFeed.body!.data.collections[0].items.some((item: any) => item.card.full_name === 'acme/shared'), true);

  const explainerFeed = await callApi(handler, '/v1/featured/feed?source=explainer');
  assert.equal(explainerFeed.status, 200);
  const explainerCollections = explainerFeed.body!.data.collections;
  assert.ok(explainerCollections.some((item: any) => item.title === 'Demo 讲解系列' && item.url.includes('contents/Python/Demo/content.md')));
  assert.ok(explainerCollections.some((item: any) => item.title === '一款笔记项目背后的故事' && item.url === 'https://hellogithub.com/article/site1'));

  const allFeed = await callApi(handler, '/v1/featured/feed?source=all&limit=10');
  assert.equal(allFeed.status, 200);
  assert.ok(allFeed.body!.data.collections.length >= 5);
  const invalidSource = await callApi(handler, '/v1/featured/feed?source=unknown');
  assert.equal(invalidSource.status, 400);
  const missingCollection = await callApi(handler, '/v1/featured/feed?source=monthly&collection=hg%3Amonthly%3A999');
  assert.equal(missingCollection.status, 404);

  // Home feed / search must stay untouched for featured-only repositories.
  const auth = await anonymousAuth(db, { device_id: 'device-featured-test', app_version: '0.4.1', device_model: 'test' }, FIXED_NOW);
  const feed = await callApi(handler, '/v1/feed', { headers: { Authorization: `Bearer ${auth.token}` } });
  assert.equal(feed.status, 200);
  assert.equal(feed.body!.data.items.length, 0);
  const home = await callApi(handler, '/v1/feed/home', { headers: { Authorization: `Bearer ${auth.token}` } });
  assert.equal(home.status, 200);
  assert.equal(home.body!.data.items.length, 0);
  assert.equal(home.body!.data.modules.length, 0);
  const localSearch = await callApi(handler, '/v1/search?q=shared');
  assert.equal(localSearch.status, 200);
  assert.equal(localSearch.body!.data.items.length, 0);
});

test('featured feed: paginates collections with more than 100 resolved repository ids', async () => {
  const db = await setupDb();
  const contentSql = `INSERT INTO project_contents (id, repo_id, content_version, source_fingerprint, model_id, prompt_version, schema_version, status, title_zh, tagline_zh, summary_zh, features_json, highlights_json, use_cases_json, audience_json, tech_stack_json, category_slug, topics_json, reason_zh, evidence_json, confidence, generated_at, reviewed_at, created_at, updated_at)
    VALUES (?, ?, 1, ?, 'rules-v1', 'rules-v1', 'v1', 'approved', ?, ?, ?, '[]', '[]', '[]', '[]', '[]', 'developer-tools', '[]', '', '[]', 0.8, ?, ?, ?, ?)`;
  for (let issue = 1; issue <= 4; issue++) {
    const collectionId = `hg:monthly:${issue}`;
    await db
      .prepare(
        `INSERT INTO featured_collections (id, provider, source_kind, source_name, external_id, title, url, issue_number, published_at, entries_count, first_synced_at, last_synced_at)
         VALUES (?, 'hellogithub_monthly', 'monthly', 'HelloGitHub 月刊', ?, ?, ?, ?, ?, 30, ?, ?)`,
      )
      .bind(collectionId, String(issue), `HelloGitHub 第 ${issue} 期`, `https://hellogithub.com/periodical/volume/${issue}`, issue, FIXED_NOW - issue * 1000, FIXED_NOW, FIXED_NOW)
      .run();
    for (let index = 0; index < 30; index++) {
      const n = (issue - 1) * 30 + index;
      const repoId = `repo_chunk_${n}`;
      const fullName = `acme/chunk-${n}`;
      await db
        .prepare(
          `INSERT INTO repositories (id, github_id, owner_login, name, full_name, full_name_lower, html_url, description, language, default_branch, stars, forks, source, first_seen_at, created_at, updated_at)
           VALUES (?, ?, 'acme', ?, ?, ?, ?, '分页测试项目', 'TypeScript', 'main', 100, 10, 'hellogithub', ?, ?, ?)`,
        )
        .bind(repoId, 100000 + n, `chunk-${n}`, fullName, fullName, `https://github.com/${fullName}`, FIXED_NOW, FIXED_NOW, FIXED_NOW)
        .run();
      await db.prepare(contentSql).bind(`content_chunk_${n}`, repoId, `fp_${n}`, `分页项目 ${n}`, `简介 ${n}`, `摘要 ${n}`, FIXED_NOW, FIXED_NOW, FIXED_NOW, FIXED_NOW).run();
      await db
        .prepare(
          `INSERT INTO featured_entries (collection_id, repo_id, repo_full_name, repo_full_name_lower, source_kind, source_name, position, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, 'monthly', 'HelloGitHub 月刊', ?, ?, ?)`,
        )
        .bind(collectionId, repoId, fullName, fullName, index, FIXED_NOW, FIXED_NOW)
        .run();
    }
  }
  const handler = createApiHandler({ db });
  const monthly = await callApi(handler, '/v1/featured/feed?source=monthly&limit=4&items_limit=30');
  assert.equal(monthly.status, 200, JSON.stringify(monthly.body));
  assert.equal(monthly.body!.data.collections.length, 4);
  assert.equal(monthly.body!.data.collections[0].items.length, 30);
  assert.equal(monthly.body!.data.collections[3].items.length, 30);
  const all = await callApi(handler, '/v1/featured/feed?source=all&limit=20&items_limit=30');
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.equal(all.body!.data.collections.length, 4);
});

test('featured sync: incremental checks, parse failures and backoff are recorded without marking success', async () => {
  const db = await setupDb();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const baseOptions = { fetchImpl, token: 'test-token', maxVolumesPerRun: 10, maxDirsPerRun: 10 };

  const first = await syncFeaturedMonthly(db, baseOptions, FIXED_NOW);
  assert.equal(first.status, 'succeeded');
  const stateBefore = await getFeaturedSyncState(db, FEATURED_MONTHLY_PROVIDER);
  assert.equal(stateBefore!.consecutive_failures, 0);
  assert.equal(stateBefore!.last_success_at, FIXED_NOW);

  // Same index/lastmod: nothing is re-fetched, run succeeds without new collections.
  const second = await syncFeaturedMonthly(db, { ...baseOptions, maxVolumesPerRun: 10 }, FIXED_NOW + 60_000);
  assert.equal(second.status, 'succeeded');
  assert.equal(second.collections_seen, 0);
  assert.equal(second.entries_seen, 0);
  const lastSuccessBeforeFailure = (await getFeaturedSyncState(db, FEATURED_MONTHLY_PROVIDER))!.last_success_at;

  // New volume with broken HTML: run must fail, no empty collection is saved, last_success_at is preserved.
  fixture.volumes[3] = { lastmod: '2026-12-28T08:00:00', etag: '"vol-3"', html: '<html>Next.js changed</html>' };
  const failed = await syncFeaturedMonthly(db, baseOptions, FIXED_NOW + 120_000);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error_code, 'volume_html_missing_next_data');
  const stateFailed = await getFeaturedSyncState(db, FEATURED_MONTHLY_PROVIDER);
  assert.equal(stateFailed!.status, 'failed');
  assert.equal(stateFailed!.last_success_at, lastSuccessBeforeFailure);
  assert.equal(stateFailed!.consecutive_failures, 1);
  assert.ok((stateFailed!.next_run_at ?? 0) > FIXED_NOW + 120_000, 'failure schedules exponential backoff');
  assert.match(String(stateFailed!.last_error), /volume_html_missing_next_data/);
  const vol3 = await db.prepare("SELECT 1 AS ok FROM featured_collections WHERE id = 'hg:monthly:3'").first();
  assert.equal(vol3, null);
  const runs = (await db.prepare("SELECT status, error_code FROM featured_sync_runs WHERE provider = ? ORDER BY started_at DESC").bind(FEATURED_MONTHLY_PROVIDER).all<{ status: string; error_code: string | null }>()).results;
  assert.equal(runs[0]!.status, 'failed');
  assert.equal(runs[0]!.error_code, 'volume_html_missing_next_data');

  // Next due check skips while backoff is active, then retries after next_run_at.
  const skipped = await runFeaturedDueSchedules(db, baseOptions, FIXED_NOW + 180_000);
  assert.equal(skipped.find((item) => item.provider === FEATURED_MONTHLY_PROVIDER)!.ran, false);

  fixture.volumes[3] = {
    lastmod: '2026-12-28T08:00:00',
    etag: '"vol-3"',
    html: volumeHtml(3, '2026-12-28T08:00:00', [{ name: 'Rust 项目', items: [{ fullName: 'acme/extra' }] }]),
  };
  const retryAt = (stateFailed!.next_run_at ?? FIXED_NOW) + 1;
  const due = await runFeaturedDueSchedules(db, baseOptions, retryAt);
  const monthlyDue = due.find((item) => item.provider === FEATURED_MONTHLY_PROVIDER)!;
  assert.equal(monthlyDue.ran, true);
  assert.equal(monthlyDue.run!.status, 'succeeded');
  assert.equal(monthlyDue.run!.collections_new, 1);
  const stateRecovered = await getFeaturedSyncState(db, FEATURED_MONTHLY_PROVIDER);
  assert.equal(stateRecovered!.status, 'succeeded');
  assert.equal(stateRecovered!.consecutive_failures, 0);
  assert.equal(stateRecovered!.last_error, null);
  assert.equal(stateRecovered!.last_success_at, retryAt);

  // Article API structural failure must also fail loudly and never mark success.
  const articlesSuccessBefore = (await getFeaturedSyncState(db, FEATURED_ARTICLES_PROVIDER))?.last_success_at ?? null;
  fixture.articleIndexFails = true;
  const articlesFailed = await syncFeaturedArticles(db, baseOptions, FIXED_NOW + 300_000);
  assert.equal(articlesFailed.status, 'failed');
  assert.equal(articlesFailed.error_code, 'article_index_invalid');
  const articlesState = await getFeaturedSyncState(db, FEATURED_ARTICLES_PROVIDER);
  assert.equal(articlesState!.status, 'failed');
  assert.equal(articlesState!.last_success_at, articlesSuccessBefore);
  fixture.articleIndexFails = false;

  const explainerFailedFixture = defaultHelloFixture();
  explainerFailedFixture.explainerTree = [];
  explainerFailedFixture.explainerReadme = '';
  const failAdapter = new HelloGitHubAdapter({ fetchImpl: makeHelloFetch(explainerFailedFixture).fetchImpl, token: 't' });
  void failAdapter;
  const overview = await featuredSyncOverview(db);
  assert.ok(Array.isArray(overview.runs));
  assert.ok(overview.runs.some((run: any) => run.status === 'failed' && run.error_code === 'article_index_invalid'));
});

test('featured hydration: handles renamed and deleted repositories and respects daily budget', async () => {
  const db = await setupDb();
  const github = makeGithub();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const options = { fetchImpl, token: 'test-token', maxVolumesPerRun: 10 };
  // Volume with a repo that will be served under an old name (rename) and one that 404s.
  const html = volumeHtml(9, '2026-12-01T08:00:00', [{ name: '其它', items: [{ fullName: 'acme/oldname' }, { fullName: 'acme/gone' }, { fullName: 'acme/extra' }] }]);
  fixture.volumes[9] = { lastmod: '2026-12-01T08:00:00', etag: '"vol-9"', html };
  const sync = await syncFeaturedMonthly(db, options, FIXED_NOW);
  assert.equal(sync.status, 'succeeded');

  // Renamed repository: GitHub follows the old name and returns the canonical repository.
  const renamedRepo = makeRepo({ id: 901, full_name: 'acme/newname', name: 'newname', owner: { login: 'acme' }, description: '改名后的仓库', language: 'Go', stargazers_count: 77 });
  github.fixtures.set('acme/oldname', { repo: renamedRepo, readme: makeReadme(), releases: [makeRelease()], contributors: [] });
  // acme/gone is not registered in MockGitHub -> getRepo throws 404.

  const budgetOne = await scheduleFeaturedHydration(db, FIXED_NOW, { dailyBudget: 1 });
  assert.equal(budgetOne.enqueued, 1);
  assert.equal(budgetOne.usedToday, 0);
  const budgetExhausted = await scheduleFeaturedHydration(db, FIXED_NOW + 1000, { dailyBudget: 1 });
  assert.equal(budgetExhausted.enqueued, 0);
  assert.equal(budgetExhausted.usedToday, 1);
  const nextDay = await scheduleFeaturedHydration(db, FIXED_NOW + 86_400_000, { dailyBudget: 10 });
  assert.ok(nextDay.enqueued >= 2);

  const deps = makeDeps(github, { now: () => FIXED_NOW + 86_400_001 });
  const processed = await processTasks(db, deps, { limit: 20 });
  assert.ok(processed.succeeded >= 4);
  const renamed = await getRepositoryByFullName(db, 'acme/newname');
  assert.ok(renamed, 'renamed repository is stored with canonical name');
  const oldLinks = (await db.prepare('SELECT repo_id FROM featured_entries WHERE repo_full_name_lower = ?').bind('acme/oldname').all<{ repo_id: string | null }>()).results;
  assert.equal(oldLinks.length, 1);
  assert.equal(oldLinks[0]!.repo_id, renamed!.id);
  const goneEntry = await db.prepare('SELECT repo_id FROM featured_entries WHERE repo_full_name_lower = ?').bind('acme/gone').first<{ repo_id: string | null }>();
  assert.equal(goneEntry!.repo_id, null, 'deleted repository stays as unresolved source record');
  const goneRepo = await getRepositoryByFullName(db, 'acme/gone');
  assert.equal(goneRepo, null);
  const goneTasks = (await db.prepare("SELECT status, result_json FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND target_key = 'acme/gone'").all<{ status: string; result_json: string | null }>()).results;
  assert.equal(goneTasks.length, 1);
  assert.equal(goneTasks[0]!.status, 'succeeded');
  assert.match(String(goneTasks[0]!.result_json), /github_404/);
  // Deleted repo is not re-enqueued repeatedly.
  const later = await scheduleFeaturedHydration(db, FIXED_NOW + 2 * 86_400_000, { dailyBudget: 50 });
  assert.equal(later.enqueued, 0);
});

test('featured hydration: pause/resume, dead task retry, and accurate overview stats', async () => {
  const db = await setupDb();
  const github = makeGithub();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const sync = await syncFeaturedMonthly(db, { fetchImpl, token: 'test-token', maxVolumesPerRun: 10 }, FIXED_NOW);
  assert.equal(sync.status, 'succeeded');

  const handler = createApiHandler({ db, env: { ENGINE_SECRET: 'internal-secret' } });
  const pauseRes = await callApi(handler, '/internal/featured/hydration', {
    method: 'POST',
    headers: { Authorization: 'Bearer internal-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ paused: true }),
  });
  assert.equal(pauseRes.status, 200);
  assert.equal(pauseRes.body!.data.paused, true);
  const pausedSchedule = await scheduleFeaturedHydration(db, FIXED_NOW, { dailyBudget: 10 });
  assert.equal(pausedSchedule.paused, true);
  assert.equal(pausedSchedule.enqueued, 0);
  const deps = makeDeps(github, { now: () => FIXED_NOW });
  const blocked = await processTasks(db, deps, { limit: 5, excludeTaskTypes: ['FEATURED_HYDRATE'] });
  assert.equal(blocked.processed, 0);

  const resumeRes = await callApi(handler, '/internal/featured/hydration', {
    method: 'POST',
    headers: { Authorization: 'Bearer internal-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ paused: false }),
  });
  assert.equal(resumeRes.status, 200);
  assert.equal(resumeRes.body!.data.paused, false);
  const resumed = await scheduleFeaturedHydration(db, FIXED_NOW, { dailyBudget: 10 });
  assert.equal(resumed.enqueued, 4, 'resume allows pending candidates to be enqueued');

  const first = await db.prepare("SELECT id, target_key FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND status = 'pending' ORDER BY created_at ASC, id ASC LIMIT 1").first<{ id: string; target_key: string }>();
  await db.prepare("UPDATE collection_tasks SET status = 'dead', attempts = 4, last_error = 'GitHub API 429: rate limit', finished_at = ? WHERE id = ?").bind(FIXED_NOW, first!.id).run();
  const withinDay = await scheduleFeaturedHydration(db, FIXED_NOW + 6 * 3600_000, { dailyBudget: 50 });
  assert.equal(withinDay.enqueued, 0, 'recently dead task is not re-enqueued immediately');
  const nextDay = await scheduleFeaturedHydration(db, FIXED_NOW + 25 * 3600_000, { dailyBudget: 50 });
  assert.equal(nextDay.enqueued, 1, 'dead task is retried after cooldown');
  const retried = await db.prepare("SELECT idempotency_key FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND target_key = ? AND status = 'pending'").bind(first!.target_key).all<{ idempotency_key: string }>();
  assert.equal(retried.results.length, 1);
  assert.match(retried.results[0]!.idempotency_key, /:retry:/);

  const overview = await featuredSyncOverview(db);
  assert.equal(overview.total_repos, 4);
  assert.equal(overview.pending_repos, 4);
  assert.equal((overview.hydrate_control as any).paused, false);
  assert.ok(Number((overview.hydrate_tasks as any).dead ?? 0) >= 1);
  assert.ok(Number((overview.hydrate_failures as any)['GitHub API 429: rate limit'] ?? 0) >= 1);
});

test('featured hydration: internal batch endpoints enrich selected tasks only', async () => {
  const db = await setupDb();
  const github = makeGithub();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const sync = await syncFeaturedMonthly(db, { fetchImpl, token: 'test-token', maxVolumesPerRun: 10 }, FIXED_NOW);
  assert.equal(sync.status, 'succeeded');
  const deps = makeDeps(github, { now: () => FIXED_NOW });
  const handler = createApiHandler({ db, env: { ENGINE_SECRET: 'internal-secret', engineDeps: deps, now: () => FIXED_NOW } });
  const headers = { Authorization: 'Bearer internal-secret', 'Content-Type': 'application/json' };
  const schedule = await callApi(handler, '/internal/featured/hydration/schedule', {
    method: 'POST',
    headers,
    body: JSON.stringify({ daily_budget: 300, enqueue_limit: 300 }),
  });
  assert.equal(schedule.status, 200);
  assert.ok(schedule.body!.data.enqueued >= 4, 'schedule endpoint can enqueue a batch above the daily cron budget');
  const run = await callApi(handler, '/internal/featured/hydration/run', {
    method: 'POST',
    headers,
    body: JSON.stringify({ limit: 2 }),
  });
  assert.equal(run.status, 200);
  assert.equal(run.body!.data.processed, 2);
  assert.equal(run.body!.data.succeeded, 2);
  const releases = await db.prepare('SELECT COUNT(*) AS n FROM repository_releases').first<{ n: number }>();
  assert.ok(Number(releases?.n ?? 0) >= 2, 'batch hydration populates releases');
  const externalImages = await db.prepare("SELECT COUNT(*) AS n FROM project_images WHERE storage_mode = 'external' AND status = 'valid'").first<{ n: number }>();
  assert.ok(Number(externalImages?.n ?? 0) >= 2, 'batch hydration populates images');
});

test('featured cron: engine worker scheduled handler runs sync and queues hydration tasks', async () => {
  const db = await setupDb();
  const github = makeGithub();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  const worker = (await import('../apps/engine-worker/src/index.ts')).default;
  const env = {
    DB: db,
    APP_ENV: 'test',
    TASKS_PER_TICK: '6',
    DISCOVERY_SOURCES_PER_TICK: '0',
    DISCOVERY_TOPICS_PER_TICK: '0',
    FEATURED_SYNC_ENABLED: '1',
    FEATURED_VOLUMES_PER_RUN: '10',
    FEATURED_EXPLAINER_DIRS_PER_RUN: '10',
    FEATURED_HYDRATE_DAILY_BUDGET: '20',
    GITHUB_TOKEN: 'test-token',
    github: github.asClient(),
    fetchImpl,
    now: () => Date.now(),
  };
  await worker.scheduled({ cron: '0 3 * * *' } as ScheduledController, env as never);
  const collections = await db.prepare('SELECT source_kind, COUNT(*) AS n FROM featured_collections GROUP BY source_kind ORDER BY source_kind').all<{ source_kind: string; n: number }>();
  const counts = Object.fromEntries(collections.results.map((row) => [row.source_kind, Number(row.n)]));
  assert.equal(counts.monthly, 2);
  assert.equal(counts.weekly_hot, 1);
  assert.equal(counts.explainer, 2);
  const pendingTasks = await db.prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND status = 'pending'").first<{ n: number }>();
  assert.equal(Number(pendingTasks?.n ?? 0), 5, 'cron schedules featured hydration within daily budget');

  const runResponse = await worker.fetch(new Request('https://engine.test/run?limit=10', { method: 'POST' }), env as never);
  assert.equal(runResponse.status, 200);
  const body = await runResponse.json() as { data: { processed: { succeeded: number } } };
  assert.ok(body.data.processed.succeeded >= 5);
  const repos = await db.prepare('SELECT COUNT(*) AS n FROM repositories').first<{ n: number }>();
  assert.equal(Number(repos?.n ?? 0), 5);
  const feedPool = await db.prepare('SELECT COUNT(*) AS n FROM feed_pool').first<{ n: number }>();
  assert.equal(Number(feedPool?.n ?? 0), 0);
});

test('featured sync: existing home feed project keeps its recommendation state and source record', async () => {
  const db = await setupDb();
  const github = makeGithub();
  const fixture = defaultHelloFixture();
  const { fetchImpl } = makeHelloFetch(fixture);
  // Seed an existing project that is already published into the home feed.
  const nowMs = FIXED_NOW;
  const existing = await db
    .prepare(
      `INSERT INTO repositories (id, github_id, owner_login, name, full_name, full_name_lower, html_url, description, language, default_branch, stars, forks, source, first_seen_at, repo_created_at, repo_updated_at, repo_pushed_at, last_synced_at, created_at, updated_at, candidate_status)
       VALUES ('repo_existing', 501, 'acme', 'shared', 'acme/shared', 'acme/shared', 'https://github.com/acme/shared', '已有项目', 'Python', 'main', 100, 1, 'manual', ?, ?, ?, ?, ?, ?, ?, 'recommended')`,
    )
    .bind(nowMs, nowMs, nowMs, nowMs, nowMs, nowMs, nowMs)
    .run();
  void existing;
  await db
    .prepare(
      `INSERT INTO project_contents (id, repo_id, content_version, source_fingerprint, model_id, prompt_version, schema_version, status, title_zh, tagline_zh, summary_zh, features_json, highlights_json, use_cases_json, audience_json, tech_stack_json, category_slug, topics_json, reason_zh, evidence_json, confidence, generated_at, reviewed_at, created_at, updated_at)
       VALUES ('content_existing', 'repo_existing', 1, 'fp-existing', 'rules-v1', 'rules-v1', 'v1', 'approved', '已有中文标题', '已有中文简介', '已有摘要', '[]', '[]', '[]', '[]', '[]', 'developer-tools', '[]', '', '[]', 0.8, ?, ?, ?, ?)`,
    )
    .bind(nowMs, nowMs, nowMs, nowMs)
    .run();
  await db
    .prepare("INSERT INTO feed_pool (repo_id, category_slug, quality_score, popularity_score, lifecycle, published_at, title_zh, tagline_zh, lang, stars, topics_json, freshness_bucket, updated_at) VALUES ('repo_existing', 'developer-tools', 80, 60, 'active', ?, '已有中文标题', '已有中文简介', 'Python', 100, '[]', 0, ?)")
    .bind(nowMs, nowMs)
    .run();

  const options = { fetchImpl, token: 'test-token', maxVolumesPerRun: 10 };
  const monthly = await syncFeaturedMonthly(db, options, FIXED_NOW);
  assert.equal(monthly.status, 'succeeded');
  // Existing repo is immediately linked during metadata sync (dedupe by full_name_lower).
  const linked = await db.prepare("SELECT repo_id FROM featured_entries WHERE collection_id = 'hg:monthly:2' AND repo_full_name_lower = 'acme/shared'").first<{ repo_id: string | null }>();
  assert.equal(linked!.repo_id, 'repo_existing');

  const deps = makeDeps(github, { now: () => FIXED_NOW });
  const hydrated = await hydrateFeaturedRepo(db, deps, { fullName: 'acme/shared' }, {}, FIXED_NOW);
  assert.equal(hydrated.status, 'hydrated');
  assert.equal(hydrated.repo_id, 'repo_existing');
  assert.equal(hydrated.content_created, false, 'existing approved content is reused');
  const repo = await db.prepare("SELECT candidate_status, stars FROM repositories WHERE id = 'repo_existing'").first<{ candidate_status: string; stars: number }>();
  assert.equal(repo!.candidate_status, 'recommended');
  assert.equal(repo!.stars, 1234, 'GitHub metadata refreshes the shared repository entity');
  const pool = await db.prepare("SELECT title_zh FROM feed_pool WHERE repo_id = 'repo_existing'").first<{ title_zh: string }>();
  assert.equal(pool!.title_zh, '已有中文标题');
  const contents = await db.prepare("SELECT status FROM project_contents WHERE repo_id = 'repo_existing'").all<{ status: string }>();
  assert.equal(contents.results.length, 1);
  assert.equal(contents.results[0]!.status, 'approved');
});
