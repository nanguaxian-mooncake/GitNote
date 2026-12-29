import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, FIXED_NOW } from './helpers.ts';
import type { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { buildHomeFeed, listRecommendedCards, recommendationSummary } from '../packages/adapters/src/recommendation.ts';
import { recordExposures } from '../packages/adapters/src/storage.ts';
import { anonymousAuth, recordInteractions } from '../packages/adapters/src/api-store.ts';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';

const DAY = 86_400_000;

async function createUser(db: NodeSqliteD1, id: string, topics: string[] = [], personalized = true, weights: Record<string, number> = {}): Promise<string> {
  await db.prepare('INSERT INTO users (id, created_at, last_seen_at) VALUES (?, ?, ?)').bind(id, FIXED_NOW - 30 * DAY, FIXED_NOW).run();
  await db
    .prepare('INSERT INTO user_preferences (user_id, weights_json, onboarding_topics_json, personalized, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, JSON.stringify(weights), JSON.stringify(topics), personalized ? 1 : 0, FIXED_NOW)
    .run();
  return id;
}

let poolSeq = 1000;
interface PoolOpts {
  id?: string;
  category?: string;
  stars?: number;
  quality?: number;
  popularity?: number;
  growth?: number;
  delta?: number;
  language?: string;
  topics?: string[];
  createdAgeDays?: number;
  publishedAgeDays?: number;
  firstPublishedAgeDays?: number;
  lifecycle?: string;
  owner?: string;
  title?: string;
}

async function addPoolRepo(db: NodeSqliteD1, opts: PoolOpts = {}): Promise<{ id: string; fullName: string; category: string; owner: string }> {
  const idx = ++poolSeq;
  const category = opts.category ?? 'developer-tools';
  const owner = opts.owner ?? `owner${idx}`;
  const fullName = `${owner}/repo${idx}`;
  const id = opts.id ?? `pool-${idx}`;
  const name = `repo${idx}`;
  const createdAge = opts.createdAgeDays ?? 400;
  const publishedAge = opts.publishedAgeDays ?? 30;
  const firstPublishedAge = opts.firstPublishedAgeDays ?? publishedAge;
  const created = FIXED_NOW - createdAge * DAY;
  const published = FIXED_NOW - publishedAge * DAY;
  const firstPublished = FIXED_NOW - firstPublishedAge * DAY;
  const stars = opts.stars ?? 800;
  const topics = opts.topics ?? [category, 'open-source'];
  await db
    .prepare(
      `INSERT INTO repositories (id, github_id, owner_login, name, full_name, full_name_lower, html_url, language, topics_json, stars, forks, lifecycle, source, first_seen_at, repo_created_at, repo_pushed_at, last_synced_at, created_at, updated_at, candidate_status, evaluated_at, eval_version, eval_score, eval_verdict, discovery_count, last_discovered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 40, ?, 'test', ?, ?, ?, ?, ?, ?, 'recommended', ?, 'rules-v2', 75, 'recommend', 1, ?)`,
    )
    .bind(id, idx, owner, name, fullName, fullName.toLowerCase(), `https://github.com/${fullName}`, opts.language ?? 'TypeScript', JSON.stringify(topics), stars, opts.lifecycle ?? 'active', created, created, FIXED_NOW - DAY, FIXED_NOW, FIXED_NOW, FIXED_NOW, FIXED_NOW, FIXED_NOW)
    .run();
  await db
    .prepare(
      `INSERT INTO feed_pool (repo_id, category_slug, quality_score, popularity_score, lifecycle, published_at, title_zh, tagline_zh, lang, stars, topics_json, freshness_bucket, updated_at, growth_score, star_delta_7d, first_published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    )
    .bind(id, category, opts.quality ?? 72, opts.popularity ?? 55, opts.lifecycle ?? 'active', published, opts.title ?? `${name} 标题`, `${name} 简介`, opts.language ?? 'TypeScript', stars, JSON.stringify(topics), FIXED_NOW, opts.growth ?? 0, opts.delta ?? 0, firstPublished)
    .run();
  return { id, fullName, category, owner };
}

function allModuleIds(home: Awaited<ReturnType<typeof buildHomeFeed>>): string[] {
  return [...home.modules.flatMap((module) => module.items.map((item) => item.repo_id)), ...home.collections.flatMap((collection) => collection.items.map((item) => item.repo_id))];
}

test('recommendation: different interests produce different personalized results', async () => {
  const db = await setupDb();
  const design: string[] = [];
  const productivity: string[] = [];
  for (let i = 0; i < 14; i++) {
    design.push((await addPoolRepo(db, { category: 'design', quality: 84, popularity: 60, stars: 1200, topics: ['design', 'figma', 'ui-design'] })).id);
    productivity.push((await addPoolRepo(db, { category: 'productivity', quality: 84, popularity: 60, stars: 1200, topics: ['productivity', 'notes'] })).id);
  }
  const userA = await createUser(db, 'user-design', ['design']);
  const userB = await createUser(db, 'user-productivity', ['productivity']);

  const homeA = await buildHomeFeed(db, userA, { limit: 12 }, FIXED_NOW);
  const homeB = await buildHomeFeed(db, userB, { limit: 12 }, FIXED_NOW);
  assert.equal(homeA.personalization, 'personalized');
  assert.equal(homeB.personalization, 'personalized');
  const forYouA = homeA.modules.find((module) => module.id === 'for_you');
  const forYouB = homeB.modules.find((module) => module.id === 'for_you');
  assert.ok(forYouA && forYouB);
  assert.equal(forYouA!.items[0]!.category_slug, 'design');
  assert.equal(forYouB!.items[0]!.category_slug, 'productivity');
  assert.notEqual(forYouA!.items[0]!.repo_id, forYouB!.items[0]!.repo_id);
  assert.ok(forYouA!.items.slice(0, 4).every((item) => item.category_slug === 'design'));
  assert.ok(forYouB!.items.slice(0, 4).every((item) => item.category_slug === 'productivity'));
  assert.ok(forYouA!.items.some((item) => item.rank_reason.includes('interest:design')));

  // Explicit weights change ranking mode: discovery-heavy user gets more exploration/new influence while remaining valid.
  const userExplore = await createUser(db, 'user-explore', ['design'], true, { interest: 0.2, popularity: 0.2, discovery: 0.6 });
  const homeExplore = await buildHomeFeed(db, userExplore, { limit: 12 }, FIXED_NOW);
  assert.equal(homeExplore.personalization, 'personalized');
  assert.ok(homeExplore.modules.length > 0);

  // Cold start user falls back to catalog ordering.
  const cold = await createUser(db, 'user-cold', [], true);
  const homeCold = await buildHomeFeed(db, cold, { limit: 12 }, FIXED_NOW);
  assert.equal(homeCold.personalization, 'cold_start');
  const catalog = await listRecommendedCards(db, cold, { channel: 'recommend', limit: 12 }, FIXED_NOW);
  assert.equal(catalog.mode, 'catalog');
  assert.equal(catalog.personalization, 'cold_start');
  assert.equal(catalog.items[0]!.category_slug, 'design');
});

test('behavior signals: open/bookmark shift interests and consume items; hide lowers priority and removes item', async () => {
  const db = await setupDb();
  const designRepos: string[] = [];
  const prodRepos: string[] = [];
  for (let i = 0; i < 10; i++) {
    designRepos.push((await addPoolRepo(db, { category: 'design', quality: 80, popularity: 60, stars: 1000, topics: ['design', 'ui'] })).id);
    prodRepos.push((await addPoolRepo(db, { category: 'productivity', quality: 82, popularity: 60, stars: 1000, topics: ['productivity', 'notes'] })).id);
  }
  const user = await createUser(db, 'user-behavior', [], true);

  // Browsing a couple of design items creates behavior affinity and switches out of cold start.
  await recordInteractions(db, user, {
    events: [
      { client_event_id: 'open-1', type: 'open', repo_id: designRepos[0], ts: FIXED_NOW - 3600_000 },
      { client_event_id: 'read-1', type: 'read', repo_id: designRepos[1], dwell_ms: 9000, ts: FIXED_NOW - 3000_000 },
      { client_event_id: 'bookmark-1', type: 'bookmark', repo_id: designRepos[2], ts: FIXED_NOW - 2000_000 },
    ],
  }, FIXED_NOW);
  const summary = await recommendationSummary(db, user, FIXED_NOW);
  assert.equal(summary.has_signals, true);
  assert.deepEqual(summary.top_categories, ['design']);
  const affinity = (summary.interest_keys as { key: string; score: number }[]).find((item) => item.key === 'design');
  assert.ok(affinity && affinity.score > 0.5);

  const home = await buildHomeFeed(db, user, { limit: 12 }, FIXED_NOW);
  assert.equal(home.personalization, 'personalized');
  const forYou = home.modules.find((module) => module.id === 'for_you')!;
  assert.equal(forYou.items[0]!.category_slug, 'design');
  // Bookmarked repo is consumed and should not be shown again in modules.
  const shown = allModuleIds(home);
  assert.ok(!shown.includes(designRepos[2]!));
  // Continue through cursor: consumed item must not appear; bookmark boosted interest ranks design above productivity.
  const next = await buildHomeFeed(db, user, { limit: 12, cursor: home.cursor }, FIXED_NOW);
  const continuationIds = next.items.map((item) => item.repo_id);
  assert.ok(!shown.some((id) => continuationIds.includes(id)));
  assert.ok(!continuationIds.includes(designRepos[2]!));

  // Hide the top design repo: it disappears everywhere and design affinity is reduced.
  const hiddenId = forYou.items[0]!.repo_id;
  await recordInteractions(db, user, { events: [{ client_event_id: 'hide-1', type: 'hide', repo_id: hiddenId, ts: FIXED_NOW - 1000 }] }, FIXED_NOW);
  const afterHide = await buildHomeFeed(db, user, { limit: 12 }, FIXED_NOW);
  assert.ok(!allModuleIds(afterHide).includes(hiddenId));
  const nextAfterHide = await buildHomeFeed(db, user, { limit: 12, cursor: afterHide.cursor }, FIXED_NOW);
  assert.ok(!nextAfterHide.items.some((item) => item.repo_id === hiddenId));

  // Hide lowers the hidden category's affinity for a user whose preference comes from onboarding.
  const hideOnlyUser = await createUser(db, 'user-hide-only', ['design']);
  const beforeHideSummary = await recommendationSummary(db, hideOnlyUser, FIXED_NOW);
  const beforeHideAffinity = (beforeHideSummary.interest_keys as { key: string; score: number }[]).find((item) => item.key === 'design');
  await recordInteractions(db, hideOnlyUser, { events: [{ client_event_id: 'hide-only-1', type: 'hide', repo_id: designRepos[0], ts: FIXED_NOW - 1000 }] }, FIXED_NOW);
  const afterHideSummary = await recommendationSummary(db, hideOnlyUser, FIXED_NOW);
  const afterHideAffinity = (afterHideSummary.interest_keys as { key: string; score: number }[]).find((item) => item.key === 'design');
  assert.ok(beforeHideAffinity && beforeHideAffinity.score > 0.5);
  assert.ok((afterHideAffinity?.score ?? 0) < beforeHideAffinity!.score);

  // Hiding one item does not ban the whole category; other design items remain reachable.
  const hideOnlyHome = await buildHomeFeed(db, hideOnlyUser, { limit: 12 }, FIXED_NOW);
  const hideOnlyShown = allModuleIds(hideOnlyHome);
  assert.ok(!hideOnlyShown.includes(designRepos[0]!));
  assert.ok(hideOnlyShown.some((id) => designRepos.slice(1).includes(id)));
});

test('recommendation: recent exposures push items down but do not permanently hide them', async () => {
  const db = await setupDb();
  for (let i = 0; i < 2; i++) {
    await addPoolRepo(db, { id: `exposure-base-${i}`, category: 'design', quality: 70, popularity: 50, stars: 900, topics: ['design'] });
  }
  for (let i = 0; i < 12; i++) {
    await addPoolRepo(db, { id: `exposure-other-${i}`, category: i % 2 === 0 ? 'productivity' : 'developer-tools', quality: 70, popularity: 50, stars: 900, topics: ['productivity'] });
  }
  const target = await addPoolRepo(db, { id: 'exposure-target', category: 'design', quality: 82, popularity: 60, stars: 1000, topics: ['design'] });
  const competitor = await addPoolRepo(db, { id: 'exposure-competitor', category: 'design', quality: 82, popularity: 60, stars: 1000, topics: ['design'] });
  const user = await createUser(db, 'user-exposure', ['design']);
  await recordExposures(
    db,
    user,
    Array.from({ length: 5 }, (_, i) => ({ repo_id: target.id, slot: 'for_you', position: i, shown_at: FIXED_NOW - i * 3600_000 })),
    FIXED_NOW,
  );
  const feed = await listRecommendedCards(db, user, { channel: 'recommend', limit: 20 }, FIXED_NOW);
  const ids = feed.items.map((item) => item.repo_id);
  const targetIndex = ids.indexOf(target.id);
  const competitorIndex = ids.indexOf(competitor.id);
  assert.ok(targetIndex >= 0 && competitorIndex >= 0, `both repos should remain visible: ${JSON.stringify(ids)}`);
  assert.ok(competitorIndex < targetIndex, `expected competitor ${competitorIndex} before exposed target ${targetIndex}`);

  // After exposure window passes (14 days), the item can appear at its normal rank again.
  const later = await listRecommendedCards(db, user, { channel: 'recommend', limit: 20 }, FIXED_NOW + 15 * DAY);
  const laterIds = later.items.map((item) => item.repo_id);
  assert.ok(laterIds.includes(target.id));
  assert.ok(laterIds.includes(competitor.id));
  assert.ok(laterIds.indexOf(target.id) < laterIds.indexOf(competitor.id) || Math.abs(laterIds.indexOf(target.id) - laterIds.indexOf(competitor.id)) <= 1);
});

test('home: modules appear only with enough quality data, use mixed layouts, dedupe globally and paginate without duplicates', async () => {
  const db = await setupDb();
  // Empty feed: no empty modules or collections.
  const emptyUser = await createUser(db, 'home-empty', ['design']);
  const empty = await buildHomeFeed(db, emptyUser, { limit: 12 }, FIXED_NOW);
  assert.equal(empty.modules.length, 0);
  assert.equal(empty.collections.length, 0);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.cursor, null);
  assert.equal(empty.has_more, false);

  // Single item pool: modules stay hidden (< minimum), continuation exposes the item via cursor.
  await addPoolRepo(db, { id: 'single-item', category: 'design', quality: 70 });
  const singleFirst = await buildHomeFeed(db, emptyUser, { limit: 12 }, FIXED_NOW);
  assert.equal(singleFirst.modules.length, 0);
  assert.equal(singleFirst.collections.length, 0);
  assert.ok(singleFirst.cursor);
  const singleNext = await buildHomeFeed(db, emptyUser, { limit: 12, cursor: singleFirst.cursor }, FIXED_NOW);
  assert.deepEqual(singleNext.items.map((item) => item.repo_id), ['single-item']);
  assert.equal(singleNext.has_more, false);
  await db.prepare("DELETE FROM feed_pool WHERE repo_id = 'single-item'").run();
  await db.prepare("DELETE FROM repositories WHERE id = 'single-item'").run();

  // Build a pool that satisfies all five home modules.
  const categoryCycle = ['developer-tools', 'design', 'productivity', 'data', 'security', 'infrastructure', 'automation', 'networking', 'database', 'self-hosted', 'games', 'web'];
  for (let i = 0; i < 12; i++) {
    await addPoolRepo(db, { id: `old-high-${i}`, category: categoryCycle[i]!, quality: 100, popularity: 100, stars: 3000, growth: 0, createdAgeDays: 400, publishedAgeDays: 25, firstPublishedAgeDays: 25, owner: `oldowner${i}` });
  }
  for (let i = 0; i < 3; i++) {
    await addPoolRepo(db, { id: `trending-${i}`, category: 'android', quality: 72, popularity: 60, stars: 1500, growth: 85, delta: 45, createdAgeDays: 300, publishedAgeDays: 20, firstPublishedAgeDays: 20, owner: `trendowner${i}` });
  }
  await addPoolRepo(db, { id: 'emerging-1', category: 'education', quality: 62, popularity: 40, stars: 60, growth: 5, lifecycle: 'emerging', createdAgeDays: 20, publishedAgeDays: 5, firstPublishedAgeDays: 5, owner: 'emerging-owner-1' });
  await addPoolRepo(db, { id: 'emerging-2', category: 'system-tools', quality: 62, popularity: 40, stars: 70, growth: 5, lifecycle: 'emerging', createdAgeDays: 25, publishedAgeDays: 6, firstPublishedAgeDays: 6, owner: 'emerging-owner-2' });
  // Hidden gems (low stars, solid quality) — old enough not to land in just_discovered.
  const gemCategories = ['data', 'security', 'design', 'automation'];
  for (let i = 0; i < gemCategories.length; i++) {
    await addPoolRepo(db, { id: `gem-${i}`, category: gemCategories[i]!, quality: 58, popularity: 30, stars: 90, growth: 0, createdAgeDays: 350, publishedAgeDays: 80, firstPublishedAgeDays: 80, owner: `gemowner${i}` });
  }
  // Additional mid-quality items so "explore" has enough remaining candidates.
  for (let i = 0; i < 4; i++) {
    await addPoolRepo(db, { id: `extra-${i}`, category: ['system-tools', 'infrastructure', 'productivity', 'developer-tools'][i]!, quality: 54, popularity: 35, stars: 700, growth: 0, createdAgeDays: 380, publishedAgeDays: 70, firstPublishedAgeDays: 70, owner: `extraowner${i}` });
  }

  // Tail items stay for continuation pagination; low quality excludes them from collections.
  for (let i = 0; i < 10; i++) {
    await addPoolRepo(db, { id: `tail-${i}`, category: ['system-tools', 'infrastructure', 'networking'][i % 3]!, quality: 45, popularity: 25, stars: 400, growth: 0, createdAgeDays: 400, publishedAgeDays: 100, firstPublishedAgeDays: 100, owner: `tailowner${i}` });
  }

  const coldUser = await createUser(db, 'home-cold', [], true);
  const home = await buildHomeFeed(db, coldUser, { limit: 12 }, FIXED_NOW);
  assert.ok(home.cursor, 'fresh home should return a continuation cursor when tail items remain');
  assert.equal(home.personalization, 'cold_start');
  const moduleMap = new Map(home.modules.map((module) => [module.id, module]));
  for (const id of ['trending', 'for_you', 'just_discovered', 'hidden_gems', 'explore']) {
    const module = moduleMap.get(id);
    assert.ok(module, `missing module ${id}; got ${home.modules.map((m) => m.id + ':' + m.items.map((i) => i.repo_id).join('/')).join(' | ')}`);
    assert.ok(module!.items.length > 0, `empty module ${id}`);
    assert.ok(module!.title.length > 0 && module!.subtitle.length > 0);
  }
  assert.equal(home.modules[0]!.id, 'trending');
  assert.equal(moduleMap.get('trending')!.layout, 'compact');
  assert.equal(moduleMap.get('for_you')!.layout, 'grid');
  assert.equal(moduleMap.get('just_discovered')!.layout, 'featured');
  assert.equal(moduleMap.get('hidden_gems')!.layout, 'grid');
  assert.equal(moduleMap.get('explore')!.layout, 'grid');
  assert.ok(moduleMap.get('trending')!.items.every((item) => item.repo_id.startsWith('trending-')));
  assert.ok(moduleMap.get('just_discovered')!.items.every((item) => item.repo_id.startsWith('emerging-')));
  assert.ok(moduleMap.get('hidden_gems')!.items.every((item) => item.repo_id.startsWith('gem-') || item.repo_id.startsWith('extra-')));
  assert.ok(moduleMap.get('for_you')!.items.length <= 10);
  // Category diversity inside for_you.
  const perCategory = new Map<string, number>();
  for (const item of moduleMap.get('for_you')!.items) perCategory.set(item.category_slug, (perCategory.get(item.category_slug) ?? 0) + 1);
  assert.ok(Math.max(...perCategory.values()) <= 4);

  // Global uniqueness across modules and collections.
  const allShown = allModuleIds(home);
  assert.equal(new Set(allShown).size, allShown.length);
  assert.ok(home.collections.length <= 3);
  for (const collection of home.collections) {
    assert.equal(collection.layout, 'horizontal');
    assert.ok(collection.items.length >= 4);
  }
  for (const module of home.modules) {
    assert.ok(module.items.length >= 2);
  }

  // Continuation pagination: no overlap with first modules and no duplicate across pages.
  let cursor: string | null = home.cursor;
  const seen = new Set(allShown);
  let pages = 0;
  while (cursor && pages < 10) {
    const page = await buildHomeFeed(db, coldUser, { limit: 8, cursor }, FIXED_NOW);
    assert.equal(page.modules.length, 0);
    assert.equal(page.collections.length, 0);
    for (const item of page.items) {
      assert.ok(!seen.has(item.repo_id), `duplicate item across home pagination: ${item.repo_id}`);
      seen.add(item.repo_id);
    }
    cursor = page.cursor;
    pages++;
  }
  assert.equal(cursor, null);
  assert.ok(seen.size >= 20);

  // Invalid/tampered and mismatched cursors are rejected.
  await assert.rejects(() => buildHomeFeed(db, coldUser, { limit: 8, cursor: 'not-a-cursor' }, FIXED_NOW), /cursor/);
  await assert.rejects(() => buildHomeFeed(db, coldUser, { limit: 8, category: 'design', cursor: home.cursor }, FIXED_NOW), /cursor/);
});

test('home: dynamic editorial collections come from real inventory, avoid duplicates, and category concentration is diversified', async () => {
  const db = await setupDb();
  const categories = ['developer-tools', 'productivity', 'design', 'education', 'self-hosted', 'infrastructure'];
  for (let i = 0; i < 54; i++) {
    await addPoolRepo(db, {
      id: `collection-item-${i}`,
      category: categories[i % categories.length]!,
      quality: 66,
      popularity: 40,
      stars: 320,
      growth: 0,
      createdAgeDays: 400,
      publishedAgeDays: 4,
      firstPublishedAgeDays: 4,
      owner: `colowner${i}`,
    });
  }
  const user = await createUser(db, 'collection-user', ['android']);
  const home = await buildHomeFeed(db, user, { limit: 12 }, FIXED_NOW);
  assert.ok(home.collections.length >= 1 && home.collections.length <= 3);
  const slugs = home.collections.map((collection) => collection.slug);
  assert.ok(slugs.some((slug) => ['weekly_picks', 'rising_tools', 'indie_projects', 'selfhosted_picks', 'productivity_picks'].includes(slug)));
  const allShown = allModuleIds(home);
  assert.equal(new Set(allShown).size, allShown.length);
  for (const collection of home.collections) {
    assert.ok(collection.items.length >= 4 && collection.items.length <= 8);
    assert.ok(collection.items.every((item) => item.rank_reason.includes('collection')));
  }
  // With only android items, focus category dominates but for_you remains capped; here add android heavy pool to test cap.
  for (let i = 0; i < 14; i++) {
    await addPoolRepo(db, {
      id: `android-heavy-${i}`,
      category: 'android',
      quality: 95,
      popularity: 80,
      stars: 5000,
      topics: ['android', 'kotlin'],
      owner: `androidowner${i}`,
    });
  }
  for (let i = 0; i < 4; i++) {
    await addPoolRepo(db, { id: `design-tail-${i}`, category: 'design', quality: 60, popularity: 40, stars: 300, owner: `designtail${i}` });
  }
  const focused = await createUser(db, 'focus-android', ['android']);
  const focusedHome = await buildHomeFeed(db, focused, { limit: 12 }, FIXED_NOW);
  const forYou = focusedHome.modules.find((module) => module.id === 'for_you')!;
  const androidCount = forYou.items.filter((item) => item.category_slug === 'android').length;
  assert.ok(androidCount <= 4, `android items in for_you should be capped, got ${androidCount}`);
  assert.ok(forYou.items.some((item) => item.category_slug !== 'android'), 'for_you should mix other domains');
  const explore = focusedHome.modules.find((module) => module.id === 'explore');
  if (explore) {
    assert.ok(explore.items.some((item) => item.category_slug !== 'android'), 'explore should cross domains');
  }
});

test('home API: auth, featured modules response, cursor continuation, impressions and interactions work through HTTP', async () => {
  const db = await setupDb();
  for (let i = 0; i < 80; i++) {
    await addPoolRepo(db, { id: `api-item-${i}`, category: ['design', 'productivity', 'developer-tools'][i % 3]!, quality: 80 - (i % 5), stars: 500 + i * 40, growth: i < 6 ? 70 : 0, delta: i < 6 ? 20 : 0, publishedAgeDays: i % 3 === 0 ? 3 : 40, firstPublishedAgeDays: i % 3 === 0 ? 3 : 40, lifecycle: i % 3 === 0 ? 'emerging' : 'active', owner: `apiowner${i}` });
  }
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', now: () => FIXED_NOW } });
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await handler(new Request(`https://api.gitnote.test${path}`, init));
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  assert.equal((await call('/v1/feed/home')).status, 401);
  const authResult = await anonymousAuth(db, { device_id: 'home-api-device-01', app_version: '0.2.2', device_model: 'test' }, FIXED_NOW);
  const headers = { Authorization: `Bearer ${authResult.token}` };
  const first = await call('/v1/feed/home?limit=8', { headers });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.match(first.headers.get('cache-control') ?? '', /private/);
  assert.ok(Array.isArray(first.body.data.modules));
  assert.ok(Array.isArray(first.body.data.collections));
  assert.deepEqual(first.body.data.items, []);
  assert.equal(first.body.data.personalization, 'cold_start');
  assert.equal(first.body.data.algorithms.personalization, 'rules_v2');
  assert.ok(first.body.meta.cursor);
  assert.equal(first.body.meta.has_more, true);
  const shown = new Set<string>([
    ...first.body.data.modules.flatMap((module: any) => module.items.map((item: any) => item.repo_id)),
    ...first.body.data.collections.flatMap((collection: any) => collection.items.map((item: any) => item.repo_id)),
  ]);
  assert.ok(shown.size >= 3);

  const second = await call(`/v1/feed/home?limit=8&cursor=${encodeURIComponent(first.body.meta.cursor)}`, { headers });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.ok(Array.isArray(second.body.data.items));
  assert.ok(second.body.data.items.length > 0);
  for (const item of second.body.data.items) assert.ok(!shown.has(item.repo_id));

  assert.equal((await call('/v1/feed/home?cursor=bad', { headers })).status, 400);
  assert.equal((await call('/v1/feed/home?limit=999', { headers })).status, 400);

  // Feed channel endpoints still authenticate and serve cards.
  const legacy = await call('/v1/feed?limit=5', { headers });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.data.items.length, 5);

  // Record an impression and verify exposure storage.
  const firstItem = second.body.data.items[0];
  const imp = await call('/v1/feed/impressions', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 'home-session-1', items: [{ repo_id: firstItem.repo_id, position: 0, rank_reason: firstItem.rank_reason, shown_at: FIXED_NOW }] }) });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  const exposure = await db.prepare('SELECT repo_id, position FROM feed_exposures WHERE user_id = ?').bind(authResult.user_id).first<{ repo_id: string; position: number }>();
  assert.equal(exposure?.repo_id, firstItem.repo_id);

  // Bookmark a design item through interactions and check that the next home request is personalized and excludes consumed item.
  const designItem = second.body.data.items.find((item: any) => item.category_slug === 'design') ?? second.body.data.items[0];
  const interaction = await call('/v1/interactions', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [{ client_event_id: 'home-bookmark-1', type: 'bookmark', repo_id: designItem.repo_id, ts: FIXED_NOW }] }) });
  assert.equal(interaction.status, 200, JSON.stringify(interaction.body));
  const personalized = await call('/v1/feed/home?limit=10', { headers });
  assert.equal(personalized.status, 200);
  assert.equal(personalized.body.data.personalization, 'personalized');
  const personalizedIds = [
    ...personalized.body.data.modules.flatMap((module: any) => module.items.map((item: any) => item.repo_id)),
    ...personalized.body.data.collections.flatMap((collection: any) => collection.items.map((item: any) => item.repo_id)),
  ];
  assert.ok(!personalizedIds.includes(designItem.repo_id), 'bookmarked item should be consumed from fresh home modules');
  const personalizedForYou = personalized.body.data.modules.find((module: any) => module.id === 'for_you');
  assert.ok(personalizedForYou);
  assert.equal(personalizedForYou.items[0].category_slug, 'design');
});
