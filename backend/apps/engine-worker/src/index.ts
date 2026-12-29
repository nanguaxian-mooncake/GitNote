import { asDb } from '../../../packages/adapters/src/db.ts';
import { buildEngineDeps } from '../../../packages/adapters/src/engine.ts';
import {
  ensureEngineSeed,
  runDailyMaintenance,
  runDiscoveryEnqueue,
  runEngineQueue,
  runReevaluationSchedule,
  runPendingEvaluationSchedule,
  runTrackedRefreshSchedule,
} from '../../../packages/adapters/src/engine.ts';
import type { EngineEnvConfig } from '../../../packages/adapters/src/engine.ts';

interface Env extends EngineEnvConfig {
  DB: unknown;
  APP_ENV?: string;
  TASKS_PER_TICK?: string;
  DISCOVERY_SOURCES_PER_TICK?: string;
  DISCOVERY_TOPICS_PER_TICK?: string;
  ENGINE_SECRET?: string;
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
    return { cron, maintenance: await runDailyMaintenance(db, deps) };
  }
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
    const processed = await runEngineQueue(db, deps, tasksPerTick(env));
    return { cron, enqueued, refresh, reevaluate, pending_eval: pendingEval, processed };
  }
  // Every 2-minute tick: continuously schedule due discovery sources/topics within budget, then process tasks.
  await ensureSeedIfMissing(db, now);
  const enqueued = await runDiscoveryEnqueue(db, now, {
    maxSources: boundedIntEnv(env.DISCOVERY_SOURCES_PER_TICK, 1, 0, 5),
    maxTopics: boundedIntEnv(env.DISCOVERY_TOPICS_PER_TICK, 1, 0, 5),
  });
  const deps = buildEngineDeps(db, env);
  const processed = await runEngineQueue(db, deps, tasksPerTick(env));
  return { cron, enqueued, processed };
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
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
      if (url.searchParams.get('discover') === '1' || url.searchParams.get('seed') === '1') {
        await ensureEngineSeed(db, now);
        enqueued = await runDiscoveryEnqueue(db, now, {
          maxSources: boundedIntEnv(url.searchParams.get('sources') ?? undefined, 4, 0, 20),
          maxTopics: boundedIntEnv(url.searchParams.get('topics') ?? undefined, 4, 0, 20),
        });
      }
      const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') ?? tasksPerTick(env)) || 1, 20));
      const processed = await runEngineQueue(db, deps, limit);
      return Response.json({ data: { enqueued, processed } });
    }
    return Response.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, { status: 404 });
  },
};
