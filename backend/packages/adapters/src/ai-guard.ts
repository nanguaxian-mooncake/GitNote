import type { Db } from './db.ts';
import type { AiCallContext, AiCallGuard, AiCallGuardDecision, AiCallOutcome, AiGuardBlockCode } from './ai.ts';
import type { AiFeature, AiPolicyConfig } from './ai-policy.ts';
import { isModelAllowedForFeature, modelRegistrySnapshot } from './ai-policy.ts';
import { dayKeyUtc } from '../../domain/src/time.ts';
import { ulid } from '../../domain/src/id.ts';

export interface AiGuardOptions {
  db: Db;
  policy: AiPolicyConfig;
  now?: () => number;
}

interface FeatureUsageRow {
  day_key: string;
  feature: string;
  requests: number;
  blocked: number;
  cache_hits: number;
  tokens_in: number;
  tokens_out: number;
  failures: number;
  rate_limited: number;
  timeouts: number;
  updated_at: number;
}

interface CircuitRow {
  provider: string;
  model_id: string;
  consecutive_failures: number;
  open_until: number | null;
  last_error_code: string | null;
  updated_at: number;
}

async function ensureFeatureUsageRow(db: Db, dayKey: string, feature: AiFeature, now: number): Promise<void> {
  await db
    .prepare('INSERT OR IGNORE INTO ai_feature_usage_daily (day_key, feature, updated_at) VALUES (?, ?, ?)')
    .bind(dayKey, feature, now)
    .run();
}

async function insertCallLog(
  db: Db,
  input: {
    feature: string;
    taskType: string;
    provider: string;
    modelId: string;
    status: 'success' | 'failed' | 'blocked' | 'cache_hit';
    httpStatus?: number | null;
    errorCode?: string | null;
    retryable?: boolean;
    durationMs?: number;
    tokensIn?: number;
    tokensOut?: number;
    costMicros?: number;
  },
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_call_logs
        (id, day_key, feature, task_type, provider, model_id, status, http_status, error_code, retryable, duration_ms, tokens_in, tokens_out, cost_micros, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      Math.max(0, Math.round(input.costMicros ?? 0)),
      now,
    )
    .run();
}

export async function recordAiCacheHit(
  db: Db,
  input: { feature: AiFeature; taskType: string; provider: string | null; modelId: string | null },
  now: number,
): Promise<void> {
  const provider = input.provider ?? 'unknown';
  const modelId = input.modelId ?? 'unknown';
  await ensureFeatureUsageRow(db, dayKeyUtc(now), input.feature, now);
  await db
    .prepare('UPDATE ai_feature_usage_daily SET cache_hits = cache_hits + 1, updated_at = ? WHERE day_key = ? AND feature = ?')
    .bind(now, dayKeyUtc(now), input.feature)
    .run();
  await insertCallLog(
    db,
    { feature: input.feature, taskType: input.taskType, provider, modelId, status: 'cache_hit' },
    now,
  );
}

export async function recordAiBlockedCall(
  db: Db,
  input: { feature: AiFeature; taskType: string; provider: string | null; modelId: string | null; errorCode: string },
  now: number,
): Promise<void> {
  const provider = input.provider ?? 'unknown';
  const modelId = input.modelId ?? 'unknown';
  await ensureFeatureUsageRow(db, dayKeyUtc(now), input.feature, now);
  await db
    .prepare('UPDATE ai_feature_usage_daily SET blocked = blocked + 1, updated_at = ? WHERE day_key = ? AND feature = ?')
    .bind(now, dayKeyUtc(now), input.feature)
    .run();
  await insertCallLog(
    db,
    { feature: input.feature, taskType: input.taskType, provider, modelId, status: 'blocked', errorCode: input.errorCode, retryable: true },
    now,
  );
}

export class AiGuard implements AiCallGuard {
  readonly db: Db;
  readonly policy: AiPolicyConfig;
  readonly now: () => number;
  private inflight = 0;

  constructor(options: AiGuardOptions) {
    this.db = options.db;
    this.policy = options.policy;
    this.now = options.now ?? Date.now;
  }

  private async block(
    context: AiCallContext,
    code: AiGuardBlockCode,
    reasonCode: string,
    message: string,
    now: number,
  ): Promise<AiCallGuardDecision> {
    await recordAiBlockedCall(
      this.db,
      { feature: context.feature, taskType: context.taskType, provider: context.provider, modelId: context.modelId, errorCode: reasonCode },
      now,
    );
    return { allowed: false, code, message };
  }

  async begin(context: AiCallContext): Promise<AiCallGuardDecision> {
    const now = this.now();
    const day = dayKeyUtc(now);
    if (!this.policy.masterEnabled) {
      return this.block(context, 'disabled', 'ai_disabled', 'AI 服务已关闭', now);
    }
    if (!this.policy.features[context.feature]) {
      return this.block(context, 'disabled', 'feature_disabled', `AI 功能 ${context.feature} 已关闭`, now);
    }
    const modelCheck = isModelAllowedForFeature(context.provider, context.modelId, context.feature, this.policy.allowPaidModels);
    if (!modelCheck.allowed) {
      const code = modelCheck.reason === 'capability_not_supported' ? 'unsupported' : 'not_whitelisted';
      const message =
        modelCheck.reason === 'paid_model_disabled'
          ? '收费模型默认禁用，已阻止调用'
          : modelCheck.reason === 'pricing_unknown'
            ? '模型价格状态未知，已阻止调用'
            : modelCheck.reason === 'capability_not_supported'
              ? '模型不支持当前 AI 能力'
              : '模型不在服务端免费白名单中';
      return this.block(context, code, modelCheck.reason, message, now);
    }
    if (this.inflight >= this.policy.maxConcurrency) {
      return this.block(context, 'quota', 'concurrency_limit', 'AI 并发调用已达上限，请稍后重试', now);
    }

    await ensureFeatureUsageRow(this.db, day, context.feature, now);
    const totals = await this.db
      .prepare(
        `SELECT COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(tokens_in + tokens_out), 0) AS tokens
         FROM ai_feature_usage_daily WHERE day_key = ?`,
      )
      .bind(day)
      .first<{ requests: number; tokens: number }>();
    const featureRow = await this.db
      .prepare('SELECT * FROM ai_feature_usage_daily WHERE day_key = ? AND feature = ?')
      .bind(day, context.feature)
      .first<FeatureUsageRow>();
    const featureRequests = Number(featureRow?.requests ?? 0);
    const featureTokens = Number(featureRow?.tokens_in ?? 0) + Number(featureRow?.tokens_out ?? 0);
    const featureRequestLimit = this.policy.featureDailyRequests[context.feature];
    const featureTokenLimit = this.policy.featureDailyTokens[context.feature];
    if (Number(totals?.requests ?? 0) >= this.policy.dailyMaxRequests || featureRequests >= featureRequestLimit) {
      return this.block(context, 'quota', 'daily_request_limit', 'AI 每日调用次数已达上限', now);
    }
    if (Number(totals?.tokens ?? 0) >= this.policy.dailyMaxTokens || featureTokens >= featureTokenLimit) {
      return this.block(context, 'quota', 'daily_token_limit', 'AI 每日 Token 用量已达上限', now);
    }

    const circuit = await this.db
      .prepare('SELECT * FROM ai_circuit_state WHERE provider = ? AND model_id = ?')
      .bind(context.provider, context.modelId)
      .first<CircuitRow>();
    if (circuit?.open_until && Number(circuit.open_until) > now) {
      return this.block(context, 'circuit_open', 'circuit_open', 'AI 服务连续异常，熔断保护中', now);
    }

    const updated = await this.db
      .prepare(
        `UPDATE ai_feature_usage_daily
         SET requests = requests + 1, updated_at = ?
         WHERE day_key = ? AND feature = ? AND requests < ?
           AND (SELECT COALESCE(SUM(requests), 0) FROM ai_feature_usage_daily WHERE day_key = ?) < ?`,
      )
      .bind(now, day, context.feature, featureRequestLimit, day, this.policy.dailyMaxRequests)
      .run();
    if ((updated.meta.changes ?? 0) === 0) {
      return this.block(context, 'quota', 'daily_request_limit', 'AI 每日调用次数已达上限', now);
    }

    this.inflight++;
    let finished = false;
    const finish = async (outcome: AiCallOutcome): Promise<void> => {
      if (finished) return;
      finished = true;
      this.inflight = Math.max(0, this.inflight - 1);
      const finishedAt = this.now();
      const failed = outcome.status === 'failed';
      const rateLimited = outcome.errorCode === 'rate_limit' || outcome.errorCode === 'ai_rate_limit';
      const timedOut = outcome.errorCode === 'timeout' || outcome.errorCode === 'ai_timeout';
      await this.db
        .prepare(
          `UPDATE ai_feature_usage_daily
           SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, failures = failures + ?,
               rate_limited = rate_limited + ?, timeouts = timeouts + ?, updated_at = ?
           WHERE day_key = ? AND feature = ?`,
        )
        .bind(
          Math.max(0, Math.round(outcome.tokensIn)),
          Math.max(0, Math.round(outcome.tokensOut)),
          failed ? 1 : 0,
          rateLimited ? 1 : 0,
          timedOut ? 1 : 0,
          finishedAt,
          day,
          context.feature,
        )
        .run();
      await insertCallLog(
        this.db,
        {
          feature: context.feature,
          taskType: context.taskType,
          provider: context.provider,
          modelId: context.modelId,
          status: outcome.status,
          httpStatus: outcome.httpStatus,
          errorCode: outcome.errorCode,
          retryable: outcome.retryable,
          durationMs: outcome.durationMs,
          tokensIn: outcome.tokensIn,
          tokensOut: outcome.tokensOut,
          costMicros: outcome.costMicros,
        },
        finishedAt,
      );
      const current = await this.db
        .prepare('SELECT * FROM ai_circuit_state WHERE provider = ? AND model_id = ?')
        .bind(context.provider, context.modelId)
        .first<CircuitRow>();
      if (!failed) {
        await this.db
          .prepare(
            `INSERT INTO ai_circuit_state (provider, model_id, consecutive_failures, open_until, last_error_code, updated_at)
             VALUES (?, ?, 0, NULL, NULL, ?)
             ON CONFLICT(provider, model_id) DO UPDATE SET consecutive_failures = 0, open_until = NULL, last_error_code = NULL, updated_at = excluded.updated_at`,
          )
          .bind(context.provider, context.modelId, finishedAt)
          .run();
        return;
      }
      const nextFailures = Number(current?.consecutive_failures ?? 0) + 1;
      const openUntil =
        nextFailures >= this.policy.circuitFailureThreshold ? finishedAt + this.policy.circuitCooldownMs : current?.open_until ?? null;
      await this.db
        .prepare(
          `INSERT INTO ai_circuit_state (provider, model_id, consecutive_failures, open_until, last_error_code, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(provider, model_id) DO UPDATE SET consecutive_failures = excluded.consecutive_failures,
             open_until = excluded.open_until, last_error_code = excluded.last_error_code, updated_at = excluded.updated_at`,
        )
        .bind(context.provider, context.modelId, nextFailures, openUntil, outcome.errorCode, finishedAt)
        .run();
    };
    return { allowed: true, finish };
  }
}

export interface AiObservability extends Record<string, unknown> {
  day_key: string;
  protection: Record<string, unknown>;
  models: Record<string, unknown>[];
  usage_by_provider_model: Record<string, unknown>[];
  feature_usage: Record<string, unknown>[];
  circuits: Record<string, unknown>[];
  totals: Record<string, unknown>;
  recent_calls: Record<string, unknown>[];
}

export async function getAiObservability(
  db: Db,
  dayKey: string,
  policy: AiPolicyConfig,
  extra: Record<string, unknown> = {},
  nowMs: number = Date.now(),
): Promise<AiObservability> {
  const usageRows = await db
    .prepare(
      `SELECT provider, model_id,
         SUM(CASE WHEN status IN ('success', 'failed') THEN 1 ELSE 0 END) AS requests,
         SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successes,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures,
         SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
         SUM(CASE WHEN status = 'cache_hit' THEN 1 ELSE 0 END) AS cache_hits,
         COALESCE(SUM(tokens_in), 0) AS tokens_in,
         COALESCE(SUM(tokens_out), 0) AS tokens_out,
         COALESCE(SUM(cost_micros), 0) AS cost_micros,
         SUM(CASE WHEN error_code IN ('rate_limit', 'ai_rate_limit') THEN 1 ELSE 0 END) AS rate_limited,
         SUM(CASE WHEN error_code IN ('timeout', 'ai_timeout') THEN 1 ELSE 0 END) AS timeouts,
         COALESCE(SUM(duration_ms), 0) AS duration_ms
       FROM ai_call_logs WHERE day_key = ?
       GROUP BY provider, model_id ORDER BY requests DESC, provider ASC, model_id ASC`,
    )
    .bind(dayKey)
    .all<Record<string, unknown>>();
  const providerUsage: Record<string, unknown>[] = usageRows.results.map((row) => {
    const requests = Number(row.requests ?? 0);
    const cacheHits = Number(row.cache_hits ?? 0);
    return {
      ...row,
      requests,
      cache_hits: cacheHits,
      cache_hit_rate: requests + cacheHits > 0 ? Number((cacheHits / (requests + cacheHits)).toFixed(4)) : 0,
      avg_duration_ms: requests > 0 ? Math.round(Number(row.duration_ms ?? 0) / requests) : 0,
    };
  });
  const featureRows = await db
    .prepare('SELECT * FROM ai_feature_usage_daily WHERE day_key = ? ORDER BY feature ASC')
    .bind(dayKey)
    .all<FeatureUsageRow>();
  const circuits = await db.prepare('SELECT * FROM ai_circuit_state ORDER BY provider ASC, model_id ASC').all<CircuitRow>();
  const recent = await db
    .prepare(
      `SELECT id, feature, task_type, provider, model_id, status, http_status, error_code, retryable,
         duration_ms, tokens_in, tokens_out, cost_micros, created_at, user_id
       FROM ai_call_logs WHERE day_key = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
    )
    .bind(dayKey)
    .all<Record<string, unknown>>();

  const totals = {
    requests: 0,
    successes: 0,
    failures: 0,
    blocked: 0,
    cache_hits: 0,
    tokens_in: 0,
    tokens_out: 0,
    cost_micros: 0,
    rate_limited: 0,
    timeouts: 0,
  };
  for (const row of providerUsage) {
    totals.requests += Number(row.requests ?? 0);
    totals.successes += Number(row.successes ?? 0);
    totals.failures += Number(row.failures ?? 0);
    totals.blocked += Number(row.blocked ?? 0);
    totals.cache_hits += Number(row.cache_hits ?? 0);
    totals.tokens_in += Number(row.tokens_in ?? 0);
    totals.tokens_out += Number(row.tokens_out ?? 0);
    totals.cost_micros += Number(row.cost_micros ?? 0);
    totals.rate_limited += Number(row.rate_limited ?? 0);
    totals.timeouts += Number(row.timeouts ?? 0);
  }
  const totalLookups = totals.requests + totals.cache_hits;
  return {
    day_key: dayKey,
    protection: {
      master_enabled: policy.masterEnabled,
      similarity_enabled: policy.similarityEnabled,
      features: policy.features,
      allow_paid_models: policy.allowPaidModels,
      free_only_default: !policy.allowPaidModels,
      pricing_check_mode: 'server_whitelist_manual_verified',
      pricing_verified_at: '2026-12-28',
      daily_max_requests: policy.dailyMaxRequests,
      daily_max_tokens: policy.dailyMaxTokens,
      feature_daily_requests: policy.featureDailyRequests,
      feature_daily_tokens: policy.featureDailyTokens,
      max_concurrency: policy.maxConcurrency,
      timeout_ms: policy.timeoutMs,
      max_retries: policy.maxRetries,
      max_input_chars: policy.maxInputChars,
      circuit_failure_threshold: policy.circuitFailureThreshold,
      circuit_cooldown_ms: policy.circuitCooldownMs,
      user_daily_max_requests: policy.userDailyMaxRequests,
      user_daily_max_tokens: policy.userDailyMaxTokens,
      user_max_concurrency: policy.userMaxConcurrency,
      ...extra,
    },
    models: modelRegistrySnapshot(),
    usage_by_provider_model: providerUsage,
    feature_usage: featureRows.results.map((row) => ({ ...row })),
    circuits: circuits.results.map((row) => ({
      ...row,
      open: Boolean(row.open_until && Number(row.open_until) > nowMs),
    })),
    totals: {
      ...totals,
      cache_hit_rate: totalLookups > 0 ? Number((totals.cache_hits / totalLookups).toFixed(4)) : 0,
    },
    recent_calls: recent.results,
  };
}

export async function acquireAiTaskLock(
  db: Db,
  lockKey: string,
  owner: string,
  now: number,
  ttlMs: number,
): Promise<boolean> {
  await db.prepare('DELETE FROM ai_task_locks WHERE lock_key = ? AND expires_at <= ?').bind(lockKey, now).run();
  const result = await db
    .prepare('INSERT OR IGNORE INTO ai_task_locks (lock_key, owner, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(lockKey, owner, now + ttlMs, now)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function releaseAiTaskLock(db: Db, lockKey: string, owner: string): Promise<void> {
  await db.prepare('DELETE FROM ai_task_locks WHERE lock_key = ? AND owner = ?').bind(lockKey, owner).run();
}
