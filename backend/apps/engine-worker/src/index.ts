import { asDb } from '../../../packages/adapters/src/db.ts';
import { buildEngineDeps } from '../../../packages/adapters/src/engine.ts';
import { ensureEngineSeed, runDailyMaintenance, runDiscoveryEnqueue, runEngineQueue } from '../../../packages/adapters/src/engine.ts';
import type { EngineEnvConfig } from '../../../packages/adapters/src/engine.ts';

interface Env extends EngineEnvConfig {
  DB: unknown;
  APP_ENV?: string;
  TASKS_PER_TICK?: string;
  ENGINE_SECRET?: string;
}

function tasksPerTick(env: Env): number {
  const value = Number(env.TASKS_PER_TICK ?? 1);
  return Number.isFinite(value) ? Math.max(1, Math.min(Math.trunc(value), 10)) : 1;
}

async function runScheduled(cron: string, env: Env, now: number = Date.now()): Promise<Record<string, unknown>> {
  const db = asDb(env.DB);
  if (cron === '0 */6 * * *') {
    await ensureEngineSeed(db, now);
    const enqueued = await runDiscoveryEnqueue(db, now);
    const deps = buildEngineDeps(db, env);
    const processed = await runEngineQueue(db, deps, tasksPerTick(env));
    return { cron, enqueued, processed };
  }
  if (cron === '0 3 * * *' || cron === '30 4 * * 1') {
    const deps = buildEngineDeps(db, env);
    return { cron, maintenance: await runDailyMaintenance(db, deps) };
  }
  const deps = buildEngineDeps(db, env);
  const processed = await runEngineQueue(db, deps, tasksPerTick(env));
  return { cron, processed };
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
        enqueued = await runDiscoveryEnqueue(db, now);
      }
      const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') ?? tasksPerTick(env)) || 1, 20));
      const processed = await runEngineQueue(db, deps, limit);
      return Response.json({ data: { enqueued, processed } });
    }
    return Response.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, { status: 404 });
  },
};
