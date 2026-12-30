import { asDb } from '../../../packages/adapters/src/db.ts';
import { createApiHandler } from '../../../packages/adapters/src/http-app.ts';

interface Env {
  DB: unknown;
  APP_ENV?: string;
  ENGINE_SECRET?: string;
  GITHUB_TOKEN?: string;
  GITHUB_SEARCH_FALLBACK?: string;
  GITHUB_SEARCH_CACHE_TTL_SECONDS?: string;
  GITHUB_SEARCH_TIMEOUT_MS?: string;
  APP_UPDATE_REPO?: string;
  APP_UPDATE_CACHE_SECONDS?: string;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const handler = createApiHandler({
      db: asDb(env.DB),
      ctx: ctx ? { waitUntil: (promise) => ctx.waitUntil(promise) } : undefined,
      env: {
        APP_ENV: env.APP_ENV,
        ENGINE_SECRET: env.ENGINE_SECRET,
        GITHUB_TOKEN: env.GITHUB_TOKEN,
        GITHUB_SEARCH_FALLBACK: env.GITHUB_SEARCH_FALLBACK,
        GITHUB_SEARCH_CACHE_TTL_SECONDS: env.GITHUB_SEARCH_CACHE_TTL_SECONDS,
        GITHUB_SEARCH_TIMEOUT_MS: env.GITHUB_SEARCH_TIMEOUT_MS,
        APP_UPDATE_REPO: env.APP_UPDATE_REPO,
        APP_UPDATE_CACHE_SECONDS: env.APP_UPDATE_CACHE_SECONDS,
      },
    });
    return handler(request);
  },
};
