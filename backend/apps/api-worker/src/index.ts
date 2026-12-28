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
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const handler = createApiHandler({
      db: asDb(env.DB),
      env: {
        APP_ENV: env.APP_ENV,
        ENGINE_SECRET: env.ENGINE_SECRET,
        GITHUB_TOKEN: env.GITHUB_TOKEN,
        GITHUB_SEARCH_FALLBACK: env.GITHUB_SEARCH_FALLBACK,
        GITHUB_SEARCH_CACHE_TTL_SECONDS: env.GITHUB_SEARCH_CACHE_TTL_SECONDS,
        GITHUB_SEARCH_TIMEOUT_MS: env.GITHUB_SEARCH_TIMEOUT_MS,
      },
    });
    return handler(request);
  },
};
