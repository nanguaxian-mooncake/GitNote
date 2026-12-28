import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { applyMigrations } from '../packages/adapters/src/migrations.ts';
import type { MigrationFile } from '../packages/adapters/src/migrations.ts';
import { SiliconFlowProvider } from '../packages/adapters/src/siliconflow.ts';
import { AiGuard } from '../packages/adapters/src/ai-guard.ts';
import {
  SILICONFLOW_BASE_URL,
  SILICONFLOW_EMBED_MODEL,
  SILICONFLOW_RERANK_MODEL,
  SILICONFLOW_TRANSLATE_MODEL,
  resolveAiPolicy,
} from '../packages/adapters/src/ai-policy.ts';
import { README_DEFAULT_MAX_CHARS, README_DEFAULT_MAX_CHUNKS, getOrTranslateReadme } from '../packages/adapters/src/readme-service.ts';
import { cosineSimilarity } from '../packages/adapters/src/similarity-service.ts';
import { sha256Hex } from '../packages/domain/src/id.ts';

const BACKEND_ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_README_URL = 'https://raw.githubusercontent.com/microsoft/vscode/main/README.md';
const INVALID_KEY = 'sk-invalid-verification-key';

interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
}

function loadDevVars(): void {
  for (const rel of ['.dev.vars', '.env', 'apps/api-worker/.dev.vars']) {
    const filePath = join(BACKEND_ROOT, rel);
    if (!existsSync(filePath)) continue;
    for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  }
}

function loadMigrations(): MigrationFile[] {
  const dir = join(BACKEND_ROOT, 'migrations');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => ({ name: file, sql: readFileSync(join(dir, file), 'utf8') }));
}

function countMatches(text: string, regex: RegExp): number {
  return (text.match(regex) ?? []).length;
}

function headingLevels(markdown: string): number[] {
  return markdown
    .split('\n')
    .map((line) => /^(#{1,6}) /.exec(line)?.[1]?.length ?? 0)
    .filter((level) => level > 0);
}

function urlsIn(markdown: string): string[] {
  return [...new Set(markdown.match(/https?:\/\/[^\s<>)"']+/g) ?? [])];
}

function codeBlocksIn(markdown: string): string[] {
  return [...markdown.matchAll(/```[\s\S]*?```/g)].map((match) => match[0]);
}

function charBigrams(text: string): Set<string> {
  const cleaned = text.replace(/[\s\p{P}\p{S}]+/gu, '');
  const set = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) set.add(cleaned.slice(i, i + 2));
  return set;
}

function lexicalScore(query: string, document: string): number {
  const a = charBigrams(query);
  const b = charBigrams(document);
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const gram of a) if (b.has(gram)) overlap++;
  return overlap / (a.size + b.size - overlap);
}

async function main(): Promise<void> {
  loadDevVars();
  const apiKey = process.env.SILICONFLOW_API_KEY?.trim();
  if (!apiKey) {
    console.error(
      [
        '未配置 SILICONFLOW_API_KEY，无法运行真实接口验证。',
        '配置方式：',
        '  1. 打开 https://cloud.siliconflow.cn/account/ak 创建新版 API Key（旧版 Key 将于 2027-01-01 失效）；',
        '  2. 本地：在 backend/.dev.vars 写入 SILICONFLOW_API_KEY=你的Key（该文件已被 .gitignore 忽略）；',
        '  3. 生产：在 backend 目录执行 wrangler secret put SILICONFLOW_API_KEY -c apps/api-worker/wrangler.jsonc；',
        '  4. 不要把 Key 发给任何人、提交到 GitHub、写入 Android 或 wrangler.jsonc。',
        '配置完成后运行：cd backend && npm run verify:siliconflow',
      ].join('\n'),
    );
    process.exitCode = 2;
    return;
  }

  const results: CheckResult[] = [];
  const check = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try {
      const detail = await fn();
      results.push({ name, pass: true, detail });
    } catch (error) {
      results.push({ name, pass: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };

  const db = new NodeSqliteD1(':memory:');
  await applyMigrations(db, loadMigrations());
  const policy = resolveAiPolicy({
    AI_EMBEDDING_ENABLED: '1',
    AI_RERANK_ENABLED: '1',
    SILICONFLOW_TIMEOUT_MS: '60000',
    SILICONFLOW_MAX_RETRIES: '0',
    AI_DAILY_MAX_REQUESTS: '100',
    AI_DAILY_MAX_TOKENS: '200000',
    AI_README_TRANSLATE_DAILY_REQUESTS: '50',
    AI_EMBEDDING_DAILY_REQUESTS: '50',
    AI_RERANK_DAILY_REQUESTS: '50',
  });
  const guard = new AiGuard({ db, policy, now: () => Date.now() });
  const translateModel = process.env.SILICONFLOW_TRANSLATE_MODEL || SILICONFLOW_TRANSLATE_MODEL;
  const baseUrl = (process.env.SILICONFLOW_BASE_URL || SILICONFLOW_BASE_URL).replace(/\/+$/, '');
  const translator = new SiliconFlowProvider({
    apiKey,
    modelId: translateModel,
    baseUrl,
    timeoutMs: 60_000,
    maxRetries: 0,
    guard,
  });
  const embedder = new SiliconFlowProvider({ apiKey, modelId: SILICONFLOW_EMBED_MODEL, baseUrl, timeoutMs: 30_000, maxRetries: 0, guard });
  const reranker = new SiliconFlowProvider({ apiKey, modelId: SILICONFLOW_RERANK_MODEL, baseUrl, timeoutMs: 30_000, maxRetries: 0, guard });

  await check('Key 正确时可访问 SiliconFlow /v1/models', async () => {
    const probe = await translator.probe();
    if (!probe.ok) throw new Error(`probe failed: status=${probe.status} error=${probe.error_code ?? 'unknown'}`);
    return `status=${probe.status} latency_ms=${probe.latency_ms}`;
  });

  await check('Key 错误时返回鉴权失败而非伪装成功', async () => {
    const wrong = new SiliconFlowProvider({ apiKey: INVALID_KEY, modelId: translateModel, baseUrl, timeoutMs: 15_000, maxRetries: 0 });
    const probe = await wrong.probe();
    if (probe.ok) throw new Error('invalid key unexpectedly accepted');
    return `status=${probe.status} error=${probe.error_code ?? 'unknown'}`;
  });

  await check('收费/未知模型默认被阻止，未配置 Key 不会伪装成功', () => {
    let blocked = 0;
    for (const modelId of ['Pro/BAAI/bge-m3', 'Pro/BAAI/bge-reranker-v2-m3', 'unknown/model']) {
      try {
        new SiliconFlowProvider({ apiKey, modelId });
      } catch {
        blocked++;
      }
    }
    if (blocked !== 3) throw new Error(`expected 3 blocked models, got ${blocked}`);
    let missingKeyBlocked = false;
    try {
      new SiliconFlowProvider({ modelId: translateModel });
    } catch {
      missingKeyBlocked = true;
    }
    if (!missingKeyBlocked) throw new Error('missing key was not rejected');
    return 'paid/unknown/missing-key blocked locally without network calls';
  });

  const readmeUrl = process.env.VERIFY_README_URL || DEFAULT_README_URL;
  let sourceReadme = '';
  let translationReady = false;
  await check(`获取并翻译真实 README（${readmeUrl}）`, async () => {
    const response = await fetch(readmeUrl, { headers: { 'User-Agent': 'GitNote-SiliconFlow-Verify' } });
    if (!response.ok) throw new Error(`README fetch failed: ${response.status}`);
    sourceReadme = await response.text();
    if (sourceReadme.length < 300) throw new Error('README too short for meaningful verification');
    const sourceSha = await sha256Hex(sourceReadme);
    const outcome = await getOrTranslateReadme(
      db,
      { repoId: 'verify-repo', sourcePath: 'README.md', branch: 'main', sourceMarkdown: sourceReadme, sourceSha256: sourceSha, sourceLanguage: 'en' },
      { translator, cacheModelId: translator.modelId, dailyLimit: 20, maxChars: README_DEFAULT_MAX_CHARS, maxChunks: README_DEFAULT_MAX_CHUNKS, now: Date.now() },
    );
    if (outcome.status !== 'ready' || !outcome.markdown) {
      throw new Error(`translation not ready: status=${outcome.status} error=${outcome.error_code ?? 'none'}`);
    }
    const output = outcome.markdown;
    const cjk = countMatches(output, /[\u4e00-\u9fff]/g);
    if (cjk < 50) throw new Error(`translated CJK chars too few: ${cjk}`);
    if (output === sourceReadme) throw new Error('translation identical to source');
    const sourceHeadings = headingLevels(sourceReadme);
    const outputHeadings = headingLevels(output);
    if (JSON.stringify(sourceHeadings) !== JSON.stringify(outputHeadings)) throw new Error('heading levels changed');
    const sourceBlocks = codeBlocksIn(sourceReadme);
    for (const block of sourceBlocks) {
      if (block.length > 20 && !output.includes(block)) throw new Error(`code block changed or lost: ${block.slice(0, 40)}`);
    }
    const sourceUrls = urlsIn(sourceReadme);
    const outputUrls = new Set(urlsIn(output));
    const missingUrls = sourceUrls.filter((url) => !outputUrls.has(url));
    if (missingUrls.length > 0) throw new Error(`URLs lost: ${missingUrls.slice(0, 2).join(', ')}`);
    const sourceListCount = countMatches(sourceReadme, /^\s*(?:[-*+] |\d+\. )/gm);
    const outputListCount = countMatches(output, /^\s*(?:[-*+] |\d+\. )/gm);
    if (sourceListCount !== outputListCount) throw new Error(`list markers changed: ${sourceListCount} -> ${outputListCount}`);
    const sourceImages = countMatches(sourceReadme, /!\[|<img\b/gi);
    const outputImages = countMatches(output, /!\[|<img\b/gi);
    if (sourceImages !== outputImages) throw new Error(`image count changed: ${sourceImages} -> ${outputImages}`);
    const sourceTables = countMatches(sourceReadme, /^\s*\|/gm);
    const outputTables = countMatches(output, /^\s*\|/gm);
    if (sourceTables !== outputTables) throw new Error(`table rows changed: ${sourceTables} -> ${outputTables}`);
    if (/⟦[BILT]\d+⟧/.test(output)) throw new Error('placeholder tokens leaked into output');
    translationReady = true;
    return `chars=${sourceReadme.length} chunks=${outcome.chunks_translated}/${outcome.chunks_total} partial=${outcome.partial} cjk=${cjk} code_blocks=${sourceBlocks.length} urls=${sourceUrls.length} negotiated_zh=true`;
  });

  const successLogs = async (): Promise<number> =>
    Number(
      (await db
        .prepare("SELECT COUNT(*) AS n FROM ai_call_logs WHERE feature = 'readme_translate' AND status = 'success'")
        .first<{ n: number }>())?.n ?? 0,
    );
  const cacheHitLogs = async (): Promise<number> =>
    Number(
      (await db
        .prepare("SELECT COUNT(*) AS n FROM ai_call_logs WHERE feature = 'readme_translate' AND status = 'cache_hit'")
        .first<{ n: number }>())?.n ?? 0,
    );

  await check('重复打开 README 命中 D1 缓存，不重复调用 API', async () => {
    if (!translationReady) throw new Error('prerequisite translation failed');
    const beforeSuccess = await successLogs();
    const beforeCache = await cacheHitLogs();
    const sourceSha = await sha256Hex(sourceReadme);
    const outcome = await getOrTranslateReadme(
      db,
      { repoId: 'verify-repo', sourcePath: 'README.md', branch: 'main', sourceMarkdown: sourceReadme, sourceSha256: sourceSha, sourceLanguage: 'en' },
      { translator, cacheModelId: translator.modelId, dailyLimit: 20, maxChars: README_DEFAULT_MAX_CHARS, maxChunks: README_DEFAULT_MAX_CHUNKS, now: Date.now() },
    );
    if (outcome.status !== 'ready') throw new Error(`cache lookup failed: ${outcome.status}`);
    if ((await successLogs()) !== beforeSuccess) throw new Error('API called again on cached README');
    if ((await cacheHitLogs()) <= beforeCache) throw new Error('cache hit was not recorded');
    return `success_calls=${beforeSuccess} cache_hits=${await cacheHitLogs()}`;
  });

  const updatedSource = `${sourceReadme}\n\n## Verification update\n\nThis section is appended only to verify cache invalidation after a documentation update.\n`;
  await check('README 更新后生成新缓存并重新翻译', async () => {
    if (!translationReady) throw new Error('prerequisite translation failed');
    const beforeSuccess = await successLogs();
    const newSha = await sha256Hex(updatedSource);
    const outcome = await getOrTranslateReadme(
      db,
      { repoId: 'verify-repo', sourcePath: 'README.md', branch: 'main', sourceMarkdown: updatedSource, sourceSha256: newSha, sourceLanguage: 'en' },
      { translator, cacheModelId: translator.modelId, dailyLimit: 20, maxChars: README_DEFAULT_MAX_CHARS, maxChunks: README_DEFAULT_MAX_CHUNKS, now: Date.now() },
    );
    if (outcome.status !== 'ready') throw new Error(`updated translation failed: ${outcome.status} ${outcome.error_code ?? ''}`);
    const newCalls = (await successLogs()) - beforeSuccess;
    if (newCalls < 1) throw new Error('updated README did not trigger a new translation job');
    if (outcome.chunks_translated !== newCalls) throw new Error(`unexpected translation call count: calls=${newCalls} chunks=${outcome.chunks_translated}`);
    return `new_cache_key=${outcome.cache_key.slice(0, 12)}… success_calls=+${newCalls}`;
  });

  await check('达到每日翻译次数限制后停止新请求并降级', async () => {
    if (!translationReady) throw new Error('prerequisite translation failed');
    const beforeSuccess = await successLogs();
    const extraSource = '# Extra\n\nThis is another README used only to verify the daily translation cap.\n';
    const outcome = await getOrTranslateReadme(
      db,
      { repoId: 'verify-limit', sourcePath: 'README.md', branch: 'main', sourceMarkdown: extraSource, sourceSha256: await sha256Hex(extraSource), sourceLanguage: 'en' },
      { translator, cacheModelId: translator.modelId, dailyLimit: 1, maxChars: 1800, maxChunks: 8, now: Date.now() },
    );
    if (outcome.status !== 'limited') throw new Error(`expected limited, got ${outcome.status}`);
    if ((await successLogs()) !== beforeSuccess) throw new Error('API called after daily limit');
    return 'status=limited calls_unchanged=true';
  });

  await check('AI 功能关闭后不产生新调用（已有缓存仍可读）', async () => {
    if (!translationReady) throw new Error('prerequisite translation failed');
    const beforeSuccess = await successLogs();
    const sourceSha = await sha256Hex(sourceReadme);
    const cached = await getOrTranslateReadme(
      db,
      { repoId: 'verify-repo', sourcePath: 'README.md', branch: 'main', sourceMarkdown: sourceReadme, sourceSha256: sourceSha, sourceLanguage: 'en' },
      { translator, cacheModelId: translator.modelId, disabled: true, dailyLimit: 20, now: Date.now() },
    );
    if (cached.status !== 'ready') throw new Error(`cached translation unavailable when disabled: ${cached.status}`);
    const fresh = await getOrTranslateReadme(
      db,
      { repoId: 'verify-disabled', sourcePath: 'README.md', branch: 'main', sourceMarkdown: 'Fresh document that must not be translated when AI is disabled.', sourceSha256: await sha256Hex('fresh-disabled'), sourceLanguage: 'en' },
      { translator, cacheModelId: translator.modelId, disabled: true, dailyLimit: 20, now: Date.now() },
    );
    if (fresh.status !== 'disabled') throw new Error(`expected disabled, got ${fresh.status}`);
    if ((await successLogs()) !== beforeSuccess) throw new Error('API called while disabled');
    return 'cached_status=ready fresh_status=disabled calls_unchanged=true';
  });

  await check('免费 embedding 模型 BGE-M3 真实调用与语义相似度', async () => {
    const result = await embedder.embed({
      input: [
        'A lightweight local-first Markdown note taking app for personal knowledge management',
        'Open source note application with offline editing and Markdown export',
        'PostgreSQL database query planner and index performance tuning guide',
      ],
    });
    if (result.embeddings.length !== 3) throw new Error(`expected 3 vectors, got ${result.embeddings.length}`);
    const dims = result.embeddings[0]!.length;
    if (dims < 128 || result.embeddings.some((vector) => vector.length !== dims)) throw new Error(`invalid dimensions: ${dims}`);
    const near = cosineSimilarity(result.embeddings[0]!, result.embeddings[1]!);
    const far = cosineSimilarity(result.embeddings[0]!, result.embeddings[2]!);
    if (!(near > far)) throw new Error(`semantic ordering failed: note-note=${near.toFixed(3)} note-db=${far.toFixed(3)}`);
    return `dimensions=${dims} cosine_note_like=${near.toFixed(3)} cosine_unrelated=${far.toFixed(3)} tokens_in=${result.usage.tokens_in}`;
  });

  await check('免费 rerank 模型 bge-reranker-v2-m3 真实调用', async () => {
    const result = await reranker.rerank({
      query: '本地优先的 Markdown 笔记应用，支持离线编辑和标签整理',
      documents: ['数据库性能监控平台，提供慢查询诊断和 SQL 执行计划分析。', '开源本地笔记应用，支持 Markdown 编辑、离线存储、标签整理和全文搜索。'],
      topN: 2,
    });
    if (result.results.length === 0) throw new Error('empty rerank results');
    if (result.results[0]!.index !== 1) throw new Error(`unexpected top document index=${result.results[0]!.index}`);
    return `top_index=${result.results[0]!.index} score=${result.results[0]!.score.toFixed(4)} tokens_in=${result.usage.tokens_in}`;
  });

  const qualityReport: Record<string, unknown> = {};
  await check('相似度/重排序质量测试集评估（真实模型）', async () => {
    const fixturePath = join(BACKEND_ROOT, 'tests', 'fixtures', 'similarity-quality-cases.json');
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
      projects: { id: string; category: string; text: string }[];
      queries: { id: string; target: string; expected: string[]; unrelated: string[] }[];
      rerank_cases: { id: string; query: string; documents: { id: string; text: string }[]; expected_first: string }[];
    };
    const allDocs = [
      ...fixture.projects.map((project) => ({ id: project.id, text: `分类：${project.category}\n${project.text}` })),
      ...fixture.rerank_cases.flatMap((caseItem) => caseItem.documents.map((doc) => ({ id: `${caseItem.id}:${doc.id}`, text: doc.text }))),
    ];
    const embedded = await embedder.embed({ input: allDocs.map((doc) => doc.text) });
    const vectors = new Map(allDocs.map((doc, index) => [doc.id, embedded.embeddings[index]!]));
    const projectById = new Map(fixture.projects.map((project) => [project.id, project]));

    let embeddingTop1 = 0;
    let embeddingTop3 = 0;
    let baselineTop1 = 0;
    let baselineTop3 = 0;
    for (const query of fixture.queries) {
      const target = projectById.get(query.target)!;
      const targetVector = vectors.get(query.target)!;
      const ranking = fixture.projects
        .filter((project) => project.id !== query.target)
        .map((project) => ({ id: project.id, score: cosineSimilarity(targetVector, vectors.get(project.id)!) }))
        .sort((a, b) => b.score - a.score);
      if (query.expected.includes(ranking[0]!.id)) embeddingTop1++;
      if (ranking.slice(0, 3).some((item) => query.expected.includes(item.id))) embeddingTop3++;
      const baselineRanking = fixture.projects
        .filter((project) => project.id !== query.target)
        .map((project) => ({ id: project.id, score: lexicalScore(target.text, project.text) }))
        .sort((a, b) => b.score - a.score);
      if (query.expected.includes(baselineRanking[0]!.id)) baselineTop1++;
      if (baselineRanking.slice(0, 3).some((item) => query.expected.includes(item.id))) baselineTop3++;
    }

    let rerankPreTop1 = 0;
    let rerankPostTop1 = 0;
    for (const caseItem of fixture.rerank_cases) {
      const queryVector = await embedder.embed({ input: caseItem.query });
      const preRanking = caseItem.documents
        .map((doc, index) => ({
          id: doc.id,
          index,
          score: cosineSimilarity(queryVector.embeddings[0]!, vectors.get(`${caseItem.id}:${doc.id}`)!),
        }))
        .sort((a, b) => b.score - a.score);
      if (preRanking[0]!.id === caseItem.expected_first) rerankPreTop1++;
      const reranked = await reranker.rerank({
        query: caseItem.query,
        documents: caseItem.documents.map((doc) => doc.text),
        topN: caseItem.documents.length,
      });
      const postFirst = caseItem.documents[reranked.results[0]!.index]!.id;
      if (postFirst === caseItem.expected_first) rerankPostTop1++;
    }

    const totalQueries = fixture.queries.length;
    const totalRerank = fixture.rerank_cases.length;
    const embeddingAccuracy = embeddingTop1 / totalQueries;
    const embeddingHit3 = embeddingTop3 / totalQueries;
    const baselineAccuracy = baselineTop1 / totalQueries;
    const rerankAccuracy = rerankPostTop1 / totalRerank;
    const rerankPreAccuracy = rerankPreTop1 / totalRerank;
    const recommendation = {
      enable_embedding_similarity: embeddingAccuracy >= baselineAccuracy && embeddingHit3 >= 2 / 3,
      enable_rerank: rerankAccuracy > rerankPreAccuracy && rerankAccuracy >= 2 / 3,
      note: 'Gate flags only; server env remains disabled by default until reviewed.',
    };
    Object.assign(qualityReport, {
      embedding: {
        queries: totalQueries,
        top1_accuracy: Number(embeddingAccuracy.toFixed(3)),
        hit_at_3: Number(embeddingHit3.toFixed(3)),
        baseline_lexical_top1: Number(baselineAccuracy.toFixed(3)),
        baseline_lexical_hit_at_3: Number((baselineTop3 / totalQueries).toFixed(3)),
      },
      rerank: {
        cases: totalRerank,
        pre_rerank_top1: Number(rerankPreAccuracy.toFixed(3)),
        post_rerank_top1: Number(rerankAccuracy.toFixed(3)),
      },
      recommendation,
    });
    return JSON.stringify(qualityReport);
  });

  const report = {
    provider: 'siliconflow',
    base_url: baseUrl,
    models: {
      translate: translateModel,
      embedding: SILICONFLOW_EMBED_MODEL,
      rerank: SILICONFLOW_RERANK_MODEL,
    },
    pricing_note: 'Official pricing checked 2026-12-28: non-Pro Hunyuan-MT-7B / bge-m3 / bge-reranker-v2-m3 marked free. Re-check before trusting for production.',
    passed: results.filter((item) => item.pass).length,
    failed: results.filter((item) => !item.pass).length,
    results,
    quality: qualityReport,
  };
  console.log(JSON.stringify(report, null, 2));
  db.close();
  if (report.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
