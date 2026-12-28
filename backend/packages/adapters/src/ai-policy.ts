export type AiFeature = 'readme_translate' | 'content_generate' | 'embedding' | 'rerank';
export type AiModelCapability = 'translate' | 'content_generation' | 'embedding' | 'rerank';
export type AiPricingStatus = 'free' | 'paid' | 'unknown';

export interface AiModelPolicy {
  provider: string;
  modelId: string;
  capabilities: AiModelCapability[];
  pricingStatus: AiPricingStatus;
  pricingNote: string;
  pricingVerifiedAt: string;
  contextTokens: number | null;
  maxInputChars: number;
  maxBatch: number;
  notes: string;
}

export const SILICONFLOW_PROVIDER_ID = 'siliconflow';
export const SILICONFLOW_BASE_URL = 'https://api.siliconflow.cn/v1';
export const SILICONFLOW_TRANSLATE_MODEL = 'tencent/Hunyuan-MT-7B';
export const SILICONFLOW_EMBED_MODEL = 'BAAI/bge-m3';
export const SILICONFLOW_RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';

/**
 * Server-side model whitelist. SiliconFlow has no reliable real-time price API for callers, so
 * pricing is human-verified against the official pricing page and enforced here. Unknown models
 * are always rejected; paid models require explicit server authorization.
 */
export const AI_MODEL_REGISTRY: AiModelPolicy[] = [
  {
    provider: SILICONFLOW_PROVIDER_ID,
    modelId: SILICONFLOW_TRANSLATE_MODEL,
    capabilities: ['translate'],
    pricingStatus: 'free',
    pricingNote: 'official pricing page: input/output free',
    pricingVerifiedAt: '2026-12-28',
    contextTokens: 32768,
    maxInputChars: 8000,
    maxBatch: 1,
    notes: 'Translation-specialized model; only used for README translation chunks.',
  },
  {
    provider: SILICONFLOW_PROVIDER_ID,
    modelId: SILICONFLOW_EMBED_MODEL,
    capabilities: ['embedding'],
    pricingStatus: 'free',
    pricingNote: 'official pricing page: free',
    pricingVerifiedAt: '2026-12-28',
    contextTokens: 8192,
    maxInputChars: 6000,
    maxBatch: 32,
    notes: 'Embedding model; dimensions parameter is not sent because bge-m3 has a fixed dimension.',
  },
  {
    provider: SILICONFLOW_PROVIDER_ID,
    modelId: SILICONFLOW_RERANK_MODEL,
    capabilities: ['rerank'],
    pricingStatus: 'free',
    pricingNote: 'official pricing page: free',
    pricingVerifiedAt: '2026-12-28',
    contextTokens: 8192,
    maxInputChars: 4000,
    maxBatch: 50,
    notes: 'Rerank model; Pro/ variant is paid and is not whitelisted.',
  },
];

export function findModelPolicy(provider: string, modelId: string): AiModelPolicy | null {
  const normalizedProvider = provider.trim().toLowerCase();
  return AI_MODEL_REGISTRY.find((item) => item.provider === normalizedProvider && item.modelId === modelId.trim()) ?? null;
}

export function isModelAllowedForFeature(
  provider: string,
  modelId: string,
  feature: AiFeature,
  allowPaidModels: boolean,
): { allowed: boolean; reason: string; policy: AiModelPolicy | null } {
  const policy = findModelPolicy(provider, modelId);
  if (!policy) return { allowed: false, reason: 'model_not_whitelisted', policy: null };
  const capabilityByFeature: Record<AiFeature, AiModelCapability> = {
    readme_translate: 'translate',
    content_generate: 'content_generation',
    embedding: 'embedding',
    rerank: 'rerank',
  };
  if (!policy.capabilities.includes(capabilityByFeature[feature])) return { allowed: false, reason: 'capability_not_supported', policy };
  if (policy.pricingStatus === 'unknown') return { allowed: false, reason: 'pricing_unknown', policy };
  if (policy.pricingStatus === 'paid' && !allowPaidModels) return { allowed: false, reason: 'paid_model_disabled', policy };
  return { allowed: true, reason: 'ok', policy };
}

export function parseBoolFlag(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  }
  return fallback;
}

export function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.trunc(parsed), max));
}

export interface AiPolicyConfig {
  masterEnabled: boolean;
  similarityEnabled: boolean;
  features: Record<AiFeature, boolean>;
  allowPaidModels: boolean;
  dailyMaxRequests: number;
  dailyMaxTokens: number;
  featureDailyRequests: Record<AiFeature, number>;
  featureDailyTokens: Record<AiFeature, number>;
  maxConcurrency: number;
  timeoutMs: number;
  maxRetries: number;
  maxInputChars: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
  userDailyMaxRequests: number;
  userDailyMaxTokens: number;
  userMaxConcurrency: number;
}

export interface AiPolicyEnv {
  AI_ENABLED?: string | boolean;
  AI_ALLOW_PAID_MODELS?: string | boolean;
  AI_PROVIDER?: string;
  README_TRANSLATE_ENABLED?: string | boolean;
  AI_README_TRANSLATE_ENABLED?: string | boolean;
  AI_CONTENT_ENABLED?: string | boolean;
  AI_EMBEDDING_ENABLED?: string | boolean;
  AI_RERANK_ENABLED?: string | boolean;
  AI_SIMILARITY_ENABLED?: string | boolean;
  README_TRANSLATE_DAILY_LIMIT?: string | number;
  AI_DAILY_MAX_REQUESTS?: string | number;
  AI_DAILY_MAX_TOKENS?: string | number;
  AI_README_TRANSLATE_DAILY_REQUESTS?: string | number;
  AI_README_TRANSLATE_DAILY_TOKENS?: string | number;
  AI_CONTENT_DAILY_REQUESTS?: string | number;
  AI_EMBEDDING_DAILY_REQUESTS?: string | number;
  AI_EMBEDDING_DAILY_TOKENS?: string | number;
  AI_RERANK_DAILY_REQUESTS?: string | number;
  AI_RERANK_DAILY_TOKENS?: string | number;
  AI_MAX_CONCURRENCY?: string | number;
  SILICONFLOW_TIMEOUT_MS?: string | number;
  SILICONFLOW_MAX_RETRIES?: string | number;
  AI_MAX_INPUT_CHARS?: string | number;
  AI_CIRCUIT_FAILURE_THRESHOLD?: string | number;
  AI_CIRCUIT_COOLDOWN_SECONDS?: string | number;
  AI_USER_DAILY_MAX_REQUESTS?: string | number;
  AI_USER_DAILY_MAX_TOKENS?: string | number;
  AI_USER_MAX_CONCURRENCY?: string | number;
}

export function resolveAiPolicy(env: AiPolicyEnv): AiPolicyConfig {
  const masterEnabled = parseBoolFlag(env.AI_ENABLED, true);
  const readmeEnabled = parseBoolFlag(env.AI_README_TRANSLATE_ENABLED, parseBoolFlag(env.README_TRANSLATE_ENABLED, true));
  const embeddingEnabled = parseBoolFlag(env.AI_EMBEDDING_ENABLED, false);
  const rerankEnabled = parseBoolFlag(env.AI_RERANK_ENABLED, false);
  const similarityEnabled = parseBoolFlag(env.AI_SIMILARITY_ENABLED, false);
  const legacyContentMax = env.AI_DAILY_MAX_REQUESTS;
  const textLimit = boundedInt(env.README_TRANSLATE_DAILY_LIMIT, 60, 1, 10_000);
  return {
    masterEnabled,
    similarityEnabled,
    features: {
      readme_translate: readmeEnabled,
      content_generate: parseBoolFlag(env.AI_CONTENT_ENABLED, true),
      embedding: embeddingEnabled || similarityEnabled,
      rerank: rerankEnabled,
    },
    allowPaidModels: parseBoolFlag(env.AI_ALLOW_PAID_MODELS, false),
    dailyMaxRequests: boundedInt(env.AI_DAILY_MAX_REQUESTS, 200, 1, 100_000),
    dailyMaxTokens: boundedInt(env.AI_DAILY_MAX_TOKENS, 300_000, 1, 100_000_000),
    featureDailyRequests: {
      readme_translate: boundedInt(env.AI_README_TRANSLATE_DAILY_REQUESTS ?? textLimit, Math.min(120, textLimit * 2), 1, 100_000),
      content_generate: boundedInt(env.AI_CONTENT_DAILY_REQUESTS ?? legacyContentMax, 60, 1, 100_000),
      embedding: boundedInt(env.AI_EMBEDDING_DAILY_REQUESTS, 200, 1, 100_000),
      rerank: boundedInt(env.AI_RERANK_DAILY_REQUESTS, 100, 1, 100_000),
    },
    featureDailyTokens: {
      readme_translate: boundedInt(env.AI_README_TRANSLATE_DAILY_TOKENS, 150_000, 1, 100_000_000),
      content_generate: boundedInt(env.AI_DAILY_MAX_TOKENS, 300_000, 1, 100_000_000),
      embedding: boundedInt(env.AI_EMBEDDING_DAILY_TOKENS, 100_000, 1, 100_000_000),
      rerank: boundedInt(env.AI_RERANK_DAILY_TOKENS, 100_000, 1, 100_000_000),
    },
    maxConcurrency: boundedInt(env.AI_MAX_CONCURRENCY, 3, 1, 50),
    timeoutMs: boundedInt(env.SILICONFLOW_TIMEOUT_MS, 45_000, 50, 120_000),
    maxRetries: boundedInt(env.SILICONFLOW_MAX_RETRIES, 1, 0, 2),
    maxInputChars: boundedInt(env.AI_MAX_INPUT_CHARS, 8000, 200, 32_000),
    circuitFailureThreshold: boundedInt(env.AI_CIRCUIT_FAILURE_THRESHOLD, 3, 1, 20),
    circuitCooldownMs: boundedInt(env.AI_CIRCUIT_COOLDOWN_SECONDS, 60, 5, 3600) * 1000,
    userDailyMaxRequests: boundedInt(env.AI_USER_DAILY_MAX_REQUESTS, 60, 1, 100_000),
    userDailyMaxTokens: boundedInt(env.AI_USER_DAILY_MAX_TOKENS, 60_000, 1, 10_000_000),
    userMaxConcurrency: boundedInt(env.AI_USER_MAX_CONCURRENCY, 1, 1, 10),
  };
}

export function modelRegistrySnapshot(): Record<string, unknown>[] {
  return AI_MODEL_REGISTRY.map((policy) => ({
    provider: policy.provider,
    model_id: policy.modelId,
    capabilities: policy.capabilities,
    pricing_status: policy.pricingStatus,
    pricing_note: policy.pricingNote,
    pricing_verified_at: policy.pricingVerifiedAt,
    context_tokens: policy.contextTokens,
    max_input_chars: policy.maxInputChars,
    max_batch: policy.maxBatch,
  }));
}
