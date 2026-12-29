import { dayKeyUtc } from '../../../domain/src/time.ts';
import type { SearchResultItem } from '../../../domain/src/types.ts';
import { getRepositoryById } from '../storage.ts';
import { assertCoreQuota, assertSearchQuota, emptyResult, processSearchItems, searchItemFromGitHub } from './shared.ts';
import type { DiscoveryContext, DiscoveryHandler, DiscoveryResult } from './types.ts';

const MAX_EXPANSIONS_PER_DAY = 12;

export const similarDiscoveryHandler: DiscoveryHandler = {
  types: ['SIMILAR_REPO'],
  async execute(ctx: DiscoveryContext): Promise<DiscoveryResult> {
    const result = emptyResult();
    const repoId = typeof ctx.payload.repo_id === 'string' ? ctx.payload.repo_id : '';
    const repo = repoId ? await getRepositoryById(ctx.db, repoId) : null;
    if (!repo || repo.deleted_at) return { ...result, skipped: 'repo_not_found' };
    if (repo.last_expanded_at && ctx.now - repo.last_expanded_at < 14 * 86_400_000) {
      return { ...result, skipped: 'recently_expanded' };
    }
    const dayStart = Date.parse(`${dayKeyUtc(ctx.now)}T00:00:00.000Z`);
    const usedToday = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM discovery_runs WHERE source_type = 'SIMILAR_REPO' AND started_at >= ?")
      .bind(dayStart)
      .first<{ n: number }>();
    if (Number(usedToday?.n ?? 0) >= MAX_EXPANSIONS_PER_DAY) {
      return { ...result, skipped: 'daily_expansion_budget' };
    }
    const before = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    const topics = JSON.parse(repo.topics_json || '[]') as string[];
    const topic = topics.find((value) => value && value.length >= 2) ?? null;
    const language = repo.language?.trim() || null;
    const parts = ['fork:false', 'archived:false', 'stars:>=5'];
    if (topic) parts.unshift(`topic:${topic}`);
    if (language) parts.push(`language:${language}`);
    const query = parts.join(' ');
    let searchItems: SearchResultItem[] = [];
    let searchCalls = 0;
    if (topic || language) {
      await assertSearchQuota(ctx);
      searchItems = await ctx.github.searchRepositories(query, { perPage: 10, page: 0, sort: 'updated' });
      searchCalls = 1;
    }
    let authorItems: SearchResultItem[] = [];
    let coreCalls = 0;
    if (typeof ctx.github.listUserRepos === 'function') {
      try {
        await assertCoreQuota(ctx);
        const owned = await ctx.github.listUserRepos(repo.owner_login, 5);
        authorItems = owned.map((item) => searchItemFromGitHub(item as never));
        coreCalls = 1;
      } catch {
        // Author expansion is optional; similar-topic search still works.
      }
    }
    const selfName = repo.full_name.toLowerCase();
    const combined: SearchResultItem[] = [];
    const seen = new Set<string>([selfName]);
    for (const item of [...searchItems, ...authorItems]) {
      const lower = item.full_name.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      combined.push(item);
      if (combined.length >= 12) break;
    }
    const stats = await processSearchItems(ctx, combined, { priority: 5, maxEnqueue: 10, label: 'similar_expansion' });
    await ctx.db.prepare('UPDATE repositories SET last_expanded_at = ?, updated_at = ? WHERE id = ?').bind(ctx.now, ctx.now, repo.id).run();
    const after = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    return {
      ...stats,
      apiCalls: Math.max(searchCalls, coreCalls, after - before),
      query,
      detail: { repo_id: repo.id, topic, language, author_candidates: authorItems.length },
    };
  },
};
