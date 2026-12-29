import { dayKeyUtc } from '../../../domain/src/time.ts';
import { enqueueTask, getRepositoryByFullName } from '../storage.ts';
import { assertCoreQuota, emptyResult } from './shared.ts';
import type { DiscoveryContext, DiscoveryHandler, DiscoveryResult } from './types.ts';

const RESERVED = new Set(['sponsors', 'explore', 'topics', 'trending', 'collections', 'events', 'marketplace', 'apps', 'orgs', 'enterprise', 'pricing', 'login', 'signup', 'join', 'settings', 'notifications', 'new', 'features', 'security', 'about', 'team', 'github', 'site', 'search']);

export const publicEventsDiscoveryHandler: DiscoveryHandler = {
  types: ['PUBLIC_EVENTS'],
  async execute(ctx: DiscoveryContext): Promise<DiscoveryResult> {
    await assertCoreQuota(ctx);
    const result = emptyResult();
    const perPage = Math.max(1, Math.min(Number(ctx.params.per_page ?? 30), 100));
    const maxPages = Math.max(1, Math.min(Number(ctx.params.max_pages ?? 1), 3));
    const page = Math.max(0, Number(ctx.page ?? 0)) % maxPages;
    const before = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    const events = await ctx.github.listPublicEvents(perPage, page);
    const after = (ctx.github as { requestCount?: number }).requestCount ?? 0;
    result.apiCalls = Math.max(1, after - before);
    const names: string[] = [];
    const seen = new Set<string>();
    for (const event of events) {
      const fullName = event.repo?.name;
      if (!fullName || !fullName.includes('/')) continue;
      const [owner, name] = fullName.split('/');
      if (!owner || !name || RESERVED.has(owner.toLowerCase())) continue;
      const lower = `${owner}/${name}`.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      names.push(`${owner}/${name}`);
      if (names.length >= 30) break;
    }
    result.discovered = names.length;
    for (const fullName of names) {
      const lower = fullName.toLowerCase();
      const existing = await getRepositoryByFullName(ctx.db, fullName);
      if (existing?.deleted_at) {
        result.filtered++;
        continue;
      }
      if (existing?.last_synced_at && ctx.now - existing.last_synced_at < 6 * 3_600_000) {
        result.duplicates++;
        continue;
      }
      const [owner, name] = fullName.split('/') as [string, string];
      const enqueued = await enqueueTask(
        ctx.db,
        {
          taskType: 'FETCH_REPO',
          targetType: 'repo',
          targetKey: lower,
          payload: { owner, name, source: ctx.sourceId || 'public_events', source_type: ctx.sourceType, discovery_run_id: ctx.runId, category_hint: ctx.categoryHint },
          priority: 4,
          idempotencyKey: `fetch:events:${lower}:${dayKeyUtc(ctx.now)}`,
        },
        ctx.now,
      );
      if (enqueued.enqueued) result.enqueued++;
      if (existing) result.duplicates++;
    }
    result.nextPage = (page + 1) % maxPages;
    result.query = `GET /events?per_page=${perPage}&page=${page + 1}`;
    result.detail = { events: events.length, max_pages: maxPages };
    return result;
  },
};
