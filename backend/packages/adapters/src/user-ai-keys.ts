import type { Db } from './db.ts';
import type { AiCallContext, AiCallGuard, AiCallGuardDecision, AiCallOutcome, AiProvider } from './ai.ts';
import type { AiPolicyConfig } from './ai-policy.ts';
import { SILICONFLOW_PROVIDER_ID, SILICONFLOW_TRANSLATE_MODEL, isModelAllowedForFeature } from './ai-policy.ts';
import { SiliconFlowProvider } from './siliconflow.ts';
import { dayKeyUtc, isoFromMs } from '../../domain/src/time.ts';
import { ulid } from '../../domain/src/id.ts';

export const USER_AI_KEY_PROVIDER = SILICONFLOW_PROVIDER_ID;
export const USER_AI_KEY_MODEL = SILICONFLOW_TRANSLATE_MODEL;
const MIN_ENCRYPTION_SECRET_LENGTH = 16;

export interface UserAiKeyStatus extends Record<string, unknown> {
  configured: boolean;
  provider: string;
  model_id: string;
  status: 'active' | 'invalid' | 'none';
  key_hint: string | null;
  last_verified_at: string | null;
  updated_at: string | null;
  encryption_ready: boolean;
  free_only: boolean;
  daily_request_limit: number;
  daily_token_limit: number;
}

interface UserAiKeyRow {
  user_id: string;
  provider: string;
  model_id: string;
  encrypted_key: string;
  key_hint: string | null;
  status: 'active' | 'invalid';
  last_verified_at: number | null;
  last_error_code: string | null;
  created_at: number;
  updated_at: number;
}

interface UserUsageRow {
  requests: number;
  blocked: number;
  tokens_in: number;
  tokens_out: number;
  failures: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`gitnote-user-ai-key-v1:${secret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function encryptionSecretReady(secret: string | undefined | null): boolean {
  return typeof secret === 'string' && secret.trim().length >= MIN_ENCRYPTION_SECRET_LENGTH;
}

export async function encryptUserApiKey(secret: string, plaintext: string): Promise<string> {
  if (!encryptionSecretReady(secret)) throw new Error('user_ai_key_encryption_unavailable');
  const key = await deriveAesKey(secret.trim());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  return `v1:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptUserApiKey(secret: string, payload: string): Promise<string> {
  if (!encryptionSecretReady(secret)) throw new Error('user_ai_key_encryption_unavailable');
  const parts = payload.split(':');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('user_ai_key_ciphertext_invalid');
  const iv = base64ToBytes(parts[1]!);
  const ciphertext = base64ToBytes(parts[2]!);
  const key = await deriveAesKey(secret.trim());
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}

export function validateUserApiKeyFormat(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const value = raw.trim();
  if (value.length < 20 || value.length > 256) return { ok: false, message: 'API Key 长度应在 20~256 个字符之间' };
  if (!/^\S+$/.test(value)) return { ok: false, message: 'API Key 不能包含空白字符' };
  if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, message: 'API Key 包含非法字符' };
  return { ok: true, value };
}

export function maskUserApiKey(value: string): string {
  return `••••${value.slice(-4)}`;
}

export async function getUserAiKeyStatus(
  db: Db,
  userId: string,
  options: { encryptionSecret?: string | null; policy: AiPolicyConfig },
): Promise<UserAiKeyStatus> {
  const row = await db
    .prepare('SELECT * FROM user_ai_keys WHERE user_id = ? AND provider = ?')
    .bind(userId, USER_AI_KEY_PROVIDER)
    .first<UserAiKeyRow>();
  return {
    configured: Boolean(row),
    provider: USER_AI_KEY_PROVIDER,
    model_id: row?.model_id ?? USER_AI_KEY_MODEL,
    status: row?.status ?? 'none',
    key_hint: row?.key_hint ?? null,
    last_verified_at: row?.last_verified_at ? isoFromMs(Number(row.last_verified_at)) : null,
    updated_at: row ? isoFromMs(Number(row.updated_at)) : null,
    encryption_ready: encryptionSecretReady(options.encryptionSecret),
    free_only: true,
    daily_request_limit: options.policy.userDailyMaxRequests,
    daily_token_limit: options.policy.userDailyMaxTokens,
  };
}

export type SaveUserAiKeyResult =
  | { ok: true; status: UserAiKeyStatus }
  | { ok: false; httpStatus: number; code: string; message: string };

export async function saveUserApiKey(
  db: Db,
  userId: string,
  rawKey: string,
  options: {
    encryptionSecret?: string | null;
    policy: AiPolicyConfig;
    fetchImpl?: typeof fetch;
    now: () => number;
    timeoutMs?: number;
    baseUrl?: string;
  },
): Promise<SaveUserAiKeyResult> {
  const format = validateUserApiKeyFormat(rawKey);
  if (!format.ok) return { ok: false, httpStatus: 400, code: 'INVALID_REQUEST', message: format.message };
  if (!encryptionSecretReady(options.encryptionSecret)) {
    return { ok: false, httpStatus: 503, code: 'AI_KEY_ENCRYPTION_UNAVAILABLE', message: '服务端未配置用户 Key 加密密钥，暂时无法保存' };
  }
  const checked = isModelAllowedForFeature(USER_AI_KEY_PROVIDER, USER_AI_KEY_MODEL, 'readme_translate', false);
  if (!checked.allowed) {
    return { ok: false, httpStatus: 503, code: 'AI_MODEL_UNAVAILABLE', message: '翻译模型不在免费白名单中，无法配置' };
  }
  let provider: SiliconFlowProvider;
  try {
    provider = new SiliconFlowProvider({
      apiKey: format.value,
      modelId: USER_AI_KEY_MODEL,
      baseUrl: options.baseUrl,
      fetchImpl: options.fetchImpl,
      now: options.now,
      timeoutMs: Math.min(options.timeoutMs ?? options.policy.timeoutMs, 15_000),
      maxRetries: 0,
      maxInputChars: options.policy.maxInputChars,
    });
  } catch {
    return { ok: false, httpStatus: 400, code: 'INVALID_API_KEY', message: 'API Key 格式不被支持' };
  }
  let probe: { ok: boolean; status: number; latency_ms: number; error_code?: string };
  try {
    probe = await provider.probe();
  } catch {
    return { ok: false, httpStatus: 503, code: 'AI_KEY_VERIFY_FAILED', message: '无法连接 SiliconFlow 验证 API Key，请稍后重试' };
  }
  if (!probe.ok) {
    if (probe.status === 401 || probe.status === 403 || probe.status === 402) {
      return { ok: false, httpStatus: 400, code: 'INVALID_API_KEY', message: 'API Key 无效、已失效或没有访问权限' };
    }
    if (probe.status === 429) {
      return { ok: false, httpStatus: 503, code: 'UPSTREAM_BUSY', message: 'SiliconFlow 当前限流，请稍后重试' };
    }
    return { ok: false, httpStatus: 503, code: 'AI_KEY_VERIFY_FAILED', message: '暂时无法验证 API Key，请稍后重试' };
  }
  let encrypted: string;
  try {
    encrypted = await encryptUserApiKey(options.encryptionSecret!, format.value);
  } catch {
    return { ok: false, httpStatus: 503, code: 'AI_KEY_ENCRYPTION_UNAVAILABLE', message: '服务端加密失败，API Key 未保存' };
  }
  const now = options.now();
  await db
    .prepare(
      `INSERT INTO user_ai_keys (user_id, provider, model_id, encrypted_key, key_hint, status, last_verified_at, last_error_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         provider = excluded.provider, model_id = excluded.model_id, encrypted_key = excluded.encrypted_key,
         key_hint = excluded.key_hint, status = 'active', last_verified_at = excluded.last_verified_at,
         last_error_code = NULL, updated_at = excluded.updated_at`,
    )
    .bind(userId, USER_AI_KEY_PROVIDER, USER_AI_KEY_MODEL, encrypted, maskUserApiKey(format.value), now, now, now)
    .run();
  return { ok: true, status: await getUserAiKeyStatus(db, userId, options) };
}

export async function deleteUserApiKey(
  db: Db,
  userId: string,
  options: { encryptionSecret?: string | null; policy: AiPolicyConfig },
): Promise<UserAiKeyStatus> {
  await db.prepare('DELETE FROM user_ai_keys WHERE user_id = ? AND provider = ?').bind(userId, USER_AI_KEY_PROVIDER).run();
  return getUserAiKeyStatus(db, userId, options);
}

async function insertUserCallLog(
  db: Db,
  userId: string,
  input: {
    feature: string;
    taskType: string;
    provider: string;
    modelId: string;
    status: 'success' | 'failed' | 'blocked';
    httpStatus?: number | null;
    errorCode?: string | null;
    retryable?: boolean;
    durationMs?: number;
    tokensIn?: number;
    tokensOut?: number;
  },
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_call_logs
        (id, day_key, feature, task_type, provider, model_id, status, http_status, error_code, retryable, duration_ms, tokens_in, tokens_out, cost_micros, created_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(
      `aicall_${ulid(now)}`,
      dayKeyUtc(now),
      input.feature,
      input.taskType,
      input.provider,
      input.modelId,
      input.status,
      input.httpStatus ?? null,
      input.errorCode ?? null,
      input.retryable ? 1 : 0,
      Math.max(0, Math.round(input.durationMs ?? 0)),
      Math.max(0, Math.round(input.tokensIn ?? 0)),
      Math.max(0, Math.round(input.tokensOut ?? 0)),
      now,
      userId,
    )
    .run();
}

export class UserKeyAiGuard implements AiCallGuard {
  readonly db: Db;
  readonly userId: string;
  readonly policy: AiPolicyConfig;
  readonly now: () => number;
  private inflight = 0;

  constructor(options: { db: Db; userId: string; policy: AiPolicyConfig; now?: () => number }) {
    this.db = options.db;
    this.userId = options.userId;
    this.policy = options.policy;
    this.now = options.now ?? Date.now;
  }

  private async block(
    context: AiCallContext,
    code: 'quota' | 'disabled' | 'not_whitelisted' | 'unsupported',
    reasonCode: string,
    message: string,
    now: number,
  ): Promise<AiCallGuardDecision> {
    const day = dayKeyUtc(now);
    await this.db
      .prepare(
        `INSERT INTO user_ai_usage_daily (user_id, day_key, blocked, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(user_id, day_key) DO UPDATE SET blocked = blocked + 1, updated_at = excluded.updated_at`,
      )
      .bind(this.userId, day, now)
      .run();
    await insertUserCallLog(
      this.db,
      this.userId,
      {
        feature: context.feature,
        taskType: `user_key_${context.taskType}`,
        provider: context.provider,
        modelId: context.modelId,
        status: 'blocked',
        errorCode: reasonCode,
        retryable: true,
      },
      now,
    );
    return { allowed: false, code, message };
  }

  async begin(context: AiCallContext): Promise<AiCallGuardDecision> {
    const now = this.now();
    const day = dayKeyUtc(now);
    if (!this.policy.masterEnabled) return this.block(context, 'disabled', 'ai_disabled', 'AI 服务已关闭', now);
    if (!this.policy.features[context.feature]) return this.block(context, 'disabled', 'feature_disabled', 'AI 功能已关闭', now);
    const modelCheck = isModelAllowedForFeature(context.provider, context.modelId, context.feature, false);
    if (!modelCheck.allowed) {
      return this.block(
        context,
        modelCheck.reason === 'capability_not_supported' ? 'unsupported' : 'not_whitelisted',
        modelCheck.reason,
        '模型不在服务端免费白名单中，已阻止调用',
        now,
      );
    }
    if (this.inflight >= this.policy.userMaxConcurrency) {
      return this.block(context, 'quota', 'user_concurrency_limit', '你的 AI 调用并发已达上限，请稍后重试', now);
    }
    await this.db
      .prepare('INSERT OR IGNORE INTO user_ai_usage_daily (user_id, day_key, updated_at) VALUES (?, ?, ?)')
      .bind(this.userId, day, now)
      .run();
    const current = await this.db
      .prepare('SELECT requests, blocked, tokens_in, tokens_out, failures FROM user_ai_usage_daily WHERE user_id = ? AND day_key = ?')
      .bind(this.userId, day)
      .first<UserUsageRow>();
    const requests = Number(current?.requests ?? 0);
    const tokens = Number(current?.tokens_in ?? 0) + Number(current?.tokens_out ?? 0);
    if (requests >= this.policy.userDailyMaxRequests) {
      return this.block(context, 'quota', 'user_daily_request_limit', '你的 AI 每日调用次数已达上限', now);
    }
    if (tokens >= this.policy.userDailyMaxTokens) {
      return this.block(context, 'quota', 'user_daily_token_limit', '你的 AI 每日 Token 用量已达上限', now);
    }
    const updated = await this.db
      .prepare(
        `UPDATE user_ai_usage_daily SET requests = requests + 1, updated_at = ?
         WHERE user_id = ? AND day_key = ? AND requests < ? AND (tokens_in + tokens_out) < ?`,
      )
      .bind(now, this.userId, day, this.policy.userDailyMaxRequests, this.policy.userDailyMaxTokens)
      .run();
    if ((updated.meta.changes ?? 0) === 0) {
      return this.block(context, 'quota', 'user_daily_request_limit', '你的 AI 每日调用次数已达上限', now);
    }
    this.inflight++;
    let finished = false;
    const finish = async (outcome: AiCallOutcome): Promise<void> => {
      if (finished) return;
      finished = true;
      this.inflight = Math.max(0, this.inflight - 1);
      const finishedAt = this.now();
      const failed = outcome.status === 'failed';
      await this.db
        .prepare(
          `UPDATE user_ai_usage_daily
           SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, failures = failures + ?, updated_at = ?
           WHERE user_id = ? AND day_key = ?`,
        )
        .bind(
          Math.max(0, Math.round(outcome.tokensIn)),
          Math.max(0, Math.round(outcome.tokensOut)),
          failed ? 1 : 0,
          finishedAt,
          this.userId,
          day,
        )
        .run();
      if (failed && (outcome.errorCode === 'auth' || outcome.errorCode === 'balance')) {
        await this.db
          .prepare('UPDATE user_ai_keys SET status = ?, last_error_code = ?, updated_at = ? WHERE user_id = ? AND provider = ?')
          .bind('invalid', outcome.errorCode, finishedAt, this.userId, USER_AI_KEY_PROVIDER)
          .run();
      }
      await insertUserCallLog(
        this.db,
        this.userId,
        {
          feature: context.feature,
          taskType: `user_key_${context.taskType}`,
          provider: context.provider,
          modelId: context.modelId,
          status: outcome.status,
          httpStatus: outcome.httpStatus,
          errorCode: outcome.errorCode,
          retryable: outcome.retryable,
          durationMs: outcome.durationMs,
          tokensIn: outcome.tokensIn,
          tokensOut: outcome.tokensOut,
        },
        finishedAt,
      );
    };
    return { allowed: true, finish };
  }
}

export async function createUserKeyTranslator(
  db: Db,
  userId: string,
  options: {
    encryptionSecret?: string | null;
    policy: AiPolicyConfig;
    fetchImpl?: typeof fetch;
    now: () => number;
    timeoutMs?: number;
    maxRetries?: number;
    baseUrl?: string;
  },
): Promise<AiProvider | null> {
  if (!encryptionSecretReady(options.encryptionSecret)) return null;
  if (!options.policy.masterEnabled || !options.policy.features.readme_translate) return null;
  const row = await db
    .prepare('SELECT * FROM user_ai_keys WHERE user_id = ? AND provider = ? AND status = ?')
    .bind(userId, USER_AI_KEY_PROVIDER, 'active')
    .first<UserAiKeyRow>();
  if (!row) return null;
  let apiKey: string;
  try {
    apiKey = await decryptUserApiKey(options.encryptionSecret!, row.encrypted_key);
  } catch {
    return null;
  }
  try {
    const guard = new UserKeyAiGuard({ db, userId, policy: options.policy, now: options.now });
    return new SiliconFlowProvider({
      apiKey,
      modelId: row.model_id || USER_AI_KEY_MODEL,
      baseUrl: options.baseUrl,
      fetchImpl: options.fetchImpl,
      now: options.now,
      timeoutMs: options.timeoutMs ?? options.policy.timeoutMs,
      maxRetries: options.maxRetries ?? options.policy.maxRetries,
      maxInputChars: options.policy.maxInputChars,
      guard,
    });
  } catch {
    return null;
  }
}
