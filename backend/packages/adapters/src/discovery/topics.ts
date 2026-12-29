import { formatDateUtc } from '../../../engine-core/src/tasks.ts';
import { inferCategorySlug } from '../../../engine-core/src/content.ts';
import { addDynamicTopic, listTopicScans } from '../storage.ts';
import { assertSearchQuota, emptyResult, processSearchItems } from './shared.ts';
import type { DiscoveryContext, DiscoveryHandler, DiscoveryResult } from './types.ts';

export const topicScanDiscoveryHandler: DiscoveryHandler = {
  types: ['TOPIC_SCAN'],
  async execute(ctx: DiscoveryContext): Promise<DiscoveryResult> {
    await assertSearchQuota(ctx);
    const topic = typeof ctx.payload.topic === 'string' ? ctx.payload.topic.trim().toLowerCase() : typeof ctx.params.topic === 'string' ? ctx.params.topic.trim().toLowerCase() : '';
    if (!topic) return { ...emptyResult(), skipped: 'missing_topic' };
    const since = formatDateUtc(ctx.now - 45 * 86_400_000);
    const query = `topic:${topic} pushed:>=${since} stars:>=10 fork:false archived:false`;
    const page = Math.max(0, Number(ctx.page ?? 0));
    const perPage = 20;
    const before = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    const items = await ctx.github.searchRepositories(query, { perPage, page, sort: 'updated' });
    const after = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    const stats = await processSearchItems(ctx, items, { priority: 4, label: `topic:${topic}` });
    const existingTopics = new Set((await listTopicScans(ctx.db)).map((row) => row.topic));
    const discoveredTopics: string[] = [];
    for (const item of items) {
      for (const candidate of (item.topics ?? []).map((value) => value.toLowerCase()).slice(0, 6)) {
        if (discoveredTopics.length >= 2) break;
        if (existingTopics.has(candidate) || discoveredTopics.includes(candidate)) continue;
        if (!/^[a-z0-9][a-z0-9+#.-]{1,47}$/.test(candidate)) continue;
        const added = await addDynamicTopic(ctx.db, candidate, inferCategorySlug({ topics: [candidate], categoryHint: ctx.categoryHint ?? undefined }), ctx.now);
        if (added) discoveredTopics.push(candidate);
      }
      if (discoveredTopics.length >= 2) break;
    }
    const source = ctx.source as (typeof ctx.source & { max_pages?: number }) | null;
    const maxPages = Math.max(1, Math.min(Number(source?.max_pages ?? ctx.payload.max_pages ?? ctx.params.max_pages ?? 2), 3));
    return {
      ...stats,
      apiCalls: Math.max(1, after - before),
      query,
      nextPage: (page + 1) % maxPages,
      newTopics: discoveredTopics,
      detail: { topic, per_page: perPage, dynamic_topics_added: discoveredTopics },
    };
  },
};
