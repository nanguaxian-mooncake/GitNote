import { dayKeyUtc } from '../../../domain/src/time.ts';
import { applyBasicFilters } from '../../../engine-core/src/filters.ts';
import { parseTrendingHtml } from '../../../engine-core/src/trending.ts';
import { enqueueTask, getRepositoryByFullName } from '../storage.ts';
import { emptyResult } from './shared.ts';
import type { DiscoveryContext, DiscoveryHandler, DiscoveryResult } from './types.ts';

export const trendingDiscoveryHandler: DiscoveryHandler = {
  types: ['TRENDING_PAGE'],
  async execute(ctx: DiscoveryContext): Promise<DiscoveryResult> {
    const result = emptyResult();
    const since = typeof ctx.params.since === 'string' && ['daily', 'weekly', 'monthly'].includes(ctx.params.since)
      ? (ctx.params.since as 'daily' | 'weekly' | 'monthly')
      : 'daily';
    const language = typeof ctx.params.language === 'string' && ctx.params.language ? ctx.params.language : null;
    const before = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    const html = await ctx.github.fetchTrendingHtml(since, language);
    const after = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    const repos = parseTrendingHtml(html, since);
    const maxItems = Math.max(1, Math.min(Number(ctx.params.max_items ?? 20), 30));
    result.apiCalls = Math.max(1, after - before);
    result.discovered = repos.length;
    for (const repo of repos.slice(0, maxItems)) {
      const filter = applyBasicFilters({
        full_name: repo.full_name,
        name: repo.name,
        description: repo.description,
        topics: [],
        archived: false,
        fork: false,
        is_template: false,
      });
      if (!filter.pass || filter.isNonProject || filter.needsReview) {
        result.filtered++;
        continue;
      }
      const existing = await getRepositoryByFullName(ctx.db, repo.full_name);
      if (existing?.deleted_at) {
        result.filtered++;
        continue;
      }
      const targetKey = repo.full_name.toLowerCase();
      const enqueued = await enqueueTask(
        ctx.db,
        {
          taskType: 'FETCH_REPO',
          targetType: 'repo',
          targetKey,
          payload: {
            owner: repo.owner,
            name: repo.name,
            source: ctx.sourceId || 'trending',
            source_type: ctx.sourceType,
            discovery_run_id: ctx.runId,
            category_hint: ctx.categoryHint,
            trending: true,
            trending_since: since,
          },
          priority: 2,
          idempotencyKey: `fetch:trending:${targetKey}:${dayKeyUtc(ctx.now)}`,
        },
        ctx.now,
      );
      if (enqueued.enqueued) result.enqueued++;
      if (existing) result.duplicates++;
    }
    return result;
  },
};
