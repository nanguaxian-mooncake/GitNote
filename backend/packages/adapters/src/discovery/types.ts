import type { Db } from '../db.ts';
import type { GitHubClient } from '../github.ts';
import type { SourceRow } from '../storage.ts';

export interface DiscoveryContext {
  db: Db;
  github: GitHubClient;
  now: number;
  runId: string;
  sourceId: string;
  sourceType: string;
  source: SourceRow | null;
  payload: Record<string, unknown>;
  params: Record<string, unknown>;
  categoryHint: string | null;
  page: number;
}

export interface DiscoveryResult {
  discovered: number;
  newRepos: number;
  duplicates: number;
  filtered: number;
  enqueued: number;
  apiCalls: number;
  query?: string;
  detail?: Record<string, unknown>;
  nextPage?: number;
  newTopics?: string[];
  skipped?: string;
}

export interface DiscoveryHandler {
  readonly types: string[];
  execute(ctx: DiscoveryContext): Promise<DiscoveryResult>;
}
