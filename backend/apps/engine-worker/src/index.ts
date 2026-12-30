import { asDb } from '../../../packages/adapters/src/db.ts';
import {
  buildEngineDeps,
  ensureEngineSeed,
  runDailyMaintenance,
  runDiscoveryEnqueue,
  runEngineQueue,
  runReevaluationSchedule,
  runPendingEvaluationSchedule,
  runTrackedRefreshSchedule,
} from '../../../packages/adapters/src/engine.ts';
import type { EngineEnvConfig } from '../../../packages/adapters/src/engine.ts';
import {
  FEATURED_ARTICLES_PROVIDER,
  FEATURED_EXPLAINER_PROVIDER,
  FEATURED_MONTHLY_PROVIDER,
  isFeaturedHydrationPaused,
  runFeaturedDueSchedules,
  runFeaturedProvider,
  scheduleFeaturedHydration,
} from '../../../packages/adapters/src/featured/sync.ts';
import type { FeaturedProvider, FeaturedSyncOptions } from '../../../packages/adapters/src/featured/sync.ts';
import { scheduleReadmeRevalidation } from '../../../packages/adapters/src/readme-revalidate.ts';

interface Env extends EngineEnvConfig {
  DB: unknown;
  APP_ENV?: string;
  TASKS_PER_TICK?: string;
  DISCOVERY_SOURCES_PER_TICK?: string;
  DISCOVERY_TOPICS_PER_TICK?: string;
  ENGINE_SECRET?: string;
  FEATURED_SYNC_ENABLED?: string;
  FEATURED_VOLUMES_PER_RUN?: string;
  FEATURED_ARTICLES_PER_RUN?: string;
  FEATURED_EXPLAINER_DIRS_PER_RUN?: string;
  FEATURED_HYDRATE_DAILY_BUDGET?: string;
  FEATURED_HYDRATE_TASKS_PER_TICK?: string;
  README_REVALIDATE_ENQUEUE_PER_TICK?: string;
  README_REVALIDATE_TASKS_PER_TICK?: string;
}

function featuredOptions(env: Env): FeaturedSyncOptions {
  return {
    fetchImpl: env.fetchImpl,
    token: env.GITHUB_TOKEN ?? null,
    maxVolumesPerRun: boundedIntEnv(env.FEATURED_VOLUMES_PER_RUN, 8, 1, 200),
    maxArticlesPerRun: boundedIntEnv(env.FEATURED_ARTICLES_PER_RUN, 8, 1, 200),
    maxDirsPerRun: boundedIntEnv(env.FEATURED_EXPLAINER_DIRS_PER_RUN, 4, 1, 100),
    log: (message) => console.log(message),
  };
}

function featuredEnabled(env: Env): boolean {
  return !(env.FEATURED_SYNC_ENABLED === '0' || env.FEATURED_SYNC_ENABLED === 'false');
}

async function runFeaturedStep(db: Parameters<typeof scheduleFeaturedHydration>[0], env: Env, now: number): Promise<Record<string, unknown>> {
  if (!featuredEnabled(env)) return { skipped: 'disabled' };
  const due = await runFeaturedDueSchedules(db, featuredOptions(env), now);
  const hydration = await scheduleFeaturedHydration(db, now, {
    dailyBudget: boundedIntEnv(env.FEATURED_HYDRATE_DAILY_BUDGET, 150, 0, 2000),
    log: (message) => console.log(message),
  });
  return { due, hydration };
}

function featuredProviderFromParam(value: string | null): FeaturedProvider | null {
  if (value === 'monthly') return FEATURED_MONTHLY_PROVIDER;
  if (value === 'articles' || value === 'weekly_hot') return FEATURED_ARTICLES_PROVIDER;
  if (value === 'explainer') return FEATURED_EXPLAINER_PROVIDER;
  return null;
}

function boundedIntEnv(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.trunc(parsed), max));
}

function tasksPerTick(env: Env): number {
  return boundedIntEnv(env.TASKS_PER_TICK, 1, 1, 10);
}

async function ensureSeedIfMissing(db: Parameters<typeof ensureEngineSeed>[0], now: number): Promise<void> {
  const source = await db.prepare("SELECT id FROM discovery_sources WHERE id = 'rising_design' LIMIT 1").first();
  const topic = await db.prepare("SELECT topic FROM github_topics WHERE topic = 'local-first' LIMIT 1").first();
  if (!source || !topic) await ensureEngineSeed(db, now);
}

async function runScheduled(cron: string, env: Env, now: number = Date.now()): Promise<Record<string, unknown>> {
  const db = asDb(env.DB);
  if (cron === '0 3 * * *' || cron === '30 4 * * 1') {
    await ensureEngineSeed(db, now);
    const deps = buildEngineDeps(db, env);
    const maintenance = await runDailyMaintenance(db, deps);
    // Featured sync runs once per daily tick to stay within Workers subrequest budgets.
    const featured = cron === '0 3 * * *' ? await runFeaturedStep(db, env, now) : { skipped: 'non_daily_tick' };
    return { cron, maintenance, featured };
  }
  const paused = await isFeaturedHydrationPaused(db);
  const queueOptions = paused
    ? { excludeTaskTypes: ['FEATURED_HYDRATE', 'README_REVALIDATE'] }
    : { excludeTaskTypes: ['README_REVALIDATE'] };
  if (cron === '0 */6 * * *') {
    await ensureEngineSeed(db, now);
    const refresh = await runTrackedRefreshSchedule(db, now, 12);
    const reevaluate = await runReevaluationSchedule(db, now, 5);
    const pendingEval = await runPendingEvaluationSchedule(db, now, 10);
    const enqueued = await runDiscoveryEnqueue(db, now, {
      maxSources: boundedIntEnv(env.DISCOVERY_SOURCES_PER_TICK, 2, 0, 10),
      maxTopics: boundedIntEnv(env.DISCOVERY_TOPICS_PER_TICK, 2, 0, 10),
    });
    const deps = buildEngineDeps(db, env);
    const processed = await runEngineQueue(db, deps, tasksPerTick(env), queueOptions);
    return { cron, enqueued, refresh, reevaluate, pending_eval: pendingEval, processed };
  }
  await ensureSeedIfMissing(db, now);
  const enqueued = await runDiscoveryEnqueue(db, now, {
    maxSources: boundedIntEnv(env.DISCOVERY_SOURCES_PER_TICK, 1, 0, 5),
    maxTopics: boundedIntEnv(env.DISCOVERY_TOPICS_PER_TICK, 1, 0, 5),
  });
  const deps = buildEngineDeps(db, env);
  let featuredProcessed: unknown = null;
  const featuredLimit = boundedIntEnv(env.FEATURED_HYDRATE_TASKS_PER_TICK, 2, 0, 10);
  if (!paused && featuredLimit > 0) {
    featuredProcessed = await runEngineQueue(db, deps, featuredLimit, { includeTaskTypes: ['FEATURED_HYDRATE'] });
  }
  let readmeScheduled: unknown = null;
  let readmeProcessed: unknown = null;
  try {
    readmeScheduled = await scheduleReadmeRevalidation(db, now, {
      limit: boundedIntEnv(env.README_REVALIDATE_ENQUEUE_PER_TICK, 2, 0, 20),
    });
    const readmeLimit = boundedIntEnv(env.README_REVALIDATE_TASKS_PER_TICK, 1, 0, 10);
    if (readmeLimit > 0) {
      readmeProcessed = await runEngineQueue(db, deps, readmeLimit, { includeTaskTypes: ['README_REVALIDATE'] });
    }
  } catch (error) {
    readmeScheduled = { error: error instanceof Error ? error.message : String(error) };
    console.log(`engine cron readme revalidate failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const processed = await runEngineQueue(db, deps, tasksPerTick(env), queueOptions);
  return { cron, enqueued, featured_processed: featuredProcessed, readme_scheduled: readmeScheduled, readme_processed: readmeProcessed, processed };
}

export default {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const result = await runScheduled(controller.cron, env);
    console.log(`engine cron ${controller.cron}: ${JSON.stringify(result)}`);
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return Response.json({ status: 'ok', env: env.APP_ENV ?? 'local', time: new Date().toISOString() });
    }
    if (request.method === 'POST' && (url.pathname === '/run' || url.pathname === '/tick')) {
      if (env.ENGINE_SECRET) {
        const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
        if (token !== env.ENGINE_SECRET) return Response.json({ error: { code: 'FORBIDDEN', message: '无权访问' } }, { status: 403 });
      }
      const db = asDb(env.DB);
      const deps = buildEngineDeps(db, env);
      const now = Date.now();
      let enqueued: unknown = null;
      let featured: unknown = null;
      const featuredParam = url.searchParams.get('featured');
      if (featuredParam === '1' || featuredParam === 'true') {
        featured = await runFeaturedStep(db, env, now);
      } else {
        const provider = featuredProviderFromParam(featuredParam);
        if (provider) {
          const run = await runFeaturedProvider(db, provider, { ...featuredOptions(env), ignoreSchedule: true }, now);
          const hydration = await scheduleFeaturedHydration(db, now, {
            dailyBudget: boundedIntEnv(env.FEATURED_HYDRATE_DAILY_BUDGET, 150, 0, 2000),
          });
          featured = { provider, run, hydration };
        }
      }
      if (url.searchParams.get('discover') === '1' || url.searchParams.get('seed') === '1') {
        await ensureEngineSeed(db, now);
        enqueued = await runDiscoveryEnqueue(db, now, {
          maxSources: boundedIntEnv(url.searchParams.get('sources') ?? undefined, 4, 0, 20),
          maxTopics: boundedIntEnv(url.searchParams.get('topics') ?? undefined, 4, 0, 20),
        });
      }
      const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') ?? tasksPerTick(env)) || 1, 20));
      const paused = await isFeaturedHydrationPaused(db);
      const processed = await runEngineQueue(db, deps, limit, paused ? { excludeTaskTypes: ['FEATURED_HYDRATE'] } : {});
      return Response.json({ data: { enqueued, featured, processed } });
    }
    return Response.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, { status: 404 });
  },
};
