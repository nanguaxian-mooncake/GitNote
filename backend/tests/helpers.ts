import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyMigrations } from '../packages/adapters/src/migrations.ts';
import { NodeSqliteD1 } from '../packages/adapters/src/node-sqlite.ts';
import { seedConfig } from '../packages/adapters/src/storage.ts';
import type { EngineDeps, ImageProbeOk } from '../packages/adapters/src/pipeline.ts';
import { GitHubClient, GitHubError } from '../packages/adapters/src/github.ts';
import type { GitHubPublicEvent } from '../packages/adapters/src/github.ts';
import type { ContributorsPayload, ReadmePayload } from '../packages/adapters/src/github.ts';
import type { GitHubContributor, GitHubRelease, GitHubRepo, SearchResultItem } from '../packages/domain/src/types.ts';

export const FIXED_NOW = Date.UTC(2026, 11, 28, 3, 0, 0);

export async function setupDb(now: number = FIXED_NOW): Promise<NodeSqliteD1> {
  const db = new NodeSqliteD1(':memory:');
  const dir = resolve(import.meta.dirname, '../migrations');
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => ({ name: file, sql: readFileSync(resolve(dir, file), 'utf8') }));
  await applyMigrations(db, migrations);
  await seedConfig(db, now);
  return db;
}

export interface RepoFixture {
  repo: GitHubRepo;
  readme?: string;
  readmePath?: string;
  files?: Record<string, string>;
  releases?: GitHubRelease[];
  contributors?: GitHubContributor[];
  ogImage?: string | null;
  searchItem?: SearchResultItem;
  trending?: boolean;
}

export function makeRepo(overrides: Partial<GitHubRepo> & { full_name?: string } = {}): GitHubRepo {
  const fullName = overrides.full_name ?? 'acme/notely';
  const [owner, name] = fullName.split('/') as [string, string];
  return {
    id: overrides.id ?? 101,
    full_name: fullName,
    name: overrides.name ?? name,
    owner: { login: overrides.owner?.login ?? owner, avatar_url: 'https://avatars.githubusercontent.com/u/1' },
    html_url: `https://github.com/${fullName}`,
    description: '轻量开源笔记应用，支持 Markdown 与本地存储',
    homepage: 'https://notely.example.com',
    language: 'Kotlin',
    license: { spdx_id: 'MIT', name: 'MIT License' },
    topics: ['kotlin', 'android', 'note-taking'],
    default_branch: 'main',
    stargazers_count: 1234,
    forks_count: 56,
    subscribers_count: 20,
    watchers_count: 1234,
    open_issues_count: 5,
    archived: false,
    fork: false,
    is_template: false,
    created_at: '2025-06-01T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    pushed_at: '2026-12-20T00:00:00Z',
    ...overrides,
  };
}

export function makeReadme(extra = ''): string {
  return `# Notely

轻量开源笔记应用，支持 Markdown 与本地存储。

![应用截图](docs/screenshot.png)
![演示动图](docs/demo.gif)
![badge](https://img.shields.io/github/stars/acme/notely.svg)
![npm badge](https://img.shields.io/npm/v/notely)

## Features
- Markdown 编辑
- 本地优先存储
- 标签整理

## Installation
\`\`\`bash
npm install notely
\`\`\`

## Usage
打开应用后即可创建笔记。

## Changelog
See releases.

## Documentation
Detailed documentation and configuration examples are available in the docs directory.
The project keeps a simple architecture so contributors can quickly understand the codebase.
Additional notes for package maintainers and release managers are maintained alongside each release.

${extra}`;
}

export function makeRelease(overrides: Partial<GitHubRelease> = {}): GitHubRelease {
  return {
    tag_name: 'v1.2.0',
    name: 'v1.2.0',
    html_url: 'https://github.com/acme/notely/releases/tag/v1.2.0',
    published_at: '2026-12-15T00:00:00Z',
    body: '修复若干问题并改进 Markdown 渲染性能',
    prerelease: false,
    draft: false,
    ...overrides,
  };
}

export function makeSearchItem(repo: GitHubRepo): SearchResultItem {
  return {
    id: repo.id,
    full_name: repo.full_name,
    name: repo.name,
    owner: { login: repo.owner.login },
    html_url: repo.html_url,
    description: repo.description,
    homepage: repo.homepage,
    language: repo.language,
    license: repo.license,
    topics: repo.topics,
    default_branch: repo.default_branch,
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
    open_issues_count: repo.open_issues_count,
    archived: repo.archived,
    fork: Boolean(repo.fork),
    is_template: repo.is_template,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
  };
}

export class MockGitHub {
  fixtures = new Map<string, RepoFixture>();
  searchItems: SearchResultItem[] = [];
  trendingHtml = '';
  projectOgImage = 'https://opengraph.githubassets.com/1/acme/notely';
  invalidImageUrls = new Set<string>();
  imageProbes: string[] = [];
  quotaCalls: { resource: string; status: number }[] = [];
  failures = new Map<string, GitHubError>();
  publicEvents: GitHubPublicEvent[] = [];
  userRepos: GitHubRepo[] = [];
  lastSearchQuery: string | null = null;
  calls: Record<string, number> = {};

  addFixture(fixture: RepoFixture): void {
    this.fixtures.set(fixture.repo.full_name.toLowerCase(), {
      readme: makeReadme(),
      releases: [makeRelease(), makeRelease({ tag_name: 'v1.1.0', published_at: '2026-09-01T00:00:00Z' }), makeRelease({ tag_name: 'v1.0.0', published_at: '2026-03-01T00:00:00Z' })],
      contributors: [
        { login: 'alice', contributions: 120 },
        { login: 'bob', contributions: 80 },
        { login: 'carol', contributions: 40 },
        { login: 'dave', contributions: 20 },
        { login: 'erin', contributions: 10 },
        { login: 'frank', contributions: 5 },
        { login: 'grace', contributions: 3 },
        { login: 'heidi', contributions: 2 },
      ],
      ogImage: this.projectOgImage,
      ...fixture,
    });
  }

  private throwIfFailed(method: string): void {
    this.calls[method] = (this.calls[method] ?? 0) + 1;
    const failure = this.failures.get(method);
    if (failure) throw failure;
  }

  async searchRepositories(query: string): Promise<SearchResultItem[]> {
    this.throwIfFailed('searchRepositories');
    this.lastSearchQuery = query;
    if (this.searchItems.length > 0) return this.searchItems;
    return [...this.fixtures.values()].map((fixture) => fixture.searchItem ?? makeSearchItem(fixture.repo));
  }

  async getRepo(owner: string, name: string): Promise<GitHubRepo> {
    this.throwIfFailed('getRepo');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    if (!fixture) throw new GitHubError('Not Found', 404);
    return fixture.repo;
  }

  async getReadme(owner: string, name: string): Promise<ReadmePayload | null> {
    this.throwIfFailed('getReadme');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    if (!fixture) return null;
    const text = fixture.readme ?? '';
    const path = fixture.readmePath ?? 'README.md';
    return { path, sha: `sha-${fixture.repo.id}-default`, text, bytes: new TextEncoder().encode(text).length };
  }

  async listRootContents(owner: string, name: string): Promise<{ name?: string; path?: string; type?: string }[]> {
    this.throwIfFailed('listRootContents');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    if (!fixture) return [];
    const paths = new Set<string>([fixture.readmePath ?? 'README.md', ...Object.keys(fixture.files ?? {})]);
    return [...paths].map((path) => ({ name: path.split('/').pop(), path, type: 'file' }));
  }

  async listTree(owner: string, name: string): Promise<{ name?: string; path?: string; type?: string }[]> {
    this.throwIfFailed('listTree');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    if (!fixture) return [];
    const paths = new Set<string>([fixture.readmePath ?? 'README.md', ...Object.keys(fixture.files ?? {})]);
    return [...paths].map((path) => ({ name: path.split('/').pop(), path, type: 'file' }));
  }

  async getFile(owner: string, name: string, path: string): Promise<ReadmePayload | null> {
    this.throwIfFailed('getFile');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    if (!fixture) return null;
    const files = fixture.files ?? {};
    const text = path in files ? files[path]! : path === (fixture.readmePath ?? 'README.md') ? fixture.readme ?? '' : null;
    if (text === null) return null;
    return { path, sha: `sha-${fixture.repo.id}-${path}`, text, bytes: new TextEncoder().encode(text).length };
  }

  async getReleases(owner: string, name: string): Promise<GitHubRelease[]> {
    this.throwIfFailed('getReleases');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    return fixture?.releases ?? [];
  }

  async getContributors(owner: string, name: string): Promise<ContributorsPayload> {
    this.throwIfFailed('getContributors');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    const list = fixture?.contributors ?? [];
    const count = list.length >= 5 ? list.length * 4 : list.length;
    return { count, top: list.slice(0, 5).map((contributor) => ({ login: contributor.login, contributions: contributor.contributions, avatar_url: contributor.avatar_url })) };
  }

  async listPublicEvents(perPage = 30, page = 0): Promise<GitHubPublicEvent[]> {
    this.throwIfFailed('listPublicEvents');
    return this.publicEvents.slice(page * perPage, page * perPage + perPage);
  }

  async listUserRepos(owner: string, perPage = 10): Promise<GitHubRepo[]> {
    this.throwIfFailed('listUserRepos');
    return this.userRepos.filter((repo) => repo.owner.login === owner).slice(0, perPage);
  }

  async fetchTrendingHtml(): Promise<string> {
    this.throwIfFailed('fetchTrendingHtml');
    return this.trendingHtml;
  }

  async getRepoOgImage(owner: string, name: string): Promise<string | null> {
    this.throwIfFailed('getRepoOgImage');
    const fixture = this.fixtures.get(`${owner}/${name}`.toLowerCase());
    return fixture ? fixture.ogImage ?? null : null;
  }

  async probeImage(url: string): Promise<ImageProbeOk & { status: number; mime: string | null; bytes: number | null }> {
    this.imageProbes.push(url);
    this.throwIfFailed('probeImage');
    if (this.invalidImageUrls.has(url)) return { ok: false, status: 404, mime: 'text/html', bytes: 0, reason: 'http_status' };
    return { ok: true, status: 200, mime: 'image/png', bytes: 120_000 };
  }

  asClient(): GitHubClient {
    return this as unknown as GitHubClient;
  }
}

export function makeAiOutput(input: { repo: { full_name: string; language: string | null; topics: string[] } }, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const name = input.repo.full_name.split('/')[1] ?? 'notely';
  return {
    title_zh: `${name} 轻量笔记工具`,
    tagline_zh: '轻量高效的本地优先开源工具',
    summary_zh: `${name} 是一个面向日常记录与整理场景的开源工具，提供清晰的界面与稳定的核心功能，适合希望提升效率的用户快速上手使用。项目文档覆盖安装、配置与常见用法，并持续通过版本发布改进体验与兼容性，整体维护状态活跃。`,
    features: [
      { name: '本地优先存储', detail: '数据保存在本地，离线也能正常使用' },
      { name: 'Markdown 支持', detail: '提供简洁的编辑与阅读体验' },
      { name: '标签整理', detail: '通过标签快速归类与检索内容' },
    ],
    highlights: [
      { name: '本地优先设计', detail: '无需联网即可完成日常记录与整理' },
      { name: '轻量交互', detail: '界面聚焦核心流程，降低上手成本' },
    ],
    use_cases: ['日常笔记记录', '个人知识整理'],
    audience: ['效率工具用户', '开源爱好者'],
    tech_stack: [input.repo.language ?? 'Kotlin'],
    category: 'Android',
    topics: ['kotlin', 'android', ...input.repo.topics.slice(0, 2)],
    reason_zh: '文档覆盖安装与使用说明，近期持续发布版本，适合作为本地优先工具参考。',
    value_evidence: ['README 包含安装与使用说明', '近期仍有版本发布'],
    confidence: 0.9,
    ...overrides,
  };
}

export function makeMockAi(_overrides?: Record<string, unknown>, _overrideFn?: (input: { repo: { full_name: string; language: string | null; topics: string[] } }) => Record<string, unknown>): { id: string; modelId: string; generate: () => Promise<never> } {
  return {
    id: 'mock-ai-disabled',
    modelId: 'mock-v1',
    async generate(): Promise<never> {
      throw new Error('Official server AI has been removed; tests should not call a provider');
    },
  };
}

export function makeDeps(github: MockGitHub, providersOrOverrides?: unknown, overrides: Partial<EngineDeps> = {}): EngineDeps {
  let currentNow = FIXED_NOW;
  const opts = Array.isArray(providersOrOverrides) || !providersOrOverrides ? overrides : (providersOrOverrides as Partial<EngineDeps>);
  return {
    github: github.asClient(),
    now: () => currentNow,
    config: { autoApproveMinConfidence: 0.7, maxImagesPerRepo: 5, ...(opts.config ?? {}) },
    log: () => {},
    ...opts,
  };
}

export function makeClock(start: number = FIXED_NOW): { now: () => number; advance: (ms: number) => void; set: (ms: number) => void } {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    },
    set: (ms: number) => {
      value = ms;
    },
  };
}

export async function authHeaders(db: NodeSqliteD1, deviceId = 'device-12345678'): Promise<{ Authorization: string; userId: string }> {
  const { anonymousAuth } = await import('../packages/adapters/src/api-store.ts');
  const result = await anonymousAuth(db, { device_id: deviceId, app_version: '0.1.0', device_model: 'test' }, FIXED_NOW);
  return { Authorization: `Bearer ${result.token}`, userId: result.user_id };
}
