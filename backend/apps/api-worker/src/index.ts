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
  AI?: { run: (model: string, inputs: Record<string, unknown>) => Promise<unknown> };
  WORKERS_AI_MODEL?: string;
  README_TRANSLATE_ENABLED?: string;
  README_TRANSLATE_DAILY_LIMIT?: string;
  README_TRANSLATE_MAX_CHARS?: string;
  README_TRANSLATE_CHUNKS?: string;
  APP_UPDATE_REPO?: string;
  APP_UPDATE_CACHE_SECONDS?: string;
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
        AI: env.AI,
        WORKERS_AI_MODEL: env.WORKERS_AI_MODEL,
        README_TRANSLATE_ENABLED: env.README_TRANSLATE_ENABLED,
        README_TRANSLATE_DAILY_LIMIT: env.README_TRANSLATE_DAILY_LIMIT,
        README_TRANSLATE_MAX_CHARS: env.README_TRANSLATE_MAX_CHARS,
        README_TRANSLATE_CHUNKS: env.README_TRANSLATE_CHUNKS,
        APP_UPDATE_REPO: env.APP_UPDATE_REPO,
        APP_UPDATE_CACHE_SECONDS: env.APP_UPDATE_CACHE_SECONDS,
      },
    });
    return handler(request);
  },
};
