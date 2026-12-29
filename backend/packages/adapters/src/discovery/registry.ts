import { publicEventsDiscoveryHandler } from './events.ts';
import { searchDiscoveryHandler } from './search.ts';
import { similarDiscoveryHandler } from './similar.ts';
import { topicScanDiscoveryHandler } from './topics.ts';
import { trendingDiscoveryHandler } from './trending.ts';
import type { DiscoveryContext, DiscoveryHandler, DiscoveryResult } from './types.ts';

const handlers: DiscoveryHandler[] = [
  searchDiscoveryHandler,
  trendingDiscoveryHandler,
  topicScanDiscoveryHandler,
  publicEventsDiscoveryHandler,
  similarDiscoveryHandler,
];

const byType = new Map<string, DiscoveryHandler>();
for (const handler of handlers) {
  for (const type of handler.types) byType.set(type, handler);
}

export function hasDiscoveryHandler(sourceType: string): boolean {
  return byType.has(sourceType);
}

export async function runDiscoveryHandler(ctx: DiscoveryContext): Promise<DiscoveryResult> {
  const handler = byType.get(ctx.sourceType);
  if (!handler) {
    throw new Error(`不支持的发现源类型: ${ctx.sourceType}`);
  }
  return handler.execute(ctx);
}

export type { DiscoveryContext, DiscoveryResult };
