import { asDb } from '../../../packages/adapters/src/db.ts';
import { createApiHandler } from '../../../packages/adapters/src/http-app.ts';

interface Env {
  DB: unknown;
  APP_ENV?: string;
  ENGINE_SECRET?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const handler = createApiHandler({
      db: asDb(env.DB),
      env: { APP_ENV: env.APP_ENV, ENGINE_SECRET: env.ENGINE_SECRET },
    });
    return handler(request);
  },
};
