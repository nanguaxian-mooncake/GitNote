import { buildSearchQuery } from '../../../engine-core/src/tasks.ts';
import type { GitHubClient } from '../github.ts';
import { PipelineError } from '../errors.ts';
import { assertSearchQuota, processSearchItems } from './shared.ts';
import type { DiscoveryContext, DiscoveryHandler, DiscoveryResult } from './types.ts';

const SEARCH_TYPES = ['SEARCH_TOPIC_NEW', 'SEARCH_TOPIC_TOP', 'SEARCH_LANGUAGE_ACTIVE', 'SEARCH_KEYWORD', 'SEARCH_GROWTH'];

export const searchDiscoveryHandler: DiscoveryHandler = {
  types: SEARCH_TYPES,
  async execute(ctx: DiscoveryContext): Promise<DiscoveryResult> {
    await assertSearchQuota(ctx);
    const query = buildSearchQuery(ctx.sourceType, { ...ctx.params, category_slug: ctx.categoryHint }, ctx.now);
    if (!query) throw new PipelineError('发现源缺少查询参数', { retryable: false });
    const perPage = Math.max(1, Math.min(Number(ctx.params.per_page ?? 20), 30));
    const page = Math.max(0, Number(ctx.page ?? 0));
    const sortParam = typeof ctx.params.sort === 'string' ? ctx.params.sort : ctx.sourceType === 'SEARCH_TOPIC_TOP' ? 'stars' : 'updated';
    const sort = sortParam === 'stars' || sortParam === 'updated' || sortParam === 'best-match' ? sortParam : 'updated';
    const before = (ctx.github as GitHubClient & { requestCount?: number }).requestCount ?? 0;
    const items = await ctx.github.searchRepositories(query, { perPage, page, sort });
    const after = (ctx.github as GitHubClient & { requestCount?: number }).requestCount ?? 0;
    const stats = await processSearchItems(ctx, items, { priority: 3 });
    const maxPages = Math.max(1, Math.min(Number(ctx.params.max_pages ?? 1), 3));
    return {
      ...stats,
      apiCalls: Math.max(1, after - before),
      query,
      nextPage: (page + 1) % maxPages,
      detail: { per_page: perPage, sort, max_pages: maxPages },
    };
  },
};
