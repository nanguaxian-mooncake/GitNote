import type { Db } from './db.ts';
import type { GitHubClient } from './github.ts';
import { GitHubClient as RealGitHubClient, makeQuotaPersister } from './github.ts';
import type { EngineConfig, EngineDeps, ImageProbeOk } from './pipeline.ts';
import { DEFAULT_ENGINE_CONFIG, processTasks } from './pipeline.ts';
import {
  enqueueDiscoveryTasks,
  getDailyMetrics,
  getGithubEtagCache,
  getQuotaState,
  putGithubEtagCache,
  recordGithubApiUsage,
  runCleanup,
  saveQuotaState,
  scheduleCandidateReevaluations,
  schedulePendingEvaluations,
  scheduleTrackedRefresh,
  seedConfig,
} from './storage.ts';
import { dayKeyUtc, nowMs } from '../../domain/src/time.ts';
export interface EngineEnvConfig {
  GITHUB_TOKEN?: string;
  GITHUB_API_BASE?: string;
  AUTO_APPROVE_MIN_CONFIDENCE?: string | number;
  MAX_IMAGES_PER_REPO?: string | number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  imageValidator?: (url: string) => Promise<ImageProbeOk>;
  github?: GitHubClient;
}

function numberOr(value: string | number | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function buildEngineDeps(db: Db, env: EngineEnvConfig): EngineDeps {
  const now = env.now ?? nowMs;
  const fetchImpl = env.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const github =
    env.github ??
    new RealGitHubClient({
      token: env.GITHUB_TOKEN || null,
      apiBase: env.GITHUB_API_BASE || undefined,
      fetchImpl,
      onQuota: makeQuotaPersister(
        async (resource, patch) => saveQuotaState(db, resource, patch, now()),
        async (resource) => getQuotaState(db, resource),
        now,
      ),
      onRequest: async (resource, status) => {
        await recordGithubApiUsage(db, { resource, bucket: 'engine', status, now: now() });
      },
      etagStore: {
        get: (key) => getGithubEtagCache(db, key, now()),
        put: (key, etag, bodyJson, ttlMs) => putGithubEtagCache(db, key, etag, bodyJson, ttlMs, now()),
      },
    });
  const config: Partial<EngineConfig> = {
    autoApproveMinConfidence: numberOr(env.AUTO_APPROVE_MIN_CONFIDENCE, DEFAULT_ENGINE_CONFIG.autoApproveMinConfidence),
    maxImagesPerRepo: numberOr(env.MAX_IMAGES_PER_REPO, DEFAULT_ENGINE_CONFIG.maxImagesPerRepo),
  };
  return {
    github,
    now,
    config,
    imageValidator: env.imageValidator,
    log: (message) => console.log(message),
  };
}

export async function ensureEngineSeed(db: Db, now: number = nowMs()): Promise<{ categories: number; topics: number; sources: number }> {
  return seedConfig(db, now);
}

export async function runDiscoveryEnqueue(
  db: Db,
  now: number = nowMs(),
  options: { maxSources?: number; maxTopics?: number } = {},
): Promise<{ created: number; sources: number; topics: number }> {
  const result = await enqueueDiscoveryTasks(db, now, undefined, options);
  return { created: result.created, sources: result.sources, topics: result.topics };
}

export async function runEngineQueue(
  db: Db,
  deps: EngineDeps,
  limit: number,
  options: { excludeTaskTypes?: string[]; includeTaskTypes?: string[] } = {},
): Promise<Awaited<ReturnType<typeof processTasks>>> {
  return processTasks(db, deps, { limit, excludeTaskTypes: options.excludeTaskTypes, includeTaskTypes: options.includeTaskTypes });
}

export async function runTrackedRefreshSchedule(db: Db, now: number = nowMs(), limit = 24): Promise<{ candidates: number; enqueued: number }> {
  return scheduleTrackedRefresh(db, now, limit);
}

export async function runReevaluationSchedule(db: Db, now: number = nowMs(), limit = 10): Promise<{ candidates: number; enqueued: number }> {
  return scheduleCandidateReevaluations(db, now, limit);
}

export async function runPendingEvaluationSchedule(db: Db, now: number = nowMs(), limit = 10): Promise<{ candidates: number; enqueued: number }> {
  return schedulePendingEvaluations(db, now, limit);
}

export async function runDailyMaintenance(db: Db, deps: EngineDeps): Promise<Record<string, unknown>> {
  const now = (deps.now ?? nowMs)();
  const cleanup = await runCleanup(db, now);
  const refresh = await scheduleTrackedRefresh(db, now, 24);
  const reevaluate = await scheduleCandidateReevaluations(db, now, 10);
  const pending = await schedulePendingEvaluations(db, now, 10);
  const day = dayKeyUtc(now);
  const metrics = await getDailyMetrics(db, day);
  const summary = { day_key: day, cleanup, refresh_schedule: refresh, reevaluation_schedule: reevaluate, pending_schedule: pending, metrics };
  deps.log?.(`daily maintenance: ${JSON.stringify({ day_key: day, cleanup, refresh, reevaluate })}`);
  return summary;
}
