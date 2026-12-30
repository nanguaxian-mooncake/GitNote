import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { enqueueManualRepo, getRepositoryByFullName } from '../packages/adapters/src/storage.ts';
import { processTasks } from '../packages/adapters/src/pipeline.ts';
import { detectReadmeLanguage, extractChineseReadmeLinkPaths, pickNativeChineseReadmePath } from '../packages/engine-core/src/readme.ts';
import { scheduleReadmeRevalidation } from '../packages/adapters/src/readme-revalidate.ts';
import { FIXED_NOW, MockGitHub, makeDeps, makeRepo, setupDb } from './helpers.ts';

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
  const deps = makeDeps(github);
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
  assert.equal(pickNativeChineseReadmePath(['README.md', 'support/readme/README_ZH.md']), 'support/readme/README_ZH.md');

  const { db, github, repoId } = await seedRepo('acme/notely', { files: { 'README.zh-CN.md': CHINESE_NATIVE_README } });
  const repo = (await getRepositoryByFullName(db, 'acme/notely'))!;
  assert.ok(repo.readme_markdown?.includes('Notely is a lightweight notes app'));
  assert.equal(repo.readme_language, 'en');
  assert.equal(repo.readme_native_zh_path, 'README.zh-CN.md');
  assert.ok(repo.readme_native_zh_markdown?.includes('本地优先笔记应用'));

  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });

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

  const auto = await call(handler, '/v1/repos/acme/notely/readme?lang=auto');
  assert.equal(auto.status, 200, auto.text);
  assert.equal(auto.data.display.source, 'native_zh');
  assert.equal(auto.data.display.language, 'zh');
  assert.ok(auto.data.display.markdown.includes('本地优先笔记应用'));
  assert.equal(auto.data.translation.status, 'not_needed');

  const original = await call(handler, '/v1/repos/acme/notely/readme?lang=original');
  assert.equal(original.data.display.source, 'original');
  assert.ok(original.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(original.data.source_language, 'en');

  const legacy = await call(handler, '/v1/repos/acme/notely/readme');
  assert.equal(legacy.data.translation.status, 'not_requested');
  assert.ok(legacy.data.excerpt.includes('Notely'));
  assert.ok(legacy.data.markdown.includes('## Installation'));
});

test('README: server never translates; Chinese request without native README returns original + client_ai marker', async () => {
  const { db, github } = await seedRepo('acme/notely');
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });
  const zh = await call(handler, '/v1/repos/acme/notely/readme?lang=zh');
  assert.equal(zh.status, 200, zh.text);
  assert.equal(zh.data.display.source, 'original');
  assert.equal(zh.data.display.provider, null);
  assert.equal(zh.data.display.fallback_reason, 'client_ai_required');
  assert.ok(zh.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(zh.data.translation.status, 'client_ai');
  assert.equal(zh.data.translation.strategy_version, 'client-byok-v1');
  assert.equal(zh.data.translation.retryable, false);
  assert.equal(zh.data.job_id, null);
  assert.ok(zh.data.languages.some((item: { code: string; source: string }) => item.code === 'zh' && item.source === 'client_ai'));
  assert.ok(zh.data.languages.some((item: { code: string; source: string }) => item.code === 'original' && item.source === 'original'));

  const auto = await call(handler, '/v1/repos/acme/notely/readme?lang=auto');
  assert.equal(auto.status, 200, auto.text);
  assert.equal(auto.data.display.source, 'original');
  assert.ok(auto.data.display.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(auto.data.translation.status, 'not_requested');
  assert.equal(auto.data.display.fallback_reason, undefined);
});

test('README: legacy official AI routes and user key storage APIs were removed', async () => {
  const { db, github } = await seedRepo('acme/notely');
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, ENGINE_SECRET: 'test-secret', now: () => FIXED_NOW } });
  for (const [method, path] of [
    ['GET', '/v1/me/ai-key'],
    ['PUT', '/v1/me/ai-key'],
    ['POST', '/v1/ai/jobs/job-1'],
    ['GET', '/v1/ai/jobs/job-1'],
    ['GET', '/internal/ai/status'],
    ['POST', '/internal/ai/probe'],
    ['POST', '/internal/ai/embed'],
  ] as const) {
    const response = await handler(new Request(`https://api.gitnote.test${path}`, { method, headers: { Authorization: 'Bearer test-secret', 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' }));
    assert.equal(response.status, 404, `${method} ${path}`);
  }
  const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_ai_keys'").first();
  assert.equal(table, null);
});

test('README: lazy hydration fetches raw Markdown without triggering server AI', async () => {
  const { db, github, repoId } = await seedRepo('acme/notely');
  await db.prepare('UPDATE repositories SET readme_markdown = NULL, readme_markdown_updated_at = NULL WHERE id = ?').bind(repoId).run();
  const before = github.calls.getReadme ?? 0;
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });
  const zh = await call(handler, '/v1/repos/acme/notely/readme?lang=zh');
  assert.equal(zh.status, 200, zh.text);
  assert.ok((github.calls.getReadme ?? 0) > before);
  assert.ok(zh.data.markdown.includes('Notely is a lightweight notes app'));
  assert.equal(zh.data.translation.status, 'client_ai');
  assert.equal(zh.data.display.source, 'original');
});

test('README: nested Chinese README linked from primary README (LocalSend layout)', async () => {
  const { loadReadmeDocuments } = await import('../packages/adapters/src/readme-documents.ts');
  const linked = extractChineseReadmeLinkPaths(
    `${ENGLISH_README}\n\n[English (Default)](README.md) • [中文](/support/readme/README_ZH.md)\n`,
    { owner: 'localsend', repo: 'localsend', primaryPath: 'README.md' },
  );
  assert.deepEqual(linked, ['support/readme/README_ZH.md']);
  assert.deepEqual(
    extractChineseReadmeLinkPaths('[中文](README_ZH.md) [English](README_EN.md) [外链](https://example.com/x.md) [越界](../x.md)', {
      owner: 'acme',
      repo: 'notely',
      primaryPath: 'docs/README.md',
    }),
    ['docs/README_ZH.md'],
  );
  assert.deepEqual(
    extractChineseReadmeLinkPaths('[中文](https://github.com/localsend/localsend/blob/main/support/readme/README_ZH.md)', {
      owner: 'localsend',
      repo: 'localsend',
    }),
    ['support/readme/README_ZH.md'],
  );

  const files: Record<string, string> = {
    'README.md': `${ENGLISH_README}\n\n[English (Default)](README.md) • [中文](/support/readme/README_ZH.md)\n`,
    'support/readme/README_ZH.md': CHINESE_NATIVE_README,
  };
  const github = {
    async getReadme() {
      return { path: 'README.md', sha: 'sha-en', text: files['README.md']!, bytes: 100 };
    },
    async getFile(_owner: string, _name: string, path: string) {
      const text = files[path];
      return text ? { path, sha: `sha-${path}`, text, bytes: 100 } : null;
    },
  };
  const docs = await loadReadmeDocuments(github, 'localsend', 'localsend', 'main');
  assert.equal(docs.primaryLanguage, 'en');
  assert.equal(docs.nativeZh?.path, 'support/readme/README_ZH.md');
  assert.ok(docs.nativeZh?.text.includes('本地优先笔记应用'));

  const { db, github: mockGithub } = await seedRepo('localsend/localsend', {
    id: 807,
    readme: files['README.md'],
    files: { 'support/readme/README_ZH.md': CHINESE_NATIVE_README },
  });
  const repo = (await getRepositoryByFullName(db, 'localsend/localsend'))!;
  assert.equal(repo.readme_native_zh_path, 'support/readme/README_ZH.md');
  assert.ok(repo.readme_native_zh_markdown?.includes('本地优先笔记应用'));
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github: mockGithub, now: () => FIXED_NOW } });
  const zh = await call(handler, '/v1/repos/localsend/localsend/readme?lang=zh');
  assert.equal(zh.status, 200, zh.text);
  assert.equal(zh.data.display.source, 'native_zh');
  assert.equal(zh.data.display.language, 'zh');
  assert.ok(zh.data.display.markdown.includes('本地优先笔记应用'));
  assert.equal(zh.data.translation.status, 'not_needed');
  assert.equal(zh.data.native_chinese.path, 'support/readme/README_ZH.md');
});

test('README: prefers linked Simplified Chinese docs over stubs and Traditional links', async () => {
  const { loadReadmeDocuments } = await import('../packages/adapters/src/readme-documents.ts');
  const stub = '中文说明已移到 **[docs/README.zh-CN.md](docs/README.zh-CN.md)**。 The Chinese README is now at [docs/README.zh-CN.md](docs/README.zh-CN.md).';
  const files: Record<string, string> = {
    'README.md': `${ENGLISH_README}\n\n[繁體中文](docs/zh-TW/README.md) · [简体中文](docs/zh-CN/README.md)\n`,
    'docs/zh-TW/README.md': `${CHINESE_NATIVE_README}\n\n這是繁體中文版本。\n`,
    'docs/zh-CN/README.md': `${CHINESE_NATIVE_README}\n\n这是简体中文版本。\n`,
    'README.zh-CN.md': stub,
  };
  const github = {
    async getReadme() {
      return { path: 'README.md', sha: 'sha-en', text: files['README.md']!, bytes: 100 };
    },
    async listRootContents() {
      return ['README.md', 'README.zh-CN.md'].map((path) => ({ path, type: 'file' }));
    },
    async getFile(_owner: string, _name: string, path: string) {
      const text = files[path];
      return text ? { path, sha: `sha-${path}`, text, bytes: 100 } : null;
    },
  };
  const docs = await loadReadmeDocuments(github, 'thtbee', 'nectarlink', 'main');
  assert.equal(docs.primaryLanguage, 'en');
  assert.equal(docs.nativeZh?.path, 'docs/zh-CN/README.md');
  assert.ok(docs.nativeZh?.text.includes('这是简体中文版本'));
});


test('README: ranks localized root, docs, i18n and .github paths while excluding package docs', () => {
  assert.equal(pickNativeChineseReadmePath(['README.md', 'README.zh-CN.md']), 'README.zh-CN.md');
  assert.equal(pickNativeChineseReadmePath(['README.zh-Hant.md', 'README.zh-Hans.md']), 'README.zh-Hans.md');
  assert.equal(pickNativeChineseReadmePath(['README_ZH.md', 'docs/README_ZH.md']), 'README_ZH.md');
  assert.equal(pickNativeChineseReadmePath(['packages/mygo/README.zh-CN.md', 'i18n/README.zh-CN.md']), 'i18n/README.zh-CN.md');
  assert.equal(pickNativeChineseReadmePath(['.github/readme/README.zh-CN.md', 'packages/mygo/README.zh-CN.md']), '.github/readme/README.zh-CN.md');
  assert.equal(pickNativeChineseReadmePath(['docs/zh-CN/README.md', 'docs/design/README.zh-CN.md']), 'docs/zh-CN/README.md');
  assert.equal(pickNativeChineseReadmePath(['Documentation/translations/zh_CN/admin-guide/README.rst']), null);
  assert.equal(pickNativeChineseReadmePath(['README.rst', 'README_zh-CN.rst']), 'README_zh-CN.rst');
  assert.equal(pickNativeChineseReadmePath(['README_zh-CN.mdx']), null);
  assert.equal(pickNativeChineseReadmePath(['packages/nsgo/README.zh-CN.md']), null);
});

test('README: extracts reference links, icon-only HTML anchors and localized directory links', () => {
  const reference = `${ENGLISH_README}\n\n[中文说明][zh]\n\n[zh]: docs/README.zh_CN.md\n`;
  assert.deepEqual(
    extractChineseReadmeLinkPaths(reference, { owner: 'acme', repo: 'notely' }),
    ['docs/README.zh_CN.md'],
  );
  const htmlIcon = `${ENGLISH_README}\n\n<a href="docs/i18n/zh-CN/README.md"><img src="flag.svg" alt="中文 — 简体 (zh-CN)"></a>\n`;
  assert.deepEqual(
    extractChineseReadmeLinkPaths(htmlIcon, { owner: 'cheaper-inference', repo: 'OmniRoute' }),
    ['docs/i18n/zh-CN/README.md'],
  );
  const localized = `${ENGLISH_README}\n\n[Chinese](docs/zh/README.md) · [繁體中文](docs/zh-TW/README.md)\n`;
  assert.deepEqual(
    extractChineseReadmeLinkPaths(localized, { owner: 'acme', repo: 'notely' }),
    ['docs/zh/README.md', 'docs/zh-TW/README.md'],
  );
});

test('README: discovers unlinked nested Chinese README from repository tree', async () => {
  const { loadReadmeDocuments } = await import('../packages/adapters/src/readme-documents.ts');
  const files: Record<string, string> = {
    'README.md': ENGLISH_README,
    'i18n/README.zh-CN.md': CHINESE_NATIVE_README,
    'packages/mygo/README.zh-CN.md': CHINESE_NATIVE_README,
  };
  const github = {
    async getReadme() {
      return { path: 'README.md', sha: 'sha-en', text: files['README.md']!, bytes: 100 };
    },
    async listRootContents() {
      return [{ path: 'README.md', type: 'file' }];
    },
    async listTree() {
      return Object.keys(files).map((path) => ({ path, type: 'blob' }));
    },
    async getFile(_owner: string, _name: string, path: string) {
      const text = files[path];
      return text ? { path, sha: `sha-${path}`, text, bytes: 100 } : null;
    },
  };
  const docs = await loadReadmeDocuments(github, 'DietrichGebert', 'ponytail', 'main');
  assert.equal(docs.primaryLanguage, 'en');
  assert.equal(docs.nativeZh?.path, 'i18n/README.zh-CN.md');

  const packageOnly = {
    ...github,
    async listTree() {
      return [{ path: 'README.md', type: 'blob' }, { path: 'packages/mygo/README.zh-CN.md', type: 'blob' }];
    },
  };
  const noNative = await loadReadmeDocuments(packageOnly, 'kubai087', 'kubai-icons', 'main');
  assert.equal(noNative.nativeZh, null);
});

test('README: revalidation task backfills nested native Chinese README for stale rows', async () => {
  const { db, github } = await seedRepo('acme/revalidate', { id: 911 });
  const fixture = github.fixtures.get('acme/revalidate')!;
  fixture.files = { ...(fixture.files ?? {}), 'i18n/README.zh-CN.md': CHINESE_NATIVE_README };
  const before = (await getRepositoryByFullName(db, 'acme/revalidate'))!;
  assert.equal(before.readme_native_zh_path, null);
  const scheduled = await scheduleReadmeRevalidation(db, FIXED_NOW, { limit: 5 });
  assert.equal(scheduled.enqueued, 1);
  const processed = await processTasks(db, makeDeps(github), { limit: 2, includeTaskTypes: ['README_REVALIDATE'] });
  assert.equal(processed.succeeded, 1);
  const refreshed = (await getRepositoryByFullName(db, 'acme/revalidate'))!;
  assert.equal(refreshed.readme_native_zh_path, 'i18n/README.zh-CN.md');
  assert.ok(refreshed.readme_native_zh_markdown?.includes('本地优先笔记应用'));
  const task = await db.prepare("SELECT status, result_json FROM collection_tasks WHERE task_type = 'README_REVALIDATE'").first<{ status: string; result_json: string }>();
  assert.equal(task?.status, 'succeeded');
  assert.ok(task?.result_json.includes('i18n/README.zh-CN.md'));
  const again = await scheduleReadmeRevalidation(db, FIXED_NOW, { limit: 5 });
  assert.equal(again.candidates, 0);
});


test('README: stale row returns native Chinese via read-time discovery before backfill completes', async () => {
  const { db, github } = await seedRepo('acme/native-transient', { id: 912 });
  const fixture = github.fixtures.get('acme/native-transient')!;
  fixture.files = { ...(fixture.files ?? {}), 'README.zh-CN.md': CHINESE_NATIVE_README };
  const before = (await getRepositoryByFullName(db, 'acme/native-transient'))!;
  assert.equal(before.readme_native_zh_path, null);
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', github, now: () => FIXED_NOW } });
  const zh = await call(handler, '/v1/repos/acme/native-transient/readme?lang=zh');
  assert.equal(zh.status, 200, zh.text);
  assert.equal(zh.data.display.source, 'native_zh');
  assert.equal(zh.data.native_chinese.path, 'README.zh-CN.md');
  assert.ok(zh.data.display.markdown.includes('本地优先笔记应用'));
  assert.equal(zh.data.translation.status, 'not_needed');
  const after = (await getRepositoryByFullName(db, 'acme/native-transient'))!;
  assert.equal(after.readme_native_zh_path, null, 'transient read does not depend on a D1 write');
});
