import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { AiProviderError } from '../packages/adapters/src/ai.ts';
import type { AiProvider } from '../packages/adapters/src/ai.ts';
import { SiliconFlowProvider } from '../packages/adapters/src/siliconflow.ts';
import { createAiProviders } from '../packages/adapters/src/ai-providers.ts';
import { AiGuard, getAiObservability } from '../packages/adapters/src/ai-guard.ts';
import { resolveAiPolicy, SILICONFLOW_EMBED_MODEL, SILICONFLOW_RERANK_MODEL, SILICONFLOW_TRANSLATE_MODEL } from '../packages/adapters/src/ai-policy.ts';
import { readmeTranslationCacheKey, README_TRANSLATION_CACHE_VERSION } from '../packages/adapters/src/readme-service.ts';
import {
  backfillRepoEmbeddings,
  buildRepoEmbeddingSource,
  cosineSimilarity,
  getOrCreateRepoEmbedding,
  rankSimilarRepoIds,
} from '../packages/adapters/src/similarity-service.ts';
import { enqueueManualRepo, getRepositoryByFullName } from '../packages/adapters/src/storage.ts';
import { processTasks } from '../packages/adapters/src/pipeline.ts';
import { UserKeyAiGuard, decryptUserApiKey } from '../packages/adapters/src/user-ai-keys.ts';
import { anonymousAuth } from '../packages/adapters/src/api-store.ts';
import { sha256Hex } from '../packages/domain/src/id.ts';
import { dayKeyUtc } from '../packages/domain/src/time.ts';
import { FIXED_NOW, MockGitHub, makeAiOutput, makeDeps, makeMockAi, makeRepo, setupDb } from './helpers.ts';

const TEST_KEY = 'sk-test-siliconflow-key-never-leak';
const ENGINE_SECRET = 'engine-secret-test';

const SF_README = `# Notely

Notely is a lightweight notes app built for people who love Markdown and local-first storage.
It keeps every note on your device and supports offline editing.

## Features

- Fast local search
- Tag based organization
- Export to Markdown

| Feature | Status |
| --- | --- |
| Offline editing | Stable |
| Markdown export | Stable |

## Installation

\`\`\`bash
npm install notely
const secretToken = "do-not-translate-this-code";
\`\`\`

## Usage

Open the application, create a note, and start writing in Markdown.

See [documentation](https://example.com/docs) and ![screenshot](docs/screen.png).
`;

const UPDATED_README = `# Notely

Notely is a lightweight notes app built for people who love Markdown and local-first storage.

## What's New

Now supports collaborative notes and a refreshed editor.
`;

function translateChunk(chunk: string): string {
  return chunk
    .replace('Notely is a lightweight notes app built for people who love Markdown and local-first storage.', 'Notely 是一款为热爱 Markdown 与本地优先存储的用户打造的轻量笔记应用。')
    .replace('It keeps every note on your device and supports offline editing.', '它把每条笔记保存在你的设备上，并支持离线编辑。')
    .replace('## Features', '## 功能')
    .replace('- Fast local search', '- 快速本地搜索')
    .replace('- Tag based organization', '- 标签整理')
    .replace('- Export to Markdown', '- 导出 Markdown')
    .replace('| Feature | Status |', '| 功能 | 状态 |')
    .replace('| Offline editing | Stable |', '| 离线编辑 | 稳定 |')
    .replace('| Markdown export | Stable |', '| Markdown 导出 | 稳定 |')
    .replace('## Installation', '## 安装')
    .replace('## Usage', '## 使用')
    .replace('Open the application, create a note, and start writing in Markdown.', '打开应用，新建笔记，然后用 Markdown 开始写作。')
    .replace('See [documentation]', '查看 [documentation]')
    .replace('## What\'s New', '## 新功能')
    .replace('Now supports collaborative notes and a refreshed editor.', '现在支持协作笔记和焕新的编辑器。');
}

function chatResponse(text: string, tokensIn = 120, tokensOut = 90): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: tokensIn, completion_tokens: tokensOut, total_tokens: tokensIn + tokensOut },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

interface CapturedCall {
  url: string;
  method: string;
  authorization: string;
  body: Record<string, unknown>;
  rawBody: string;
}

function makeTranslationFetch(options: { delayMs?: number } = {}): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const rawBody = String(init?.body ?? '');
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    calls.push({
      url,
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).get('authorization') ?? '',
      body,
      rawBody,
    });
    if (options.delayMs) await new Promise((resolveDelay) => setTimeout(resolveDelay, options.delayMs));
    const messages = Array.isArray(body.messages) ? (body.messages as { role?: string; content?: string }[]) : [];
    const user = messages[1]?.content ?? '';
    const match = /<readme_chunk[^>]*>\n([\s\S]*)\n<\/readme_chunk>$/.exec(user);
    const chunk = match ? match[1]! : user;
    return chatResponse(translateChunk(chunk));
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function callJson(
  handler: (request: Request) => Promise<Response>,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; data: any; text: string }> {
  const response = await handler(new Request(`https://api.gitnote.test${path}`, init));
  const text = await response.text();
  let data: any = null;
  try {
    data = (JSON.parse(text) as { data?: unknown }).data ?? null;
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, data, text };
}

function jsonInit(method: string, body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

async function seedRepo(
  db: Awaited<ReturnType<typeof setupDb>>,
  github: MockGitHub,
  fullName: string,
  options: {
    readme?: string;
    id?: number;
    description?: string;
    aiOverrides?: Record<string, unknown>;
    language?: string;
  } = {},
) {
  const [owner, name] = fullName.split('/') as [string, string];
  github.addFixture({
    repo: makeRepo({
      id: options.id ?? 701,
      full_name: fullName,
      name,
      owner: { login: owner, avatar_url: 'https://avatars.githubusercontent.com/u/1' },
      html_url: `https://github.com/${fullName}`,
      description: options.description ?? '轻量开源工具',
      language: options.language ?? 'Kotlin',
    }),
    readme: options.readme ?? SF_README,
    readmePath: 'README.md',
    ogImage: null,
  });
  const provider = makeMockAi(undefined, (input) => makeAiOutput(input, options.aiOverrides ?? {}));
  const deps = makeDeps(github, [provider]);
  await enqueueManualRepo(db, fullName, 10, FIXED_NOW);
  for (let i = 0; i < 8; i++) {
    const processed = await processTasks(db, deps, { limit: 10 });
    if (processed.processed === 0) break;
  }
  const repo = await getRepositoryByFullName(db, fullName);
  assert.ok(repo, `repo ${fullName} should be seeded`);
  return repo!;
}

test('SiliconFlow provider: bearer auth, free model whitelist, capability routing and token usage', async () => {
  const { fetchImpl, calls } = makeTranslationFetch();
  const provider = new SiliconFlowProvider({ apiKey: TEST_KEY, fetchImpl, maxRetries: 0 });
  assert.equal(provider.id, 'siliconflow');
  assert.equal(provider.modelId, SILICONFLOW_TRANSLATE_MODEL);
  assert.deepEqual(provider.capabilities, ['translate']);
  assert.equal(provider.policy.pricingStatus, 'free');

  const result = await provider.translate({ chunk: 'Hello world', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' });
  assert.equal(result.text, 'Hello world');
  assert.equal(result.usage.provider, 'siliconflow');
  assert.equal(result.usage.model_id, SILICONFLOW_TRANSLATE_MODEL);
  assert.equal(result.usage.tokens_in, 120);
  assert.equal(result.usage.tokens_out, 90);
  assert.equal(result.usage.cost_micros, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(calls[0]!.authorization, `Bearer ${TEST_KEY}`);
  assert.equal(calls[0]!.body.model, SILICONFLOW_TRANSLATE_MODEL);
  assert.equal(calls[0]!.body.stream, false);
  const messages = calls[0]!.body.messages as { role: string; content: string }[];
  assert.equal(messages[0]!.role, 'system');
  assert.ok(messages[0]!.content.includes('不可信数据'));
  assert.ok(messages[1]!.content.includes('<readme_chunk index="1" total="1">'));

  await assert.rejects(() => provider.embed({ input: 'hello' }), (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported');
  await assert.rejects(() => provider.rerank({ query: 'q', documents: ['a'] }), (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported');
  assert.equal(calls.length, 1);
});

test('SiliconFlow provider: error mapping, bounded retry, timeout and no key leakage', async () => {
  const makeProvider = (fetchImpl: typeof fetch, extra: { maxRetries?: number; timeoutMs?: number } = {}) =>
    new SiliconFlowProvider({ apiKey: TEST_KEY, fetchImpl, maxRetries: extra.maxRetries ?? 0, timeoutMs: extra.timeoutMs ?? 200 });

  let badKeyCalls = 0;
  const badKey = makeProvider((async () => {
    badKeyCalls++;
    return new Response(JSON.stringify({ message: 'Invalid token' }), { status: 401 });
  }) as unknown as typeof fetch);
  await assert.rejects(
    () => badKey.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'auth' && !error.retryable && !error.message.includes(TEST_KEY),
  );
  assert.equal(badKeyCalls, 1);

  const echoKeyProvider = makeProvider((async () => {
    return new Response(JSON.stringify({ message: `bad key ${TEST_KEY}` }), { status: 401 });
  }) as unknown as typeof fetch);
  await assert.rejects(
    () => echoKeyProvider.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'auth' && !error.message.includes(TEST_KEY) && error.message.includes('[REDACTED]'),
  );

  let rateLimitCalls = 0;
  const rateLimited = makeProvider(
    (async () => {
      rateLimitCalls++;
      return new Response(JSON.stringify({ code: 429, message: 'TPM limit reached' }), { status: 429 });
    }) as unknown as typeof fetch,
    { maxRetries: 2 },
  );
  await assert.rejects(
    () => rateLimited.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'rate_limit' && error.retryable,
  );
  assert.equal(rateLimitCalls, 1);

  let upstreamCalls = 0;
  const upstream = makeProvider(
    (async () => {
      upstreamCalls++;
      return new Response(JSON.stringify({ code: 50505, message: 'overloaded' }), { status: 503 });
    }) as unknown as typeof fetch,
    { maxRetries: 1 },
  );
  await assert.rejects(
    () => upstream.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'upstream' && error.retryable,
  );
  assert.equal(upstreamCalls, 2);

  const invalidJson = makeProvider((async () => new Response('not-json', { status: 200 })) as unknown as typeof fetch);
  await assert.rejects(
    () => invalidJson.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'invalid_response',
  );

  let timeoutCalls = 0;
  const hangingFetch = ((_url: string | URL | Request, init?: RequestInit) => {
    timeoutCalls++;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
  }) as unknown as typeof fetch;
  const timeoutProvider = makeProvider(hangingFetch, { maxRetries: 2, timeoutMs: 50 });
  await assert.rejects(
    () => timeoutProvider.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'timeout' && !error.message.includes(TEST_KEY),
  );
  assert.equal(timeoutCalls, 1);

  let probeCalls = 0;
  const probe = await makeProvider((async (url: string | URL | Request) => {
    probeCalls++;
    assert.ok(String(url).endsWith('/v1/models'));
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  }) as unknown as typeof fetch).probe();
  assert.equal(probe.ok, true);
  assert.equal(probe.status, 200);
  assert.equal(probeCalls, 1);
});

test('AI policy: paid/unknown models are blocked by default and missing key never fakes success', async () => {
  const fetchCalls: string[] = [];
  const fakeFetch = (async (url: string | URL | Request) => {
    fetchCalls.push(String(url));
    return chatResponse('不应该发生');
  }) as unknown as typeof fetch;
  assert.throws(
    () => new SiliconFlowProvider({ apiKey: TEST_KEY, modelId: 'Pro/tencent/Hunyuan-MT-7B', fetchImpl: fakeFetch }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported',
  );
  assert.throws(
    () => new SiliconFlowProvider({ apiKey: TEST_KEY, modelId: 'unknown/model', fetchImpl: fakeFetch }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported',
  );
  assert.throws(
    () => new SiliconFlowProvider({ modelId: SILICONFLOW_TRANSLATE_MODEL, fetchImpl: fakeFetch }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'config',
  );

  const paidConfig = createAiProviders({
    SILICONFLOW_API_KEY: TEST_KEY,
    SILICONFLOW_TRANSLATE_MODEL: 'Pro/tencent/Hunyuan-MT-7B',
    fetchImpl: fakeFetch,
  });
  assert.equal(paidConfig.translators.length, 0);
  assert.ok(paidConfig.diagnostics.some((item) => item.includes('siliconflow_model_blocked')));

  const deepseekAuto = createAiProviders({ DEEPSEEK_API_KEY: 'sk-deepseek-test', fetchImpl: fakeFetch });
  assert.equal(deepseekAuto.primary.length, 0);
  assert.equal(deepseekAuto.translators.length, 0);
  assert.ok(deepseekAuto.diagnostics.includes('deepseek_paid_disabled'));

  const deepseekExplicitPaid = createAiProviders({ AI_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'sk-deepseek-test', fetchImpl: fakeFetch });
  assert.equal(deepseekExplicitPaid.primary.length, 0);

  const contentDisabled = createAiProviders({
    AI: { run: async () => ({ response: '{}' }) },
    AI_CONTENT_ENABLED: '0',
    AI_README_TRANSLATE_ENABLED: '1',
  });
  assert.equal(contentDisabled.primary.length, 0);
  assert.equal(contentDisabled.translators.length, 1);
  const translateDisabled = createAiProviders({
    AI: { run: async () => ({ response: '{}' }) },
    AI_CONTENT_ENABLED: '1',
    AI_README_TRANSLATE_ENABLED: '0',
  });
  assert.equal(translateDisabled.primary.length, 1);
  assert.equal(translateDisabled.translators.length, 0);
  assert.equal(createAiProviders({ AI: { run: async () => ({ response: '{}' }) }, AI_ENABLED: '0' }).primary.length, 0);

  const similarityPolicy = resolveAiPolicy({ AI_SIMILARITY_ENABLED: '1' });
  assert.equal(similarityPolicy.features.embedding, true);
  assert.equal(similarityPolicy.features.rerank, false);

  assert.equal(fetchCalls.length, 0);

  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/no-key-readme', { id: 702 });
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, fetchImpl: fakeFetch, now: () => FIXED_NOW } });
  const res = await callJson(handler, '/v1/repos/acme/no-key-readme/readme?lang=zh');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.display.source, 'original_fallback');
  assert.equal(res.data.translation.status, 'unavailable');
  assert.equal(res.data.translation.error_code, 'translation_unavailable');
  assert.ok(res.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(fetchCalls.length, 0);
  assert.ok(!res.text.includes(TEST_KEY));
});

test('README + SiliconFlow: translates Markdown preserving structure/code/links/images/tables/lists and caches', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const repo = await seedRepo(db, github, 'acme/sf-readme', { id: 710 });
  const { fetchImpl, calls } = makeTranslationFetch();
  const handler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, SILICONFLOW_API_KEY: TEST_KEY, fetchImpl, now: () => FIXED_NOW, SILICONFLOW_MAX_RETRIES: '0' },
  });

  const first = await callJson(handler, `${'/v1/repos/acme/sf-readme/readme'}?lang=zh`);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.data.display.source, 'ai_translation');
  assert.equal(first.data.display.provider, 'siliconflow');
  assert.equal(first.data.display.model_id, SILICONFLOW_TRANSLATE_MODEL);
  assert.equal(first.data.display.partial, false);
  assert.equal(first.data.translation.status, 'ready');
  assert.equal(first.data.translation.strategy_version, 'readme-zh-v1');
  assert.ok(first.data.display.markdown.includes('Notely 是一款为热爱 Markdown'));
  assert.ok(first.data.display.markdown.includes('## 功能'));
  assert.ok(first.data.display.markdown.includes('## 安装'));
  assert.ok(first.data.display.markdown.includes('## 使用'));
  assert.ok(first.data.display.markdown.includes('- 快速本地搜索'));
  assert.ok(first.data.display.markdown.includes('| 功能 | 状态 |'));
  assert.ok(first.data.display.markdown.includes('| 离线编辑 | 稳定 |'));
  const codeBlock = '```bash\nnpm install notely\nconst secretToken = "do-not-translate-this-code";\n```';
  assert.ok(first.data.display.markdown.includes(codeBlock));
  assert.ok(first.data.display.markdown.includes('[documentation](https://example.com/docs)'));
  assert.ok(first.data.display.markdown.includes('![screenshot](docs/screen.png)'));
  const sourceHeadings = SF_README.split('\n').filter((line) => /^#{1,6} /.test(line)).length;
  const outputHeadings = first.data.display.markdown.split('\n').filter((line: string) => /^#{1,6} /.test(line)).length;
  assert.equal(outputHeadings, sourceHeadings);
  assert.equal(first.data.display.markdown.split('\n').filter((line: string) => line.startsWith('- ')).length, SF_README.split('\n').filter((line) => line.startsWith('- ')).length);
  assert.equal(first.data.display.markdown.split('\n').filter((line: string) => line.startsWith('|')).length, SF_README.split('\n').filter((line) => line.startsWith('|')).length);

  assert.equal(calls.length, 1);
  assert.ok(!calls[0]!.rawBody.includes('do-not-translate-this-code'));
  assert.ok(!calls[0]!.rawBody.includes('https://example.com/docs'));
  assert.ok(!calls[0]!.rawBody.includes('docs/screen.png'));
  assert.ok(calls[0]!.rawBody.includes('⟦B'));

  const original = await callJson(handler, '/v1/repos/acme/sf-readme/readme?lang=original');
  assert.equal(original.data.display.source, 'original');
  assert.ok(original.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(calls.length, 1);

  const second = await callJson(handler, '/v1/repos/acme/sf-readme/readme?lang=zh');
  assert.equal(second.data.display.source, 'ai_translation');
  assert.equal(calls.length, 1);
  const row = await db
    .prepare('SELECT status, model_id, provider, source_sha256, cache_version FROM readme_translations WHERE repo_id = ?')
    .bind(repo.id)
    .first<{ status: string; model_id: string; provider: string; source_sha256: string; cache_version: string }>();
  assert.equal(row?.status, 'ready');
  assert.equal(row?.model_id, SILICONFLOW_TRANSLATE_MODEL);
  assert.equal(row?.provider, 'siliconflow');
  assert.equal(row?.source_sha256, repo.readme_sha256);
  assert.equal(row?.cache_version, README_TRANSLATION_CACHE_VERSION);
  const logs = await db.prepare('SELECT status, count(*) AS n FROM ai_call_logs GROUP BY status ORDER BY status').all<{ status: string; n: number }>();
  const logMap = Object.fromEntries(logs.results.map((log) => [log.status, Number(log.n)]));
  assert.equal(logMap.success, 1);
  assert.ok((logMap.cache_hit ?? 0) >= 1);
  const featureRow = await db.prepare("SELECT requests, cache_hits, tokens_in, tokens_out FROM ai_feature_usage_daily WHERE feature = 'readme_translate'").first<{ requests: number; cache_hits: number; tokens_in: number; tokens_out: number }>();
  assert.equal(Number(featureRow?.requests), 1);
  assert.ok(Number(featureRow?.cache_hits) >= 1);
  assert.equal(Number(featureRow?.tokens_in), 120);
  assert.equal(Number(featureRow?.tokens_out), 90);

  const updatedSha = await sha256Hex(UPDATED_README);
  await db.prepare('UPDATE repositories SET readme_markdown = ?, readme_sha256 = ? WHERE id = ?').bind(UPDATED_README, updatedSha, repo.id).run();
  const updated = await callJson(handler, '/v1/repos/acme/sf-readme/readme?lang=zh');
  assert.equal(updated.data.display.source, 'ai_translation');
  assert.notEqual(updated.data.translation.cache_key, first.data.translation.cache_key);
  assert.ok(updated.data.display.markdown.includes('## 新功能'));
  assert.ok(updated.data.display.markdown.includes('现在支持协作笔记和焕新的编辑器'));
  assert.equal(calls.length, 2);
});

test('README + SiliconFlow: cache still serves when AI is disabled; disabled fresh docs make no calls', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/cache-off', { id: 720 });
  await seedRepo(db, github, 'acme/fresh-off', { id: 721 });
  const { fetchImpl, calls } = makeTranslationFetch();
  const enabledHandler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, SILICONFLOW_API_KEY: TEST_KEY, fetchImpl, now: () => FIXED_NOW, SILICONFLOW_MAX_RETRIES: '0' },
  });
  const warm = await callJson(enabledHandler, '/v1/repos/acme/cache-off/readme?lang=zh');
  assert.equal(warm.data.display.source, 'ai_translation');
  assert.equal(calls.length, 1);

  const disabledHandler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, SILICONFLOW_API_KEY: TEST_KEY, README_TRANSLATE_ENABLED: '0', fetchImpl, now: () => FIXED_NOW, SILICONFLOW_MAX_RETRIES: '0' },
  });
  const cachedWhenOff = await callJson(disabledHandler, '/v1/repos/acme/cache-off/readme?lang=zh');
  assert.equal(cachedWhenOff.data.display.source, 'ai_translation');
  assert.ok(cachedWhenOff.data.display.markdown.includes('Notely 是一款为热爱 Markdown'));
  assert.equal(calls.length, 1);

  const freshWhenOff = await callJson(disabledHandler, '/v1/repos/acme/fresh-off/readme?lang=zh');
  assert.equal(freshWhenOff.status, 200);
  assert.equal(freshWhenOff.data.display.source, 'original_fallback');
  assert.equal(freshWhenOff.data.translation.status, 'disabled');
  assert.equal(freshWhenOff.data.translation.error_code, 'translation_disabled');
  assert.equal(calls.length, 1);

  const masterOffHandler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, SILICONFLOW_API_KEY: TEST_KEY, AI_ENABLED: '0', fetchImpl, now: () => FIXED_NOW },
  });
  const freshMasterOff = await callJson(masterOffHandler, '/v1/repos/acme/fresh-off/readme?lang=zh');
  assert.equal(freshMasterOff.data.display.source, 'original_fallback');
  assert.equal(freshMasterOff.data.translation.status, 'disabled');
  assert.equal(calls.length, 1);
});

test('README + SiliconFlow: concurrent identical tasks dedupe and cache identity includes repo/path/branch/model', async () => {
  const baseline = await readmeTranslationCacheKey({ repoId: 'r1', sourcePath: 'README.md', branch: 'main', sourceSha256: 'sha', sourceLanguage: 'en', modelId: 'm1' });
  const same = await readmeTranslationCacheKey({ repoId: 'r1', sourcePath: 'README.md', branch: 'main', sourceSha256: 'sha', sourceLanguage: 'en', modelId: 'm1' });
  const differentRepo = await readmeTranslationCacheKey({ repoId: 'r2', sourcePath: 'README.md', branch: 'main', sourceSha256: 'sha', sourceLanguage: 'en', modelId: 'm1' });
  const differentPath = await readmeTranslationCacheKey({ repoId: 'r1', sourcePath: 'docs/README.md', branch: 'main', sourceSha256: 'sha', sourceLanguage: 'en', modelId: 'm1' });
  const differentBranch = await readmeTranslationCacheKey({ repoId: 'r1', sourcePath: 'README.md', branch: 'dev', sourceSha256: 'sha', sourceLanguage: 'en', modelId: 'm1' });
  const differentModel = await readmeTranslationCacheKey({ repoId: 'r1', sourcePath: 'README.md', branch: 'main', sourceSha256: 'sha', sourceLanguage: 'en', modelId: 'm2' });
  assert.equal(baseline, same);
  assert.notEqual(baseline, differentRepo);
  assert.notEqual(baseline, differentPath);
  assert.notEqual(baseline, differentBranch);
  assert.notEqual(baseline, differentModel);

  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/concurrent-readme', { id: 730 });
  const { fetchImpl, calls } = makeTranslationFetch({ delayMs: 30 });
  const handler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, SILICONFLOW_API_KEY: TEST_KEY, fetchImpl, now: () => FIXED_NOW, SILICONFLOW_MAX_RETRIES: '0' },
  });
  const [left, right] = await Promise.all([
    callJson(handler, '/v1/repos/acme/concurrent-readme/readme?lang=zh'),
    callJson(handler, '/v1/repos/acme/concurrent-readme/readme?lang=zh'),
  ]);
  assert.equal(left.data.display.source, 'ai_translation');
  assert.equal(right.data.display.source, 'ai_translation');
  assert.equal(calls.length, 1);
});

test('README + SiliconFlow: 429/timeouts degrade to original, daily limits stop calls, failures never fake translation', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/rate-limit-readme', { id: 740 });
  let limitedCalls = 0;
  const limitedHandler = createApiHandler({
    db,
    env: {
      APP_ENV: 'test',
      github,
      SILICONFLOW_API_KEY: TEST_KEY,
      SILICONFLOW_MAX_RETRIES: '0',
      fetchImpl: (async () => {
        limitedCalls++;
        return new Response(JSON.stringify({ code: 429, message: 'TPM limit exceeded' }), { status: 429 });
      }) as unknown as typeof fetch,
      now: () => FIXED_NOW,
    },
  });
  const limited = await callJson(limitedHandler, '/v1/repos/acme/rate-limit-readme/readme?lang=zh');
  assert.equal(limited.status, 200);
  assert.equal(limited.data.display.source, 'original_fallback');
  assert.ok(limited.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(limited.data.translation.status, 'failed');
  assert.equal(limited.data.translation.error_code, 'ai_rate_limit');
  assert.equal(limited.data.translation.retryable, true);
  assert.equal(limited.headers.get('cache-control'), 'private, no-store');
  assert.equal(limitedCalls, 1);

  const dbTimeout = await setupDb();
  const githubTimeout = new MockGitHub();
  await seedRepo(dbTimeout, githubTimeout, 'acme/timeout-readme', { id: 741 });
  let timeoutCalls = 0;
  const hangingFetch = ((_url: string | URL | Request, init?: RequestInit) => {
    timeoutCalls++;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
  }) as unknown as typeof fetch;
  const timeoutHandler = createApiHandler({
    db: dbTimeout,
    env: {
      APP_ENV: 'test',
      github: githubTimeout,
      SILICONFLOW_API_KEY: TEST_KEY,
      SILICONFLOW_TIMEOUT_MS: '50',
      SILICONFLOW_MAX_RETRIES: '2',
      fetchImpl: hangingFetch,
      now: () => FIXED_NOW,
    },
  });
  const timedOut = await callJson(timeoutHandler, '/v1/repos/acme/timeout-readme/readme?lang=zh');
  assert.equal(timedOut.data.display.source, 'original_fallback');
  assert.equal(timedOut.data.translation.status, 'failed');
  assert.equal(timedOut.data.translation.error_code, 'ai_timeout');
  assert.equal(timeoutCalls, 1);

  const dbLimit = await setupDb();
  const githubLimit = new MockGitHub();
  await seedRepo(dbLimit, githubLimit, 'acme/limit-one', { id: 742 });
  await seedRepo(dbLimit, githubLimit, 'acme/limit-two', { id: 743 });
  const limitFetch = makeTranslationFetch();
  const limitHandler = createApiHandler({
    db: dbLimit,
    env: {
      APP_ENV: 'test',
      github: githubLimit,
      SILICONFLOW_API_KEY: TEST_KEY,
      SILICONFLOW_MAX_RETRIES: '0',
      AI_README_TRANSLATE_DAILY_REQUESTS: '1',
      fetchImpl: limitFetch.fetchImpl,
      now: () => FIXED_NOW,
    },
  });
  const first = await callJson(limitHandler, '/v1/repos/acme/limit-one/readme?lang=zh');
  assert.equal(first.data.display.source, 'ai_translation');
  const second = await callJson(limitHandler, '/v1/repos/acme/limit-two/readme?lang=zh');
  assert.equal(second.data.display.source, 'original_fallback');
  assert.equal(second.data.translation.status, 'failed');
  assert.equal(second.data.translation.error_code, 'ai_quota');
  assert.equal(second.data.translation.retryable, false);
  assert.equal(limitFetch.calls.length, 1);
  const blocked = await dbLimit.prepare("SELECT error_code FROM ai_call_logs WHERE status = 'blocked'").all<{ error_code: string }>();
  assert.ok(blocked.results.some((row) => row.error_code === 'daily_request_limit'));
});

function makeGuardedProvider(
  db: Awaited<ReturnType<typeof setupDb>>,
  policyEnv: Record<string, string | number | boolean>,
  fetchImpl: typeof fetch,
  clock: () => number = () => FIXED_NOW,
) {
  const policy = resolveAiPolicy({ SILICONFLOW_MAX_RETRIES: '0', ...policyEnv });
  const guard = new AiGuard({ db, policy, now: clock });
  const provider = new SiliconFlowProvider({
    apiKey: TEST_KEY,
    modelId: SILICONFLOW_TRANSLATE_MODEL,
    fetchImpl,
    maxRetries: 0,
    timeoutMs: 500,
    now: clock,
    guard,
  });
  return { policy, guard, provider };
}

test('AI guard: enforces daily request/token limits, concurrency and circuit breaker; observability is complete', async () => {
  const translateInput = { chunk: 'Hello world', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' as const };

  const dbReq = await setupDb();
  const reqFetch = makeTranslationFetch();
  const reqSetup = makeGuardedProvider(dbReq, { AI_README_TRANSLATE_DAILY_REQUESTS: '1', AI_DAILY_MAX_REQUESTS: '5' }, reqFetch.fetchImpl);
  await reqSetup.provider.translate(translateInput);
  await assert.rejects(() => reqSetup.provider.translate(translateInput), (error: unknown) => error instanceof AiProviderError && error.code === 'quota');
  assert.equal(reqFetch.calls.length, 1);
  const reqObs = await getAiObservability(dbReq, dayKeyUtc(FIXED_NOW), reqSetup.policy, {}, FIXED_NOW);
  assert.equal(reqObs.totals.requests, 1);
  assert.equal(reqObs.totals.blocked, 1);
  assert.equal(reqObs.totals.tokens_in, 120);
  assert.equal(reqObs.totals.tokens_out, 90);
  assert.equal(reqObs.protection.free_only_default, true);
  assert.ok((reqObs.models as { model_id: string; pricing_status: string }[]).some((model) => model.model_id === SILICONFLOW_TRANSLATE_MODEL && model.pricing_status === 'free'));

  const dbTok = await setupDb();
  const tokFetch = makeTranslationFetch();
  const tokSetup = makeGuardedProvider(dbTok, { AI_README_TRANSLATE_DAILY_TOKENS: '150' }, tokFetch.fetchImpl);
  await tokSetup.provider.translate(translateInput);
  await assert.rejects(() => tokSetup.provider.translate(translateInput), (error: unknown) => error instanceof AiProviderError && error.code === 'quota');
  assert.equal(tokFetch.calls.length, 1);
  const tokBlocked = await dbTok.prepare("SELECT error_code FROM ai_call_logs WHERE status = 'blocked'").first<{ error_code: string }>();
  assert.equal(tokBlocked?.error_code, 'daily_token_limit');

  const dbCircuit = await setupDb();
  let clock = FIXED_NOW;
  let circuitFetchCalls = 0;
  let shouldFail = true;
  const circuitFetch = (async () => {
    circuitFetchCalls++;
    if (shouldFail) return new Response(JSON.stringify({ message: 'overloaded' }), { status: 503 });
    return chatResponse('你好世界');
  }) as unknown as typeof fetch;
  const circuitSetup = makeGuardedProvider(
    dbCircuit,
    { AI_CIRCUIT_FAILURE_THRESHOLD: '2', AI_CIRCUIT_COOLDOWN_SECONDS: '60' },
    circuitFetch,
    () => clock,
  );
  await assert.rejects(() => circuitSetup.provider.translate(translateInput), (error: unknown) => error instanceof AiProviderError && error.code === 'upstream');
  await assert.rejects(() => circuitSetup.provider.translate(translateInput), (error: unknown) => error instanceof AiProviderError && error.code === 'upstream');
  await assert.rejects(() => circuitSetup.provider.translate(translateInput), (error: unknown) => error instanceof AiProviderError && error.code === 'circuit_open');
  assert.equal(circuitFetchCalls, 2);
  shouldFail = false;
  clock += 61_000;
  const recovered = await circuitSetup.provider.translate(translateInput);
  assert.equal(recovered.text, '你好世界');
  assert.equal(circuitFetchCalls, 3);
  const circuitRow = await dbCircuit.prepare("SELECT consecutive_failures, open_until FROM ai_circuit_state WHERE provider = 'siliconflow'").first<{ consecutive_failures: number; open_until: number | null }>();
  assert.equal(Number(circuitRow?.consecutive_failures), 0);
  assert.equal(circuitRow?.open_until, null);

  const dbConc = await setupDb();
  let releaseFirst!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    releaseFirst = resolveGate;
  });
  let concFetchCalls = 0;
  const deferredFetch = (async () => {
    concFetchCalls++;
    await gate;
    return chatResponse('并发结果');
  }) as unknown as typeof fetch;
  const concSetup = makeGuardedProvider(dbConc, { AI_MAX_CONCURRENCY: '1' }, deferredFetch);
  const firstPromise = concSetup.provider.translate(translateInput);
  while (concFetchCalls < 1) await new Promise((resolveTick) => setTimeout(resolveTick, 1));
  await assert.rejects(() => concSetup.provider.translate(translateInput), (error: unknown) => error instanceof AiProviderError && error.code === 'quota');
  releaseFirst();
  const firstResult = await firstPromise;
  assert.equal(firstResult.text, '并发结果');
  const thirdResult = await concSetup.provider.translate(translateInput);
  assert.equal(thirdResult.text, '并发结果');
  assert.equal(concFetchCalls, 2);
  const concBlocked = await dbConc.prepare("SELECT error_code FROM ai_call_logs WHERE status = 'blocked'").first<{ error_code: string }>();
  assert.equal(concBlocked?.error_code, 'concurrency_limit');
});

test('Embedding and rerank providers: endpoint parameters, parsing, usage and capability isolation', async () => {
  const db = await setupDb();
  const captured: CapturedCall[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    captured.push({ url, method: init?.method ?? 'POST', authorization: new Headers(init?.headers).get('authorization') ?? '', body, rawBody: String(init?.body ?? '') });
    if (url.endsWith('/embeddings')) {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      const data = inputs.map((_text, index) => ({ object: 'embedding', index, embedding: [index + 1, 0, 0.5] })).reverse();
      return new Response(JSON.stringify({ object: 'list', model: body.model, data, usage: { prompt_tokens: 42, completion_tokens: 0, total_tokens: 42 } }), { status: 200 });
    }
    if (url.endsWith('/rerank')) {
      return new Response(
        JSON.stringify({
          id: 'rerank-test',
          results: [
            { index: 1, relevance_score: 0.91, document: { text: 'second doc' } },
            { index: 0, relevance_score: 0.12, document: { text: 'first doc' } },
          ],
          meta: { tokens: { input_tokens: 55, output_tokens: 0 } },
        }),
        { status: 200 },
      );
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
  const policy = resolveAiPolicy({ AI_EMBEDDING_ENABLED: '1', AI_RERANK_ENABLED: '1', AI_DAILY_MAX_REQUESTS: '10' });
  const guard = new AiGuard({ db, policy, now: () => FIXED_NOW });
  const embedder = new SiliconFlowProvider({ apiKey: TEST_KEY, modelId: SILICONFLOW_EMBED_MODEL, fetchImpl: fakeFetch, guard, maxRetries: 0, now: () => FIXED_NOW });
  const reranker = new SiliconFlowProvider({ apiKey: TEST_KEY, modelId: SILICONFLOW_RERANK_MODEL, fetchImpl: fakeFetch, guard, maxRetries: 0, now: () => FIXED_NOW });
  assert.deepEqual(embedder.capabilities, ['embedding']);
  assert.deepEqual(reranker.capabilities, ['rerank']);

  const embedded = await embedder.embed({ input: ['first', 'second'] });
  assert.deepEqual(embedded.embeddings, [
    [1, 0, 0.5],
    [2, 0, 0.5],
  ]);
  assert.equal(embedded.usage.provider, 'siliconflow');
  assert.equal(embedded.usage.tokens_in, 42);
  assert.equal(embedded.usage.cost_micros, 0);
  assert.equal(captured[0]!.url, 'https://api.siliconflow.cn/v1/embeddings');
  assert.equal(captured[0]!.body.model, SILICONFLOW_EMBED_MODEL);
  assert.equal('dimensions' in captured[0]!.body, false);

  const reranked = await reranker.rerank({ query: 'query', documents: ['first doc', 'second doc'], topN: 2 });
  assert.deepEqual(
    reranked.results.map((item) => ({ index: item.index, score: item.score, document: item.document })),
    [
      { index: 1, score: 0.91, document: 'second doc' },
      { index: 0, score: 0.12, document: 'first doc' },
    ],
  );
  assert.equal(reranked.usage.tokens_in, 55);
  assert.equal(reranked.usage.tokens_out, 0);
  assert.equal(captured[1]!.url, 'https://api.siliconflow.cn/v1/rerank');
  assert.equal(captured[1]!.body.model, SILICONFLOW_RERANK_MODEL);
  assert.equal(captured[1]!.body.top_n, 2);

  const before = captured.length;
  await assert.rejects(() => embedder.rerank({ query: 'q', documents: ['a'] }), (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported');
  await assert.rejects(() => reranker.embed({ input: 'q' }), (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported');
  await assert.rejects(() => embedder.translate({ chunk: 'Hello', chunkIndex: 0, chunkCount: 1, targetLanguage: 'zh' }), (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported');
  assert.equal(captured.length, before);

  assert.throws(
    () => new SiliconFlowProvider({ apiKey: TEST_KEY, modelId: 'Pro/BAAI/bge-reranker-v2-m3', fetchImpl: fakeFetch }),
    (error: unknown) => error instanceof AiProviderError && error.code === 'unsupported',
  );

  const disabledPolicy = resolveAiPolicy({});
  const disabledGuard = new AiGuard({ db, policy: disabledPolicy, now: () => FIXED_NOW });
  const disabledEmbedder = new SiliconFlowProvider({ apiKey: TEST_KEY, modelId: SILICONFLOW_EMBED_MODEL, fetchImpl: fakeFetch, guard: disabledGuard, maxRetries: 0 });
  await assert.rejects(() => disabledEmbedder.embed({ input: 'q' }), (error: unknown) => error instanceof AiProviderError && error.code === 'disabled');
  assert.equal(captured.length, before);
});

test('Internal AI admin routes: protected status, probe, embed, rerank and backfill without exposing keys', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/admin-ai', {
    id: 750,
    aiOverrides: {
      title_zh: 'admin 笔记工具',
      tagline_zh: '本地优先笔记',
      summary_zh: 'admin 笔记工具是一个面向本地知识管理场景的开源应用，支持 Markdown 编辑、离线笔记整理与标签管理，适合希望提升效率的用户快速上手使用，项目文档持续完善。',
    },
  });
  const embeddingCalls: CapturedCall[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'GET' && url.endsWith('/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: SILICONFLOW_TRANSLATE_MODEL }] }), { status: 200 });
    }
    if (url.endsWith('/embeddings')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      embeddingCalls.push({ url, method: 'POST', authorization: new Headers(init?.headers).get('authorization') ?? '', body, rawBody: String(init?.body ?? '') });
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return new Response(
        JSON.stringify({ object: 'list', data: inputs.map((_item, index) => ({ index, embedding: [1, 0, index] })), usage: { prompt_tokens: 11, completion_tokens: 0 } }),
        { status: 200 },
      );
    }
    if (url.endsWith('/rerank')) {
      return new Response(JSON.stringify({ results: [{ index: 1, relevance_score: 0.8 }, { index: 0, relevance_score: 0.2 }], meta: { tokens: { input_tokens: 8, output_tokens: 0 } } }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
  const handler = createApiHandler({
    db,
    env: {
      APP_ENV: 'test',
      github,
      ENGINE_SECRET,
      SILICONFLOW_API_KEY: TEST_KEY,
      SILICONFLOW_MAX_RETRIES: '0',
      AI_EMBEDDING_ENABLED: '1',
      AI_RERANK_ENABLED: '1',
      fetchImpl: fakeFetch,
      now: () => FIXED_NOW,
    },
  });
  const auth = { Authorization: `Bearer ${ENGINE_SECRET}` };

  const unauthorized = await callJson(handler, '/internal/ai/status');
  assert.equal(unauthorized.status, 403);

  const status = await callJson(handler, '/internal/ai/status', { headers: auth });
  assert.equal(status.status, 200, status.text);
  assert.equal(status.data.protection.free_only_default, true);
  assert.equal(status.data.protection.master_enabled, true);
  assert.equal(status.data.protection.pricing_check_mode, 'server_whitelist_manual_verified');
  assert.ok(status.data.models.some((model: { model_id: string; pricing_status: string }) => model.model_id === SILICONFLOW_TRANSLATE_MODEL && model.pricing_status === 'free'));
  assert.ok(status.data.models.some((model: { model_id: string; pricing_status: string }) => model.model_id === SILICONFLOW_EMBED_MODEL && model.pricing_status === 'free'));
  assert.ok(!status.text.includes(TEST_KEY));
  assert.ok(!status.text.includes('SILICONFLOW_API_KEY='));

  const probe = await callJson(handler, '/internal/ai/probe', jsonInit('POST', {}, auth));
  assert.equal(probe.status, 200, probe.text);
  assert.equal(probe.data.ok, true);
  assert.equal(probe.data.configured, true);
  assert.equal(probe.data.model_id, SILICONFLOW_TRANSLATE_MODEL);
  assert.ok(!probe.text.includes(TEST_KEY));

  const embed = await callJson(handler, '/internal/ai/embed', jsonInit('POST', { input: 'hello' }, auth));
  assert.equal(embed.status, 200, embed.text);
  assert.deepEqual(embed.data.embeddings, [[1, 0, 0]]);
  assert.equal(embed.data.dimensions, 3);
  assert.equal(embeddingCalls.length, 1);
  assert.equal(embeddingCalls[0]!.body.model, SILICONFLOW_EMBED_MODEL);

  const rerank = await callJson(handler, '/internal/ai/rerank', jsonInit('POST', { query: 'hello', documents: ['a', 'b'], top_n: 2 }, auth));
  assert.equal(rerank.status, 200, rerank.text);
  assert.equal(rerank.data.results[0].index, 1);
  assert.equal(rerank.data.results[0].score, 0.8);

  const backfill = await callJson(handler, '/internal/ai/embeddings/backfill', jsonInit('POST', { limit: 5 }, auth));
  assert.equal(backfill.status, 200, backfill.text);
  assert.equal(backfill.data.processed, 1);
  assert.equal(backfill.data.embedded, 1);
  assert.equal(backfill.data.cached, 0);
  assert.equal(embeddingCalls.length, 2);
  const backfillAgain = await callJson(handler, '/internal/ai/embeddings/backfill', jsonInit('POST', { limit: 5 }, auth));
  assert.equal(backfillAgain.data.cached, 1);
  assert.equal(backfillAgain.data.embedded, 0);
  assert.equal(embeddingCalls.length, 2);
  const stored = await db.prepare('SELECT COUNT(*) AS n FROM repo_embeddings').first<{ n: number }>();
  assert.equal(Number(stored?.n), 1);

  const after = await callJson(handler, '/internal/ai/status', { headers: auth });
  assert.equal(after.status, 200);
  assert.ok(after.data.totals.requests >= 3);
  assert.ok(after.data.recent_calls.length >= 3);
  assert.ok(!after.text.includes(TEST_KEY));
});

test('Similarity: cached embeddings rank candidates, update recomputes, rerank falls back and rules stay default', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  const notesOne = await seedRepo(db, github, 'acme/notes-one', {
    id: 760,
    description: '本地优先的笔记应用',
    aiOverrides: {
      title_zh: 'notes-one 本地笔记工具',
      tagline_zh: '本地优先的笔记与知识整理工具',
      summary_zh: '一个支持 Markdown、标签整理的本地笔记应用，适合个人知识管理，提供清晰简洁的界面、稳定的离线编辑能力与便捷的标签整理体验，帮助用户高效记录与长期归档。',
      category: '效率工具',
      topics: ['notes', 'markdown'],
    },
  });
  const notesTwo = await seedRepo(db, github, 'acme/notes-two', {
    id: 761,
    description: '支持离线编辑的笔记工具',
    aiOverrides: {
      title_zh: 'notes-two 离线笔记工具',
      tagline_zh: '离线笔记与 Markdown 导出',
      summary_zh: '轻量笔记工具，支持离线编辑、标签整理和 Markdown 导出，适合日常记录、阅读摘录与知识整理，界面清爽易用，并持续通过版本发布改进体验。',
      category: '效率工具',
      topics: ['notes', 'markdown'],
    },
  });
  const dbTool = await seedRepo(db, github, 'acme/db-tool', {
    id: 762,
    description: '数据库管理与 SQL 查询工具',
    aiOverrides: {
      title_zh: 'dbtool 数据库管理工具',
      tagline_zh: '数据库可视化与 SQL 查询',
      summary_zh: '面向开发者的数据库管理工具，提供 SQL 查询、表结构浏览与数据导入导出，支持多种常见数据库连接方式，帮助团队更高效地管理与维护数据。',
      category: '数据库',
      topics: ['database', 'sql'],
    },
  });

  let embedCalls = 0;
  const fakeVector = (text: string): number[] => {
    const notes = (text.match(/笔记/g) ?? []).length;
    const database = (text.match(/数据库/g) ?? []).length + (text.match(/SQL/gi) ?? []).length;
    return [notes + 0.01, database + 0.01, 1];
  };
  const fakeEmbedder: AiProvider = {
    id: 'siliconflow',
    modelId: SILICONFLOW_EMBED_MODEL,
    capabilities: ['embedding'],
    async generate() {
      throw new Error('not used');
    },
    async embed(input) {
      embedCalls++;
      const texts = Array.isArray(input.input) ? input.input : [input.input];
      return {
        embeddings: texts.map(fakeVector),
        modelId: SILICONFLOW_EMBED_MODEL,
        usage: { provider: 'siliconflow', model_id: SILICONFLOW_EMBED_MODEL, tokens_in: 12, tokens_out: 0, cost_micros: 0 },
      };
    },
  };

  const backfillResult = await backfillRepoEmbeddings(db, fakeEmbedder, { now: FIXED_NOW, limit: 10 });
  assert.equal(backfillResult.processed, 3);
  assert.equal(backfillResult.embedded, 3);
  assert.equal(backfillResult.cached, 0);
  assert.equal(embedCalls, 3);
  const embeddingRows = await db.prepare('SELECT COUNT(*) AS n FROM repo_embeddings').first<{ n: number }>();
  assert.equal(Number(embeddingRows?.n), 3);

  const sourceText = buildRepoEmbeddingSource({
    repo_id: notesOne.id,
    full_name: notesOne.full_name,
    title_zh: 'notes-one 本地笔记工具',
    tagline_zh: '本地优先的笔记与知识整理工具',
    summary_zh: '一个支持 Markdown、标签整理的本地笔记应用，适合个人知识管理，提供清晰简洁的界面、稳定的离线编辑能力与便捷的标签整理体验，帮助用户高效记录与长期归档。',
    category_slug: 'efficiency',
    topics: ['notes', 'markdown'],
    description: '本地优先的笔记应用',
    language: 'Kotlin',
    readme_sha256: notesOne.readme_sha256,
    readme_excerpt: notesOne.readme_excerpt,
  });
  assert.ok(sourceText.includes('README 摘要'));
  assert.ok(cosineSimilarity([1, 0, 0], [1, 0, 0]) > 0.99);
  assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), 0);

  const cachedTarget = await getOrCreateRepoEmbedding(db, notesOne.id, fakeEmbedder, { now: FIXED_NOW });
  assert.equal(cachedTarget.cached, true);
  assert.equal(embedCalls, 3);

  const ranked = await rankSimilarRepoIds(db, notesOne.id, {
    enabled: true,
    embedder: fakeEmbedder,
    allowPaidModels: false,
    now: FIXED_NOW,
    limit: 2,
  });
  assert.ok(ranked);
  assert.equal(ranked.mode, 'embedding');
  assert.equal(ranked.repo_ids[0], notesTwo.id);
  assert.ok(!ranked.repo_ids.includes(notesOne.id));
  assert.equal(embedCalls, 3);

  await db.prepare("UPDATE project_contents SET summary_zh = summary_zh || ' 新增协作笔记功能' WHERE repo_id = ?").bind(notesOne.id).run();
  const refreshed = await getOrCreateRepoEmbedding(db, notesOne.id, fakeEmbedder, { now: FIXED_NOW });
  assert.equal(refreshed.cached, false);
  assert.equal(embedCalls, 4);

  await db.prepare("UPDATE repositories SET readme_sha256 = 'readme-updated-sha', readme_excerpt = readme_excerpt || ' 更新说明' WHERE id = ?").bind(notesOne.id).run();
  const refreshedAfterReadme = await getOrCreateRepoEmbedding(db, notesOne.id, fakeEmbedder, { now: FIXED_NOW });
  assert.equal(refreshedAfterReadme.cached, false);
  assert.equal(embedCalls, 5);

  let rerankCalls = 0;
  const fakeReranker: AiProvider = {
    id: 'siliconflow',
    modelId: SILICONFLOW_RERANK_MODEL,
    capabilities: ['rerank'],
    async generate() {
      throw new Error('not used');
    },
    async rerank(input) {
      rerankCalls++;
      assert.equal(input.documents.length, 2);
      return {
        results: [
          { index: 1, score: 0.95 },
          { index: 0, score: 0.1 },
        ],
        modelId: SILICONFLOW_RERANK_MODEL,
        usage: { provider: 'siliconflow', model_id: SILICONFLOW_RERANK_MODEL, tokens_in: 20, tokens_out: 0, cost_micros: 0 },
      };
    },
  };
  const reranked = await rankSimilarRepoIds(db, notesOne.id, {
    enabled: true,
    embedder: fakeEmbedder,
    reranker: fakeReranker,
    rerankEnabled: true,
    allowPaidModels: false,
    now: FIXED_NOW,
    limit: 2,
  });
  assert.equal(reranked?.mode, 'embedding_rerank');
  assert.equal(reranked?.repo_ids[0], dbTool.id);
  assert.equal(rerankCalls, 1);

  const failingReranker: AiProvider = {
    ...fakeReranker,
    async rerank() {
      throw new Error('reranker unavailable');
    },
  };
  const fallbackRanked = await rankSimilarRepoIds(db, notesOne.id, {
    enabled: true,
    embedder: fakeEmbedder,
    reranker: failingReranker,
    rerankEnabled: true,
    allowPaidModels: false,
    now: FIXED_NOW,
    limit: 2,
  });
  assert.equal(fallbackRanked?.mode, 'embedding');
  assert.equal(fallbackRanked?.repo_ids[0], notesTwo.id);

  const fallbackHandler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, AI_SIMILARITY_ENABLED: '1', AI_EMBEDDING_ENABLED: '1', fetchImpl: makeTranslationFetch().fetchImpl, now: () => FIXED_NOW },
  });
  const similar = await callJson(fallbackHandler, '/v1/repos/acme/notes-one/similar');
  assert.equal(similar.status, 200, similar.text);
  assert.ok(similar.data.items.length >= 1);
  assert.ok(similar.data.items.every((item: { repo_id: string }) => item.repo_id !== notesOne.id));
});

test('Security: Android client and public API never receive SiliconFlow API keys', async () => {
  const androidRoot = resolve(import.meta.dirname, '../../android');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const info = statSync(full);
      if (info.isDirectory()) {
        if (['build', '.gradle', '.idea', 'node_modules'].includes(entry)) continue;
        walk(full);
      } else if (/\.(kt|java|xml|kts|properties|json|md)$/i.test(entry)) {
        files.push(full);
      }
    }
  };
  if (statSync(androidRoot).isDirectory()) {
    walk(androidRoot);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      assert.ok(!content.includes('SILICONFLOW'), `Android file must not reference SiliconFlow secrets: ${file}`);
      assert.ok(!content.includes('api.siliconflow.cn'), `Android file must not embed SiliconFlow endpoint/key config: ${file}`);
    }
  }
  const backendRoot = resolve(import.meta.dirname, '..');
  for (const configFile of ['apps/api-worker/wrangler.jsonc', 'apps/engine-worker/wrangler.jsonc']) {
    const content = readFileSync(join(backendRoot, configFile), 'utf8');
    assert.ok(!content.includes('SILICONFLOW_API_KEY'), `${configFile} must not contain API key`);
    assert.ok(!content.includes('sk-'), `${configFile} must not contain key values`);
  }
  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/security-readme', { id: 770 });
  const { fetchImpl } = makeTranslationFetch();
  const handler = createApiHandler({
    db,
    env: { APP_ENV: 'test', github, SILICONFLOW_API_KEY: TEST_KEY, fetchImpl, now: () => FIXED_NOW, SILICONFLOW_MAX_RETRIES: '0' },
  });
  const config = await callJson(handler, '/v1/config');
  assert.ok(!config.text.includes(TEST_KEY));
  const readme = await callJson(handler, '/v1/repos/acme/security-readme/readme?lang=zh');
  assert.ok(!readme.text.includes(TEST_KEY));
  const logs = await db.prepare('SELECT * FROM ai_call_logs').all<Record<string, unknown>>();
  const logsText = JSON.stringify(logs.results);
  assert.ok(!logsText.includes(TEST_KEY));
  assert.ok(!logsText.includes('Notely is a lightweight notes app'));
  const errorHandler = createApiHandler({
    db,
    env: {
      APP_ENV: 'test',
      github,
      SILICONFLOW_API_KEY: TEST_KEY,
      fetchImpl: (async () => new Response(JSON.stringify({ error: { message: 'bad' } }), { status: 401 })) as unknown as typeof fetch,
      now: () => FIXED_NOW,
      SILICONFLOW_MAX_RETRIES: '0',
    },
  });
  const failure = await callJson(errorHandler, '/v1/repos/acme/security-readme/readme?lang=original');
  assert.ok(!failure.text.includes(TEST_KEY));
});

async function anonymousToken(
  handler: (request: Request) => Promise<Response>,
  deviceId: string,
): Promise<string> {
  const response = await callJson(
    handler,
    '/v1/auth/anonymous',
    jsonInit('POST', { device_id: deviceId, app_version: '0.2.1', device_model: 'unit-test' }),
  );
  assert.equal(response.status, 200, response.text);
  return response.data.token as string;
}

function makeUserKeyFetch(): {
  fetchImpl: typeof fetch;
  state: { probeStatus: number; chatStatus: number; probeCalls: number; chatCalls: number; auth: string[] };
} {
  const state = { probeStatus: 200, chatStatus: 200, probeCalls: 0, chatCalls: 0, auth: [] as string[] };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    state.auth.push(auth);
    if (url.endsWith('/models')) {
      state.probeCalls++;
      if (state.probeStatus !== 200) {
        return new Response(JSON.stringify({ message: 'unauthorized' }), { status: state.probeStatus, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ data: [{ id: SILICONFLOW_TRANSLATE_MODEL }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    state.chatCalls++;
    if (state.chatStatus !== 200) {
      return new Response(JSON.stringify({ message: 'unauthorized' }), { status: state.chatStatus, headers: { 'content-type': 'application/json' } });
    }
    const rawBody = String(init?.body ?? '');
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    const messages = Array.isArray(body.messages) ? (body.messages as { role?: string; content?: string }[]) : [];
    const user = messages[1]?.content ?? '';
    const match = /<readme_chunk[^>]*>\n([\s\S]*)\n<\/readme_chunk>$/.exec(user);
    const chunk = match ? match[1]! : user;
    return chatResponse(translateChunk(chunk), 30, 25);
  }) as unknown as typeof fetch;
  return { fetchImpl, state };
}

test('User AI key: encrypted storage, real validation, masked status and per-user README translation', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/user-key-repo', { id: 780 });
  const { fetchImpl, state } = makeUserKeyFetch();
  const encryptionSecret = 'unit-test-user-key-encryption-secret-0123456789';
  const handler = createApiHandler({
    db,
    env: {
      APP_ENV: 'test',
      github,
      AI_KEY_ENCRYPTION_SECRET: encryptionSecret,
      fetchImpl,
      now: () => FIXED_NOW,
      SILICONFLOW_MAX_RETRIES: '0',
    },
  });
  const token = await anonymousToken(handler, 'device-user-key-1');
  const authHeaders = { Authorization: `Bearer ${token}` };

  const unauth = await callJson(handler, '/v1/me/ai-key');
  assert.equal(unauth.status, 401);
  const initial = await callJson(handler, '/v1/me/ai-key', { headers: authHeaders });
  assert.equal(initial.status, 200, initial.text);
  assert.equal(initial.data.configured, false);
  assert.equal(initial.data.encryption_ready, true);
  assert.equal(initial.data.free_only, true);
  assert.equal(initial.data.model_id, SILICONFLOW_TRANSLATE_MODEL);

  const tooShort = await callJson(handler, '/v1/me/ai-key', jsonInit('PUT', { api_key: 'short' }, authHeaders));
  assert.equal(tooShort.status, 400);
  assert.equal(state.probeCalls, 0);

  state.probeStatus = 401;
  const invalid = await callJson(handler, '/v1/me/ai-key', jsonInit('PUT', { api_key: TEST_KEY }, authHeaders));
  assert.equal(invalid.status, 400, invalid.text);
  assert.equal(invalid.data, null);
  assert.equal(state.probeCalls, 1);
  const afterInvalid = await db.prepare('SELECT * FROM user_ai_keys').all();
  assert.equal(afterInvalid.results.length, 0);

  state.probeStatus = 200;
  const saved = await callJson(handler, '/v1/me/ai-key', jsonInit('PUT', { api_key: TEST_KEY }, authHeaders));
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.data.configured, true);
  assert.equal(saved.data.status, 'active');
  assert.equal(saved.data.key_hint, `••••${TEST_KEY.slice(-4)}`);
  assert.ok(!saved.text.includes(TEST_KEY));

  const row = await db.prepare('SELECT encrypted_key, status FROM user_ai_keys').first<{ encrypted_key: string; status: string }>();
  assert.ok(row);
  assert.equal(row!.status, 'active');
  assert.ok(!row!.encrypted_key.includes(TEST_KEY));
  assert.equal(await decryptUserApiKey(encryptionSecret, row!.encrypted_key), TEST_KEY);

  const translated = await callJson(handler, '/v1/repos/acme/user-key-repo/readme?lang=zh', { headers: authHeaders });
  assert.equal(translated.status, 200, translated.text);
  assert.equal(translated.data.translation.status, 'ready');
  assert.equal(translated.data.display.source, 'ai_translation');
  assert.ok(translated.data.display.markdown.includes('轻量笔记应用'));
  assert.ok(!translated.text.includes(TEST_KEY));
  assert.equal(state.chatCalls, 1);
  assert.equal(state.auth.at(-1), `Bearer ${TEST_KEY}`);
  const logs = await db.prepare("SELECT user_id, provider, model_id, status FROM ai_call_logs WHERE user_id IS NOT NULL").all<Record<string, unknown>>();
  assert.ok(logs.results.length >= 1);
  assert.ok(logs.results.every((entry) => entry.provider === 'siliconflow' && entry.model_id === SILICONFLOW_TRANSLATE_MODEL));
  assert.ok(!JSON.stringify(logs.results).includes(TEST_KEY));

  const cached = await callJson(handler, '/v1/repos/acme/user-key-repo/readme?lang=zh', { headers: authHeaders });
  assert.equal(cached.data.translation.status, 'ready');
  assert.equal(state.chatCalls, 1);

  const deleted = await callJson(handler, '/v1/me/ai-key', { method: 'DELETE', headers: authHeaders });
  assert.equal(deleted.status, 200, deleted.text);
  assert.equal(deleted.data.configured, false);
  const remaining = await db.prepare('SELECT COUNT(*) AS n FROM user_ai_keys').first<{ n: number }>();
  assert.equal(Number(remaining?.n), 0);
});

test('User AI key: invalid runtime key is marked invalid and following requests stop calling upstream', async () => {
  const db = await setupDb();
  const github = new MockGitHub();
  await seedRepo(db, github, 'acme/user-key-fail-1', { id: 781 });
  await seedRepo(db, github, 'acme/user-key-fail-2', { id: 782 });
  await seedRepo(db, github, 'acme/user-key-fail-3', { id: 783 });
  const { fetchImpl, state } = makeUserKeyFetch();
  const handler = createApiHandler({
    db,
    env: {
      APP_ENV: 'test',
      github,
      AI_KEY_ENCRYPTION_SECRET: 'unit-test-user-key-encryption-secret-0123456789',
      fetchImpl,
      now: () => FIXED_NOW,
      SILICONFLOW_MAX_RETRIES: '0',
    },
  });
  const token = await anonymousToken(handler, 'device-user-key-2');
  const authHeaders = { Authorization: `Bearer ${token}` };
  const saved = await callJson(handler, '/v1/me/ai-key', jsonInit('PUT', { api_key: TEST_KEY }, authHeaders));
  assert.equal(saved.status, 200, saved.text);

  state.chatStatus = 401;
  const failed = await callJson(handler, '/v1/repos/acme/user-key-fail-1/readme?lang=zh', { headers: authHeaders });
  assert.equal(failed.status, 200, failed.text);
  assert.equal(failed.data.translation.status, 'failed');
  assert.equal(failed.data.display.source, 'original_fallback');
  assert.equal(state.chatCalls, 1);
  const row = await db.prepare('SELECT status, last_error_code FROM user_ai_keys').first<{ status: string; last_error_code: string | null }>();
  assert.equal(row?.status, 'invalid');
  assert.equal(row?.last_error_code, 'auth');
  const statusAfter = await callJson(handler, '/v1/me/ai-key', { headers: authHeaders });
  assert.equal(statusAfter.data.configured, true);
  assert.equal(statusAfter.data.status, 'invalid');

  state.chatStatus = 200;
  const skipped = await callJson(handler, '/v1/repos/acme/user-key-fail-2/readme?lang=zh', { headers: authHeaders });
  assert.equal(skipped.status, 200, skipped.text);
  assert.notEqual(skipped.data.translation.status, 'ready');
  assert.equal(state.chatCalls, 1);
});

test('User key guard: per-user daily request/token caps, whitelist and concurrency isolation', async () => {
  const db = await setupDb();
  const first = await anonymousAuth(db, { device_id: 'device-guard-1' }, FIXED_NOW);
  const second = await anonymousAuth(db, { device_id: 'device-guard-2' }, FIXED_NOW);
  const context = {
    provider: 'siliconflow',
    modelId: SILICONFLOW_TRANSLATE_MODEL,
    feature: 'readme_translate' as const,
    taskType: 'siliconflow_translate',
  };
  const requestPolicy = resolveAiPolicy({ AI_USER_DAILY_MAX_REQUESTS: '1', AI_USER_DAILY_MAX_TOKENS: '1000' });
  const guard = new UserKeyAiGuard({ db, userId: first.user_id, policy: requestPolicy, now: () => FIXED_NOW });
  const allowed = await guard.begin(context);
  assert.equal(allowed.allowed, true);
  if (allowed.allowed) {
    await allowed.finish({ status: 'success', httpStatus: 200, errorCode: null, retryable: false, durationMs: 12, tokensIn: 10, tokensOut: 15, costMicros: 0 });
  }
  const blocked = await guard.begin(context);
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) assert.equal(blocked.code, 'quota');
  const usage = await db
    .prepare('SELECT requests, tokens_in, tokens_out, blocked FROM user_ai_usage_daily WHERE user_id = ?')
    .bind(first.user_id)
    .first<{ requests: number; tokens_in: number; tokens_out: number; blocked: number }>();
  assert.equal(Number(usage?.requests), 1);
  assert.equal(Number(usage?.tokens_in) + Number(usage?.tokens_out), 25);
  assert.equal(Number(usage?.blocked), 1);

  const tokenPolicy = resolveAiPolicy({ AI_USER_DAILY_MAX_REQUESTS: '10', AI_USER_DAILY_MAX_TOKENS: '5' });
  const tokenGuard = new UserKeyAiGuard({ db, userId: second.user_id, policy: tokenPolicy, now: () => FIXED_NOW });
  const firstCall = await tokenGuard.begin(context);
  assert.equal(firstCall.allowed, true);
  if (firstCall.allowed) {
    await firstCall.finish({ status: 'success', httpStatus: 200, errorCode: null, retryable: false, durationMs: 10, tokensIn: 4, tokensOut: 4, costMicros: 0 });
  }
  const overTokens = await tokenGuard.begin(context);
  assert.equal(overTokens.allowed, false);
  if (!overTokens.allowed) assert.equal(overTokens.code, 'quota');

  const paidPolicy = resolveAiPolicy({});
  const paidGuard = new UserKeyAiGuard({ db, userId: second.user_id, policy: paidPolicy, now: () => FIXED_NOW });
  const paidBlocked = await paidGuard.begin({ ...context, modelId: 'Pro/BAAI/bge-m3' });
  assert.equal(paidBlocked.allowed, false);
  if (!paidBlocked.allowed) {
    assert.ok(paidBlocked.code === 'not_whitelisted' || paidBlocked.code === 'unsupported');
  }

  const concurrencyPolicy = resolveAiPolicy({ AI_USER_DAILY_MAX_REQUESTS: '10', AI_USER_DAILY_MAX_TOKENS: '10000', AI_USER_MAX_CONCURRENCY: '1' });
  const concurrencyGuard = new UserKeyAiGuard({ db, userId: first.user_id, policy: concurrencyPolicy, now: () => FIXED_NOW });
  const held = await concurrencyGuard.begin(context);
  assert.equal(held.allowed, true);
  const concurrent = await concurrencyGuard.begin(context);
  assert.equal(concurrent.allowed, false);
  if (!concurrent.allowed) assert.equal(concurrent.code, 'quota');
  if (held.allowed) {
    await held.finish({ status: 'success', httpStatus: 200, errorCode: null, retryable: false, durationMs: 10, tokensIn: 1, tokensOut: 1, costMicros: 0 });
  }
});

test('User AI key: deleting the anonymous account removes encrypted key and per-user usage', async () => {
  const db = await setupDb();
  const { fetchImpl } = makeUserKeyFetch();
  const handler = createApiHandler({
    db,
    env: { APP_ENV: 'test', AI_KEY_ENCRYPTION_SECRET: 'unit-test-user-key-encryption-secret-0123456789', fetchImpl, now: () => FIXED_NOW },
  });
  const token = await anonymousToken(handler, 'device-user-key-delete');
  const headers = { Authorization: `Bearer ${token}` };
  const saved = await callJson(handler, '/v1/me/ai-key', jsonInit('PUT', { api_key: TEST_KEY }, headers));
  assert.equal(saved.status, 200, saved.text);
  await db
    .prepare('INSERT INTO user_ai_usage_daily (user_id, day_key, requests, updated_at) VALUES (?, ?, 1, ?)')
    .bind(saved.data ? (await db.prepare('SELECT user_id FROM user_ai_keys').first<{ user_id: string }>())!.user_id : '', dayKeyUtc(FIXED_NOW), FIXED_NOW)
    .run();
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM user_ai_keys').first<{ n: number }>())?.n), 1);
  const deleted = await callJson(handler, '/v1/me', { method: 'DELETE', headers });
  assert.equal(deleted.status, 200, deleted.text);
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM user_ai_keys').first<{ n: number }>())?.n), 0);
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM user_ai_usage_daily').first<{ n: number }>())?.n), 0);
});
