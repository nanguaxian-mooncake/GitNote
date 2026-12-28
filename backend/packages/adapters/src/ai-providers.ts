import type { AiCallGuard, AiProvider } from './ai.ts';
import { DeepSeekProvider, TemplateProvider, WorkersAiProvider } from './ai.ts';
import type { AiFeature } from './ai-policy.ts';
import {
  SILICONFLOW_BASE_URL,
  SILICONFLOW_EMBED_MODEL,
  SILICONFLOW_PROVIDER_ID,
  SILICONFLOW_RERANK_MODEL,
  SILICONFLOW_TRANSLATE_MODEL,
  isModelAllowedForFeature,
  resolveAiPolicy,
} from './ai-policy.ts';
import type { AiPolicyEnv } from './ai-policy.ts';
import { SiliconFlowProvider } from './siliconflow.ts';

export interface AiEnvConfig extends AiPolicyEnv {
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  DEEPSEEK_BASE_URL?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  WORKERS_AI_MODEL?: string;
  README_TRANSLATE_MAX_CHARS?: string | number;
  README_TRANSLATE_CHUNKS?: string | number;
  SILICONFLOW_API_KEY?: string;
  SILICONFLOW_BASE_URL?: string;
  SILICONFLOW_TRANSLATE_MODEL?: string;
  SILICONFLOW_EMBED_MODEL?: string;
  SILICONFLOW_RERANK_MODEL?: string;
  AI?: { run: (model: string, inputs: Record<string, unknown>) => Promise<unknown> };
  fetchImpl?: typeof fetch;
  now?: () => number;
  guard?: AiCallGuard;
}

export interface AiProviderSet {
  primary: AiProvider[];
  templates: TemplateProvider;
  translators: AiProvider[];
  embedders: AiProvider[];
  rerankers: AiProvider[];
  diagnostics: string[];
}

export function createAiProviders(env: AiEnvConfig): AiProviderSet {
  const policy = resolveAiPolicy(env);
  const diagnostics: string[] = [];
  const primary: AiProvider[] = [];
  const translators: AiProvider[] = [];
  const embedders: AiProvider[] = [];
  const rerankers: AiProvider[] = [];
  const templates = new TemplateProvider();
  if (!policy.masterEnabled) {
    diagnostics.push('ai_disabled');
    return { primary, templates, translators, embedders, rerankers, diagnostics };
  }
  const mode = (env.AI_PROVIDER ?? 'auto').trim().toLowerCase();
  const auto = mode === 'auto';
  const siliconflowMode = auto || mode === 'siliconflow' || mode === 'silicon_flow';
  const workersMode = auto || mode === 'workers_ai' || mode === 'workers-ai';
  const deepseekMode = mode === 'deepseek';
  const fetchImpl = env.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = env.now ?? Date.now;
  const baseUrl = (env.SILICONFLOW_BASE_URL || SILICONFLOW_BASE_URL).replace(/\/+$/, '');

  const buildSiliconFlow = (feature: AiFeature, modelId: string): SiliconFlowProvider | null => {
    const allowed = isModelAllowedForFeature(SILICONFLOW_PROVIDER_ID, modelId, feature, policy.allowPaidModels);
    if (!allowed.allowed) {
      diagnostics.push(`siliconflow_model_blocked:${feature}:${allowed.reason}`);
      return null;
    }
    if (!env.SILICONFLOW_API_KEY) {
      diagnostics.push(`siliconflow_key_missing:${feature}`);
      return null;
    }
    try {
      return new SiliconFlowProvider({
        apiKey: env.SILICONFLOW_API_KEY,
        modelId,
        baseUrl,
        fetchImpl,
        now,
        timeoutMs: policy.timeoutMs,
        maxRetries: policy.maxRetries,
        maxInputChars: policy.maxInputChars,
        guard: env.guard,
        allowNonFree: false,
      });
    } catch (error) {
      diagnostics.push(`siliconflow_init_failed:${feature}:${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
      return null;
    }
  };

  if (workersMode) {
    if (env.AI) {
      const provider = new WorkersAiProvider({ aiBinding: env.AI, modelId: env.WORKERS_AI_MODEL || undefined, fetchImpl });
      if (policy.features.content_generate) primary.push(provider);
      if (policy.features.readme_translate) translators.push(provider);
    } else if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
      const provider = new WorkersAiProvider({
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        apiToken: env.CLOUDFLARE_API_TOKEN,
        modelId: env.WORKERS_AI_MODEL || undefined,
        fetchImpl,
      });
      if (policy.features.content_generate) primary.push(provider);
      if (policy.features.readme_translate) translators.push(provider);
    }
  }

  if (env.DEEPSEEK_API_KEY && !deepseekMode) {
    diagnostics.push(policy.allowPaidModels ? 'deepseek_requires_explicit_provider' : 'deepseek_paid_disabled');
  }
  if (deepseekMode) {
    if (env.DEEPSEEK_API_KEY && policy.allowPaidModels) {
      const provider = new DeepSeekProvider({
        apiKey: env.DEEPSEEK_API_KEY,
        modelId: env.DEEPSEEK_MODEL || 'deepseek-flash',
        baseUrl: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
        fetchImpl,
        now,
      });
      if (policy.features.content_generate) primary.push(provider);
      if (policy.features.readme_translate) translators.push(provider);
    } else if (env.DEEPSEEK_API_KEY) {
      diagnostics.push('deepseek_paid_disabled');
    }
  }

  if (siliconflowMode && policy.features.readme_translate) {
    const modelId = env.SILICONFLOW_TRANSLATE_MODEL || SILICONFLOW_TRANSLATE_MODEL;
    const translator = buildSiliconFlow('readme_translate', modelId);
    if (translator) translators.unshift(translator);
  }
  if (siliconflowMode && policy.features.embedding) {
    const embedder = buildSiliconFlow('embedding', env.SILICONFLOW_EMBED_MODEL || SILICONFLOW_EMBED_MODEL);
    if (embedder) embedders.push(embedder);
  }
  if (siliconflowMode && policy.features.rerank) {
    const reranker = buildSiliconFlow('rerank', env.SILICONFLOW_RERANK_MODEL || SILICONFLOW_RERANK_MODEL);
    if (reranker) rerankers.push(reranker);
  }

  return { primary, templates, translators, embedders, rerankers, diagnostics };
}
