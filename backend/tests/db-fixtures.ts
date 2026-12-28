import { anonymousAuth } from '../packages/adapters/src/api-store.ts';
import type { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { FIXED_NOW } from './helpers.ts';

export async function anonUserFixture(db: NodeSqliteD1, deviceId: string): Promise<{ userId: string; token: string }> {
  const result = await anonymousAuth(db, { device_id: deviceId, app_version: '0.1.0', device_model: 'test' }, FIXED_NOW);
  return { userId: result.user_id, token: result.token };
}
