import type { SearchResultItem } from '../../../domain/src/types.ts';
import { dayKeyUtc } from '../../../domain/src/time.ts';
import { assessCandidateMetadata, candidateMetadataFromSearchItem } from '../../../engine-core/src/quality.ts';
import { quotaAllows } from '../../../engine-core/src/quota.ts';
import { PipelineError } from '../errors.ts';
import {
  enqueueTask,
  getQuotaState,
  recordRepositoryDiscovery,
  upsertRepository,
} from '../storage.ts';
import type { RepoInput } from '../storage.ts';
import type { DiscoveryContext, DiscoveryResult } from './types.ts';

export async function assertSearchQuota(ctx: DiscoveryContext): Promise<void> {
  const state = await getQuotaState(ctx.db, 'github_search');
  if (!quotaAllows(state, 'github_search', ctx.now)) {
    const until = state?.blocked_until && state.blocked_until > ctx.now ? state.blocked_until : state?.reset_at && state.reset_at > ctx.now ? state.reset_at : ctx.now + 60_000;
    throw new PipelineError('GitHub github_search 配额/限流保护中，稍后重试', { retryable: true, retryAfterMs: Math.max(1000, until - ctx.now) });
  }
}

export async function assertCoreQuota(ctx: DiscoveryContext): Promise<void> {
  const state = await getQuotaState(ctx.db, 'github_core');
  if (!quotaAllows(state, 'github_core', ctx.now)) {
    const until = state?.blocked_until && state.blocked_until > ctx.now ? state.blocked_until : state?.reset_at && state.reset_at > ctx.now ? state.reset_at : ctx.now + 60_000;
    throw new PipelineError('GitHub github_core 配额/限流保护中，稍后重试', { retryable: true, retryAfterMs: Math.max(1000, until - ctx.now) });
  }
}

export function repoInputFromSearchItem(item: SearchResultItem): RepoInput {
  const spdx = item.license?.spdx_id && item.license.spdx_id !== 'NOASSERTION' ? item.license.spdx_id : null;
  return {
    github_id: item.id,
    owner_login: item.owner.login,
    name: item.name,
    full_name: item.full_name,
    html_url: item.html_url,
    description: item.description ?? null,
    homepage: item.homepage ?? null,
    language: item.language ?? null,
    license_spdx: spdx,
    license_name: item.license?.name ?? null,
    license_url: spdx ? `https://github.com/${item.full_name}/blob/${item.default_branch ?? 'main'}/LICENSE` : null,
    topics: item.topics ?? [],
    default_branch: item.default_branch ?? 'main',
    stars: item.stargazers_count,
    forks: item.forks_count,
    open_issues: item.open_issues_count,
    archived: item.archived,
    is_fork: item.fork,
    is_template: item.is_template ?? false,
    repo_created_at: item.created_at ? Date.parse(item.created_at) || null : null,
    repo_updated_at: item.updated_at ? Date.parse(item.updated_at) || null : null,
    repo_pushed_at: item.pushed_at ? Date.parse(item.pushed_at) || null : null,
  };
}

export function searchItemFromGitHub(repo: {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  html_url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  license: { spdx_id: string | null; name: string | null } | null;
  topics?: string[];
  default_branch?: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  archived: boolean;
  fork?: boolean;
  is_template?: boolean;
  created_at: string;
  updated_at: string;
  pushed_at: string | null;
}): SearchResultItem {
  return {
    id: repo.id,
    full_name: repo.full_name,
    name: repo.name,
    owner: { login: repo.owner.login },
    html_url: repo.html_url,
    description: repo.description,
    homepage: repo.homepage,
    language: repo.language,
    license: repo.license,
    topics: repo.topics ?? [],
    default_branch: repo.default_branch ?? 'main',
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
    open_issues_count: repo.open_issues_count,
    archived: repo.archived,
    fork: Boolean(repo.fork),
    is_template: repo.is_template ?? false,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
  };
}

export interface ProcessSearchStats {
  discovered: number;
  newRepos: number;
  duplicates: number;
  filtered: number;
  enqueued: number;
}

export async function processSearchItems(
  ctx: DiscoveryContext,
  items: SearchResultItem[],
  options: { priority?: number; maxEnqueue?: number; label?: string } = {},
): Promise<ProcessSearchStats> {
  const stats: ProcessSearchStats = { discovered: items.length, newRepos: 0, duplicates: 0, filtered: 0, enqueued: 0 };
  // Backpressure: when evaluation/content queues are already deep, accept fewer items per scan
  // so new discoveries enter gradually instead of bursting GitHub core quota and AI work.
  const pending = await ctx.db
    .prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type IN ('FETCH_REPO', 'AI_GENERATE') AND status IN ('pending', 'running')")
    .first<{ n: number }>();
  const pendingCount = Number(pending?.n ?? 0);
  const backpressureCap = pendingCount >= 80 ? 4 : pendingCount >= 40 ? 8 : 30;
  const maxEnqueue = Math.min(options.maxEnqueue ?? 30, backpressureCap);
  for (const item of items) {
    const metadata = assessCandidateMetadata(candidateMetadataFromSearchItem(item, ctx.now), ctx.now);
    if (!metadata.pass || metadata.needsReview) {
      stats.filtered++;
      continue;
    }
    const upserted = await upsertRepository(ctx.db, repoInputFromSearchItem(item), { source: ctx.sourceId || ctx.sourceType, now: ctx.now });
    if (upserted.row.deleted_at) {
      stats.filtered++;
      continue;
    }
    if (upserted.isNew) stats.newRepos++;
    else stats.duplicates++;
    await recordRepositoryDiscovery(ctx.db, {
      repoId: upserted.id,
      sourceId: ctx.sourceId || ctx.sourceType,
      sourceType: ctx.sourceType,
      runId: ctx.runId,
      now: ctx.now,
      isNew: upserted.isNew,
    });
    const existing = upserted.row;
    const recentSync = existing.last_synced_at && ctx.now - existing.last_synced_at < 3 * 86_400_000;
    const changedSinceEvaluation = existing.repo_pushed_at && existing.evaluated_at && existing.repo_pushed_at > existing.evaluated_at;
    const needsEvaluation =
      upserted.isNew ||
      !existing.last_synced_at ||
      existing.candidate_status === 'discovered' ||
      existing.candidate_status === 'pending_eval' ||
      existing.candidate_status === 'recheck' ||
      Boolean(changedSinceEvaluation) ||
      !recentSync;
    if (!needsEvaluation || stats.enqueued >= maxEnqueue) continue;
    const result = await enqueueTask(
      ctx.db,
      {
        taskType: 'FETCH_REPO',
        targetType: 'repo',
        targetKey: upserted.id,
        payload: {
          repo_id: upserted.id,
          owner: item.owner.login,
          name: item.name,
          source: ctx.sourceId || ctx.sourceType,
          source_type: ctx.sourceType,
          discovery_run_id: ctx.runId,
          category_hint: ctx.categoryHint,
          label: options.label,
        },
        priority: options.priority ?? 3,
        idempotencyKey: `fetch:gh:${item.id}:${dayKeyUtc(ctx.now)}`,
      },
      ctx.now,
    );
    if (result.enqueued) stats.enqueued++;
  }
  return stats;
}

export function emptyResult(): DiscoveryResult {
  return { discovered: 0, newRepos: 0, duplicates: 0, filtered: 0, enqueued: 0, apiCalls: 0 };
}
