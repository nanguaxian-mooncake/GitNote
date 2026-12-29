import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { AiProviderError } from '../packages/adapters/src/ai.ts';
import type { AiProvider, AiTranslateInput, AiTranslateResult } from '../packages/adapters/src/ai.ts';
import { enqueueManualRepo, getRepositoryByFullName } from '../packages/adapters/src/storage.ts';
import { processTasks } from '../packages/adapters/src/pipeline.ts';
import { detectReadmeLanguage, pickNativeChineseReadmePath } from '../packages/engine-core/src/readme.ts';
import { protectMarkdown, restoreMarkdown, translateMarkdownChunks } from '../packages/engine-core/src/readme-translate.ts';
import { sha256Hex } from '../packages/domain/src/id.ts';
import { FIXED_NOW, MockGitHub, makeDeps, makeMockAi, makeRepo, setupDb } from './helpers.ts';

const ENGLISH_README = `# Notely

Notely is a lightweight notes app built for people who love Markdown and local-first storage.
It keeps every note on your device, supports offline editing, and exports clean Markdown files.
The project ships with a focused interface, keyboard shortcuts, and a plugin system for power users.
Contributors are welcome to open issues, suggest features, and submit pull requests for review.

## Installation

\`\`\`bash
npm install notely
\`\`\`

## Usage

Open the application, create a note, and start writing in Markdown.

See [documentation](https://example.com/docs) and ![screenshot](docs/screen.png).

- Fast local search
- Tag based organization
- Export to Markdown
`;

const CHINESE_NATIVE_README = `# Notely 中文说明

Notely 是一款面向 Markdown 爱好者的本地优先笔记应用，所有笔记都保存在设备本地，支持离线编辑与 Markdown 导出。
应用界面简洁，提供快捷操作与插件扩展能力，适合日常记录、知识整理与长期资料归档使用。
欢迎提交问题与改进建议，项目维护者会定期查看并回复。

## 安装

\`\`\`bash
npm install notely
\`\`\`

## 使用

打开应用后新建笔记即可使用 Markdown 编写内容。
`;

interface TranslatorHarness {
  provider: AiProvider;
  calls: () => number;
  inputs: () => AiTranslateInput[];
}

function makeTranslator(transform?: (chunk: string) => string, failure?: AiProviderError): TranslatorHarness {
  let callCount = 0;
  const inputs: AiTranslateInput[] = [];
  const provider: AiProvider = {
    id: 'test-translator',
    modelId: 'test-translate-v1',
    async generate() {
      throw new Error('generate should not be called by README translation');
    },
    async translate(input: AiTranslateInput): Promise<AiTranslateResult> {
      callCount++;
      inputs.push(input);
      if (failure) throw failure;
      const text = transform ? transform(input.chunk) : `中文译文：${input.chunk}`;
      return { text, usage: { provider: 'test-translator', model_id: 'test-translate-v1', tokens_in: 100, tokens_out: 100, cost_micros: 0 } };
    },
  };
  return { provider, calls: () => callCount, inputs: () => inputs };
}

async function seedRepo(
  fullName: string,
  options: { readme?: string; readmePath?: string; files?: Record<string, string>; id?: number } = {},
): Promise<{ db: Awaited<ReturnType<typeof setupDb>>; github: MockGitHub; repoId: string }> {
  const db = await setupDb();
  const github = new MockGitHub();
  const [owner, name] = fullName.split('/') as [string, string];
  github.addFixture({
    repo: makeRepo({ id: options.id ?? 501, full_name: fullName, name, owner: { login: owner, avatar_url: 'https://avatars.githubusercontent.com/u/1' }, html_url: `https://github.com/${fullName}` }),
    readme: options.readme ?? ENGLISH_README,
    readmePath: options.readmePath,
    files: options.files,
    ogImage: null,
  });
  const deps = makeDeps(github, [makeMockAi()]);
  await enqueueManualRepo(db, fullName, 10, FIXED_NOW);
  for (let i = 0; i < 6; i++) {
    const processed = await processTasks(db, deps, { limit: 10 });
    if (processed.processed === 0) break;
  }
  const repo = (await getRepositoryByFullName(db, fullName))!;
  return { db, github, repoId: repo.id };
}

async function call(handler: (request: Request) => Promise<Response>, path: string): Promise<{ status: number; headers: Headers; data: any; text: string }> {
  const response = await handler(new Request(`https://api.gitnote.test${path}`));
  const text = await response.text();
  let data: any = null;
  try {
    data = (JSON.parse(text) as { data?: unknown }).data;
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, data, text };
}

test('README: detects language and native Chinese README files', async () => {
  assert.equal(detectReadmeLanguage(ENGLISH_README).language, 'en');
  assert.equal(detectReadmeLanguage(CHINESE_NATIVE_README).language, 'zh');
  assert.equal(pickNativeChineseReadmePath(['README.md', 'docs/zh.md', 'README.zh-CN.md']), 'README.zh-CN.md');
  assert.equal(pickNativeChineseReadmePath(['README.md', 'README_EN.md']), null);

  const { db, github, repoId } = await seedRepo('acme/notely', { files: { 'README.zh-CN.md': CHINESE_NATIVE_README } });
  const repo = (await getRepositoryByFullName(db, 'acme/notely'))!;
  assert.ok(repo.readme_markdown?.includes('Notely is a lightweight notes app'));
  assert.equal(repo.readme_language, 'en');
  assert.equal(repo.readme_native_zh_path, 'README.zh-CN.md');
  assert.ok(repo.readme_native_zh_markdown?.includes('本地优先笔记应用'));

  const translator = makeTranslator();
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, translator: translator.provider, now: () => FIXED_NOW } });

  const zh = await call(handler, '/v1/repos/acme/notely/readme?lang=zh');
  assert.equal(zh.status, 200, zh.text);
  assert.equal(zh.data.repo_id, repoId);
  assert.equal(zh.data.source_language, 'en');
  assert.equal(zh.data.display.source, 'native_zh');
  assert.equal(zh.data.display.language, 'zh');
  assert.ok(zh.data.display.markdown.includes('本地优先笔记应用'));
  assert.equal(zh.data.translation.status, 'not_needed');
  assert.equal(zh.data.native_chinese.path, 'README.zh-CN.md');
  assert.ok(zh.data.languages.some((item: { code: string; source: string }) => item.code === 'zh' && item.source === 'native_zh'));
  assert.equal(zh.data.html_allowed, false);
  assert.equal(translator.calls(), 0);

  const auto = await call(handler, '/v1/repos/acme/notely/readme?lang=auto');
  assert.equal(auto.status, 200, auto.text);
  assert.equal(auto.data.display.source, 'native_zh');
  assert.equal(auto.data.display.language, 'zh');
  assert.ok(auto.data.display.markdown.includes('本地优先笔记应用'));
  assert.equal(auto.data.translation.status, 'not_needed');
  assert.equal(translator.calls(), 0);

  const original = await call(handler, '/v1/repos/acme/notely/readme?lang=original');
  assert.equal(original.data.display.source, 'original');
  assert.ok(original.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(original.data.source_language, 'en');

  const legacy = await call(handler, '/v1/repos/acme/notely/readme');
  assert.equal(legacy.data.translation.status, 'not_requested');
  assert.ok(legacy.data.excerpt.includes('Notely'));
  assert.ok(legacy.data.markdown.includes('## Installation'));
});

test('README: auto language falls back to default README without triggering translation', async () => {
  const { db, github } = await seedRepo('acme/notely');
  const translator = makeTranslator();
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, translator: translator.provider, now: () => FIXED_NOW } });
  const auto = await call(handler, '/v1/repos/acme/notely/readme?lang=auto');
  assert.equal(auto.status, 200, auto.text);
  assert.equal(auto.data.display.source, 'original');
  assert.ok(auto.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(auto.data.translation.status, 'not_requested');
  assert.equal(translator.calls(), 0);
  assert.ok(auto.data.languages.some((item: { code: string; source: string }) => item.code === 'zh' && item.source === 'ai_translation'));
  assert.ok(auto.data.languages.some((item: { code: string; source: string }) => item.code === 'original' && item.source === 'original'));
});

test('README: real translation path preserves code, links, images and caches result', async () => {
  const { db, github } = await seedRepo('acme/notely');
  const translator = makeTranslator((chunk) =>
    chunk.replace(
      'Notely is a lightweight notes app built for people who love Markdown and local-first storage.',
      'Notely 是一款为热爱 Markdown 与本地优先存储的用户打造的轻量笔记应用。',
    ),
  );
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, translator: translator.provider, now: () => FIXED_NOW } });

  const first = await call(handler, '/v1/repos/acme/notely/readme?lang=zh');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.data.display.source, 'ai_translation');
  assert.equal(first.data.display.language, 'zh');
  assert.equal(first.data.display.partial, false);
  assert.equal(first.data.display.provider, 'test-translator');
  assert.equal(first.data.display.model_id, 'test-translate-v1');
  assert.equal(first.data.translation.status, 'ready');
  assert.equal(first.data.translation.strategy_version, 'readme-zh-v1');
  assert.ok(first.data.display.markdown.includes('Notely 是一款为热爱 Markdown'));
  assert.ok(first.data.display.markdown.includes('```bash\nnpm install notely\n```'));
  assert.ok(first.data.display.markdown.includes('[documentation](https://example.com/docs)'));
  assert.ok(first.data.display.markdown.includes('![screenshot](docs/screen.png)'));
  assert.ok(first.data.display.markdown.includes('## Installation'));
  assert.equal(translator.calls(), 1);

  const second = await call(handler, '/v1/repos/acme/notely/readme?lang=zh');
  assert.equal(second.data.display.source, 'ai_translation');
  assert.equal(translator.calls(), 1);
  const row = await db.prepare('SELECT status, source_sha256, target_language FROM readme_translations WHERE repo_id = ?').bind(first.data.repo_id).first<{ status: string; source_sha256: string; target_language: string }>();
  assert.equal(row?.status, 'ready');
  assert.equal(row?.target_language, 'zh');

  const original = await call(handler, '/v1/repos/acme/notely/readme?lang=original');
  assert.equal(original.data.display.source, 'original');
  assert.ok(original.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(translator.calls(), 1);
});

test('README: source content hash change invalidates cached translation', async () => {
  const { db, github, repoId } = await seedRepo('acme/changing-readme', { id: 520 });
  const translator = makeTranslator((chunk) => `中文译文：${chunk}`);
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, translator: translator.provider, now: () => FIXED_NOW } });

  const first = await call(handler, '/v1/repos/acme/changing-readme/readme?lang=zh');
  assert.equal(first.data.display.source, 'ai_translation');
  assert.equal(translator.calls(), 1);
  const firstKey = first.data.translation.cache_key as string;
  assert.ok(firstKey);

  const updatedReadme = '# Notely v2\n\nNow supports collaborative notes and a refreshed editor.\n';
  const updatedSha = await sha256Hex(updatedReadme);
  await db
    .prepare("UPDATE repositories SET readme_markdown = ?, readme_sha256 = ? WHERE id = ?")
    .bind(updatedReadme, updatedSha, repoId)
    .run();

  const updated = await call(handler, '/v1/repos/acme/changing-readme/readme?lang=zh');
  assert.equal(updated.data.display.source, 'ai_translation');
  assert.notEqual(updated.data.translation.cache_key, firstKey);
  assert.ok(updated.data.display.markdown.includes('中文译文：# Notely v2'));
  assert.ok(!updated.data.display.markdown.includes('local-first storage'));
  assert.equal(translator.calls(), 2);

  const cached = await call(handler, '/v1/repos/acme/changing-readme/readme?lang=zh');
  assert.equal(cached.data.translation.cache_key, updated.data.translation.cache_key);
  assert.equal(translator.calls(), 2);
  const rows = await db.prepare('SELECT cache_key FROM readme_translations WHERE repo_id = ?').bind(repoId).all<{ cache_key: string }>();
  assert.equal(rows.results.length, 2);
  assert.ok(rows.results.some((row) => row.cache_key === firstKey));
  assert.ok(rows.results.some((row) => row.cache_key === updated.data.translation.cache_key));
});

test('README: translation failure degrades to original with retry and cooldown', async () => {
  const { db, github } = await seedRepo('acme/failing-readme');
  const translator = makeTranslator(undefined, new AiProviderError('rate_limit', '限流', { status: 429, retryable: true }));
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, translator: translator.provider, now: () => FIXED_NOW } });

  const first = await call(handler, '/v1/repos/acme/failing-readme/readme?lang=zh');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.data.display.source, 'original_fallback');
  assert.ok(first.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(first.data.translation.status, 'failed');
  assert.equal(first.data.translation.error_code, 'ai_rate_limit');
  assert.equal(first.data.translation.retryable, true);
  assert.equal(first.data.retryable, true);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.equal(translator.calls(), 1);

  const cooledDown = await call(handler, '/v1/repos/acme/failing-readme/readme?lang=zh');
  assert.equal(cooledDown.data.translation.status, 'failed');
  assert.equal(translator.calls(), 1);

  const retried = await call(handler, '/v1/repos/acme/failing-readme/readme?lang=zh&retry=1');
  assert.equal(retried.data.translation.status, 'failed');
  assert.equal(translator.calls(), 2);
});

test('README: provider daily free allocation is reported as non-retryable AI quota', async () => {
  const { db, github } = await seedRepo('acme/quota-readme', { id: 550 });
  const translator = makeTranslator(undefined, new AiProviderError('upstream', 'Workers AI binding 翻译失败: 4006: you have used up your daily free allocation of 10,000 neurons', { status: 500, retryable: true }));
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, translator: translator.provider, now: () => FIXED_NOW } });
  const first = await call(handler, '/v1/repos/acme/quota-readme/readme?lang=zh');
  assert.equal(first.data.display.source, 'original_fallback');
  assert.equal(first.data.translation.status, 'failed');
  assert.equal(first.data.translation.error_code, 'ai_quota');
  assert.equal(first.data.translation.retryable, false);
  const cached = await call(handler, '/v1/repos/acme/quota-readme/readme?lang=zh');
  assert.equal(cached.data.translation.error_code, 'ai_quota');
  assert.equal(cached.data.translation.retryable, false);
  assert.equal(translator.calls(), 1);
});

test('README: daily translation limit is enforced and lazy hydration fetches raw Markdown', async () => {
  const first = await seedRepo('acme/first-readme', { id: 601 });
  const translator = makeTranslator();
  const limitedHandler = createApiHandler({ db: first.db, env: { APP_ENV: 'test', github: first.github, translator: translator.provider, dailyLimit: 1, now: () => FIXED_NOW } });
  const ok = await call(limitedHandler, '/v1/repos/acme/first-readme/readme?lang=zh');
  assert.equal(ok.data.translation.status, 'ready');

  const secondGithub = new MockGitHub();
  secondGithub.addFixture({ repo: makeRepo({ id: 602, full_name: 'acme/second-readme', name: 'second-readme' }), readme: ENGLISH_README, ogImage: null });
  const deps = makeDeps(secondGithub, [makeMockAi()]);
  await enqueueManualRepo(first.db, 'acme/second-readme', 10, FIXED_NOW);
  for (let i = 0; i < 6; i++) {
    const processed = await processTasks(first.db, deps, { limit: 10 });
    if (processed.processed === 0) break;
  }
  const limited = await call(limitedHandler, '/v1/repos/acme/second-readme/readme?lang=zh');
  assert.equal(limited.status, 200, limited.text);
  assert.equal(limited.data.display.source, 'original_fallback');
  assert.equal(limited.data.translation.status, 'limited');
  assert.equal(limited.data.translation.error_code, 'daily_limit');
  assert.ok(limited.data.display.markdown.includes('Notely is a lightweight notes app'));

  // Simulate an old row imported before raw README columns existed.
  await first.db
    .prepare(
      "UPDATE repositories SET readme_markdown=NULL, readme_language=NULL, readme_native_zh_path=NULL, readme_native_zh_markdown=NULL, readme_native_zh_sha256=NULL, readme_markdown_updated_at=NULL WHERE full_name_lower='acme/second-readme'",
    )
    .run();
  const hydrateTranslator = makeTranslator();
  const hydrateHandler = createApiHandler({
    db: first.db,
    env: { APP_ENV: 'test', github: secondGithub, translator: hydrateTranslator.provider, dailyLimit: 10, now: () => FIXED_NOW },
  });
  const hydrated = await call(hydrateHandler, '/v1/repos/acme/second-readme/readme?lang=zh');
  assert.equal(hydrated.status, 200, hydrated.text);
  assert.equal(hydrated.data.display.source, 'ai_translation');
  assert.equal(hydrateTranslator.calls(), 1);
  const refreshed = await getRepositoryByFullName(first.db, 'acme/second-readme');
  assert.ok(refreshed?.readme_markdown?.includes('## Installation'));
  assert.equal(refreshed?.readme_language, 'en');

  // Without GitHub access, legacy excerpt fallback still works and never fakes a translation.
  await first.db
    .prepare(
      "UPDATE repositories SET readme_markdown=NULL, readme_language=NULL, readme_native_zh_path=NULL, readme_native_zh_markdown=NULL, readme_native_zh_sha256=NULL, readme_markdown_updated_at=NULL WHERE full_name_lower='acme/first-readme'",
    )
    .run();
  const noGithubHandler = createApiHandler({ db: first.db, env: { APP_ENV: 'test', translator: makeTranslator().provider, now: () => FIXED_NOW } });
  const fallback = await call(noGithubHandler, '/v1/repos/acme/first-readme/readme?lang=zh');
  assert.equal(fallback.status, 200, fallback.text);
  assert.equal(fallback.data.display.source, 'fallback_excerpt');
  assert.equal(fallback.data.translation.status, 'unavailable');
  assert.equal(fallback.data.translation.error_code, 'readme_raw_unavailable');
  assert.ok(fallback.data.excerpt.includes('Notely'));
});

test('README translation helpers: protect placeholders, chunk long docs, reject lost placeholders', async () => {
  const markdown = `# Title\n\n${'Long paragraph about local-first notes. '.repeat(12)}\n\n\`\`\`js\nconst x = 1;\n\`\`\`\n\n[Link](https://example.com/a) and \`inline\`.\n`;
  const prepared = protectMarkdown(markdown);
  assert.ok(prepared.text.includes('⟦B'));
  assert.ok(!prepared.text.includes('const x = 1;'));
  assert.equal(restoreMarkdown(prepared.text, prepared.tokens), markdown);

  const chunks: string[] = [];
  const result = await translateMarkdownChunks(
    markdown,
    async (chunk, index) => {
      chunks.push(chunk);
      return `【中文${index + 1}】${chunk}`;
    },
    { maxChars: 800, maxChunks: 1 },
  );
  assert.ok(chunks.length >= 1);
  assert.ok(result.markdown.includes('【中文1】'));
  assert.ok(result.markdown.includes('```js\nconst x = 1;\n```'));
  assert.ok(result.markdown.includes('https://example.com/a'));

  const longMarkdown = Array.from({ length: 12 }, (_, index) => `## Section ${index + 1}\n\n${'Translate this paragraph with enough words. '.repeat(22)}`).join('\n\n');
  let seen = 0;
  const partial = await translateMarkdownChunks(longMarkdown, async (chunk) => `译文 ${++seen} ${chunk}`, { maxChars: 800, maxChunks: 2 });
  assert.equal(partial.partial, true);
  assert.equal(partial.chunksTranslated, 2);
  assert.ok(partial.chunksTotal > 2);

  const withCode = '# Hello\n\n```bash\nnpm install\n```\n';
  await assert.rejects(
    () => translateMarkdownChunks(withCode, async () => '删除了代码块的译文'),
    /translation_lost_placeholders/,
  );
});
