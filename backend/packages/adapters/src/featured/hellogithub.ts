import { msFromIso } from '../../../domain/src/time.ts';
import { sha256Hex } from '../../../domain/src/id.ts';

export type FeaturedKind = 'monthly' | 'weekly_hot' | 'explainer';

export interface FeaturedSourceItem {
  fullName: string;
  category: string | null;
  position: number;
}

export interface MonthlyIndexVolume {
  num: number;
  lastmod: string | null;
}

export interface MonthlyIndex {
  volumes: MonthlyIndexVolume[];
  categories: string[];
}

export interface ParsedMonthlyVolume {
  issueNumber: number;
  publishAt: number | null;
  items: FeaturedSourceItem[];
  categories: string[];
  etag: string | null;
  meta: Record<string, unknown>;
}

export interface ArticleSummary {
  aid: string;
  title: string;
  desc: string;
  publishAt: number | null;
  author: string | null;
  isHot: boolean;
}

export interface ParsedArticleDetail {
  aid: string;
  title: string;
  desc: string;
  content: string;
  publishAt: number | null;
  author: string | null;
}

export interface ExplainerTreeEntry {
  path: string;
  sha: string;
  type: string;
}

export interface ExplainerDirInput {
  dir: string;
  files: { path: string; sha: string }[];
  rev: string;
  catalogTitle: string | null;
  catalogPath: string | null;
}

export interface ParsedExplainerArticle {
  title: string;
  mainPath: string;
  repos: GitHubRepoRef[];
}

export class FeaturedUpstreamError extends Error {
  status: number;
  retryAfterMs: number | null;
  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'FeaturedUpstreamError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class FeaturedParseError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'FeaturedParseError';
    this.code = code;
  }
}

export interface HelloGitHubAdapterOptions {
  fetchImpl?: typeof fetch;
  apiBase?: string;
  siteBase?: string;
  githubApiBase?: string;
  githubRawBase?: string;
  token?: string | null;
  timeoutMs?: number;
  userAgent?: string;
  onRequest?: (url: string, status: number) => void;
}

interface FetchResult {
  status: number;
  text: string;
  headers: Headers;
}

const RESERVED_OWNERS = new Set([
  'topics', 'features', 'pricing', 'sponsors', 'marketplace', 'orgs', 'settings', 'login', 'explore', 'trending',
  'collections', 'events', 'about', 'contact', 'site', 'security', 'customer-stories', 'readme', 'apps', 'enterprise',
  'team', 'search', 'notifications', 'new', 'organizations', 'users', 'codespaces', 'copilot', 'solutions', 'why-github',
]);

// Self-references to HelloGitHub's own index repositories are not "recommended projects".
const SELF_REFERENCE_REPOS = new Set(['hellogithub-team/article', '521xueweihan/hellogithub']);

const REPO_URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})/g;
const PREFERRED_LINE_RE = /(GitHub\s*地址|项目地址|仓库地址|地址\s*[:：])/i;

export interface GitHubRepoRef {
  owner: string;
  name: string;
  fullName: string;
  fullNameLower: string;
}

export function normalizeGitHubRepo(owner: string, rawName: string): GitHubRepoRef | null {
  const name = rawName.replace(/\.git$/i, '').replace(/[),.;:]+$/g, '');
  if (!owner || !name) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)) return null;
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(name)) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  const fullName = `${owner}/${name}`;
  const fullNameLower = fullName.toLowerCase();
  if (SELF_REFERENCE_REPOS.has(fullNameLower)) return null;
  return { owner, name, fullName, fullNameLower };
}

export function fullNameFromGitHubUrl(url: string | null | undefined): GitHubRepoRef | null {
  if (!url) return null;
  const match = /^https?:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})\/?$/.exec(url.trim());
  if (!match) return null;
  return normalizeGitHubRepo(match[1]!, match[2]!);
}

export function extractGitHubReposFromMarkdown(markdown: string, options: { preferredSlug?: string | null } = {}): GitHubRepoRef[] {
  const preferred: GitHubRepoRef[] = [];
  const fallback: GitHubRepoRef[] = [];
  const push = (list: GitHubRepoRef[], item: GitHubRepoRef | null) => {
    if (!item) return;
    if (list.some((existing) => existing.fullNameLower === item.fullNameLower)) return;
    list.push(item);
  };
  for (const line of markdown.split(/\r?\n/)) {
    const isPreferred = PREFERRED_LINE_RE.test(line);
    for (const match of line.matchAll(REPO_URL_RE)) {
      const ref = normalizeGitHubRepo(match[1]!, match[2]!);
      if (!ref) continue;
      if (isPreferred) push(preferred, ref);
      push(fallback, ref);
    }
  }
  if (preferred.length > 0) return preferred;
  if (options.preferredSlug) {
    const slug = options.preferredSlug.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matches = fallback.filter((ref) => ref.name.toLowerCase().replace(/[^a-z0-9]/g, '') === slug);
    if (matches.length > 0) {
      return [...matches, ...fallback.filter((ref) => !matches.includes(ref))];
    }
  }
  return fallback;
}

export function classifyArticleKind(title: string, content: string): Exclude<FeaturedKind, 'monthly'> {
  if (/热点速览|热点速递/.test(title)) return 'weekly_hot';
  if (/GitHub\s*热点速览/.test(content.slice(0, 600))) return 'weekly_hot';
  return 'explainer';
}

export function parseHelloGitHubVolumeHtml(html: string, expectedIssue: number): Omit<ParsedMonthlyVolume, 'etag'> {
  const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new FeaturedParseError('volume_html_missing_next_data', `第 ${expectedIssue} 期页面缺少 __NEXT_DATA__，页面结构可能已变化`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]!);
  } catch {
    throw new FeaturedParseError('volume_next_data_invalid', `第 ${expectedIssue} 期页面 JSON 解析失败`);
  }
  const props = (parsed as { props?: { pageProps?: { volume?: Record<string, unknown> } } }).props;
  const volume = props?.pageProps?.volume;
  if (!volume || volume.success !== true || !Array.isArray(volume.data)) {
    throw new FeaturedParseError('volume_structure_invalid', `第 ${expectedIssue} 期数据缺少 volume.data 结构`);
  }
  const items: FeaturedSourceItem[] = [];
  const categories: string[] = [];
  const seen = new Set<string>();
  let position = 0;
  for (const rawCategory of volume.data as Record<string, unknown>[]) {
    const categoryName = typeof rawCategory?.category_name === 'string' ? rawCategory.category_name.trim() : null;
    if (categoryName) categories.push(categoryName);
    const rawItems = Array.isArray(rawCategory?.items) ? (rawCategory.items as Record<string, unknown>[]) : [];
    for (const rawItem of rawItems) {
      const fromUrl = fullNameFromGitHubUrl(typeof rawItem?.github_url === 'string' ? rawItem.github_url : null);
      const fallback = typeof rawItem?.full_name === 'string' && rawItem.full_name.includes('/')
        ? normalizeGitHubRepo(rawItem.full_name.split('/')[0]!, rawItem.full_name.split('/')[1]!)
        : null;
      const ref = fromUrl ?? fallback;
      if (!ref || seen.has(ref.fullNameLower)) continue;
      seen.add(ref.fullNameLower);
      items.push({ fullName: ref.fullName, category: categoryName, position: position++ });
    }
  }
  if (items.length === 0) {
    throw new FeaturedParseError('volume_items_empty', `第 ${expectedIssue} 期未解析到任何有效 GitHub 仓库，拒绝将空数据视为成功`);
  }
  const issueNumber = Number(volume.current_num ?? volume.num ?? expectedIssue);
  const publishRaw = typeof volume.publish_at === 'string' ? volume.publish_at : null;
  return {
    issueNumber: Number.isFinite(issueNumber) && issueNumber > 0 ? Math.trunc(issueNumber) : expectedIssue,
    publishAt: msFromIso(publishRaw),
    items,
    categories,
    meta: { total: volume.total ?? null, categories },
  };
}

export class HelloGitHubAdapter {
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;
  private readonly siteBase: string;
  private readonly githubApiBase: string;
  private readonly githubRawBase: string;
  private readonly token: string | null;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly onRequest: ((url: string, status: number) => void) | null;
  requestCount = 0;

  constructor(options: HelloGitHubAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.apiBase = (options.apiBase ?? 'https://api.hellogithub.com/v1').replace(/\/+$/, '');
    this.siteBase = (options.siteBase ?? 'https://hellogithub.com').replace(/\/+$/, '');
    this.githubApiBase = (options.githubApiBase ?? 'https://api.github.com').replace(/\/+$/, '');
    this.githubRawBase = (options.githubRawBase ?? 'https://raw.githubusercontent.com').replace(/\/+$/, '');
    this.token = options.token ?? null;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.userAgent = options.userAgent ?? 'GitNote/0.1 (+https://github.com/wzhdgithub/GitNote)';
    this.onRequest = options.onRequest ?? null;
  }

  private async request(url: string, options: { headers?: Record<string, string>; notFoundNull?: boolean } = {}): Promise<FetchResult | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { 'User-Agent': this.userAgent, ...(options.headers ?? {}) },
        signal: controller.signal,
      });
      this.requestCount++;
      this.onRequest?.(url, response.status);
      if (options.notFoundNull && response.status === 404) return null;
      const text = await response.text();
      if (!response.ok && response.status !== 304) {
        const retryAfter = Number(response.headers.get('retry-after') ?? '');
        throw new FeaturedUpstreamError(`请求失败 ${response.status}: ${url}`, response.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null);
      }
      return { status: response.status, text, headers: response.headers };
    } catch (error) {
      if (error instanceof FeaturedUpstreamError) throw error;
      const message = error instanceof Error && error.name === 'AbortError'
        ? `请求超时 ${this.timeoutMs}ms: ${url}`
        : `网络请求失败: ${error instanceof Error ? error.message : String(error)}`;
      throw new FeaturedUpstreamError(message, 0);
    } finally {
      clearTimeout(timer);
    }
  }

  private async jsonRequest(url: string): Promise<unknown> {
    const result = await this.request(url, { headers: { Accept: 'application/json' } });
    if (!result) throw new FeaturedUpstreamError(`请求返回 404: ${url}`, 404);
    try {
      return JSON.parse(result.text);
    } catch {
      throw new FeaturedParseError('json_invalid', `响应不是合法 JSON: ${url}`);
    }
  }

  async fetchMonthlyIndex(): Promise<MonthlyIndex> {
    const data = await this.jsonRequest(`${this.apiBase}/periodical/`) as Record<string, unknown>;
    if (!data || data.success !== true || !Array.isArray(data.volumes)) {
      throw new FeaturedParseError('monthly_index_invalid', '月刊索引缺少 volumes 数组');
    }
    const volumes: MonthlyIndexVolume[] = [];
    for (const raw of data.volumes as Record<string, unknown>[]) {
      const num = Number(raw?.num);
      if (!Number.isFinite(num) || num <= 0) continue;
      volumes.push({ num: Math.trunc(num), lastmod: typeof raw?.lastmod === 'string' ? raw.lastmod : null });
    }
    if (volumes.length === 0) throw new FeaturedParseError('monthly_index_empty', '月刊索引未返回任何期数');
    volumes.sort((a, b) => b.num - a.num);
    const categories = Array.isArray(data.categories)
      ? (data.categories as Record<string, unknown>[]).map((item) => String(item?.name ?? '')).filter(Boolean)
      : [];
    return { volumes, categories };
  }

  async fetchMonthlyVolume(issueNumber: number, options: { etag?: string | null } = {}): Promise<ParsedMonthlyVolume | { notModified: true }> {
    const headers: Record<string, string> = { Accept: 'text/html' };
    if (options.etag) headers['If-None-Match'] = options.etag;
    const result = await this.request(`${this.siteBase}/periodical/volume/${issueNumber}`, { headers });
    if (!result || result.status === 304) return { notModified: true };
    const parsed = parseHelloGitHubVolumeHtml(result.text, issueNumber);
    return { ...parsed, etag: result.headers.get('etag') };
  }

  async fetchArticleIndex(): Promise<ArticleSummary[]> {
    const collected = new Map<string, ArticleSummary>();
    for (const sort of ['last', 'hot'] as const) {
      let page = 1;
      let guard = 0;
      while (page <= 20) {
        const url = `${this.apiBase}/article/?sort_by=${sort}&page=${page}`;
        const data = await this.jsonRequest(url) as Record<string, unknown>;
        if (!data || data.success !== true || !Array.isArray(data.data)) {
          throw new FeaturedParseError('article_index_invalid', `文章列表响应结构异常: ${url}`);
        }
        const rows = data.data as Record<string, unknown>[];
        for (const row of rows) {
          const aid = typeof row?.aid === 'string' ? row.aid.trim() : '';
          const title = typeof row?.title === 'string' ? row.title.trim() : '';
          if (!aid || !title) continue;
          if (!collected.has(aid)) {
            collected.set(aid, {
              aid,
              title,
              desc: typeof row.desc === 'string' ? row.desc : '',
              publishAt: msFromIso(typeof row.publish_at === 'string' ? row.publish_at : null),
              author: typeof row.author === 'string' ? row.author : null,
              isHot: Boolean(row.is_hot),
            });
          }
        }
        guard++;
        if (!data.has_more) break;
        page++;
      }
      if (guard >= 20) {
        const last = await this.jsonRequest(`${this.apiBase}/article/?sort_by=${sort}&page=20`) as Record<string, unknown>;
        if (last?.has_more) throw new FeaturedParseError('article_pagination_overflow', '文章列表分页超过保护上限，可能存在接口变更');
      }
    }
    if (collected.size === 0) throw new FeaturedParseError('article_index_empty', '文章列表为空，拒绝将空数据视为同步成功');
    return [...collected.values()].sort((a, b) => (b.publishAt ?? 0) - (a.publishAt ?? 0) || a.aid.localeCompare(b.aid));
  }

  async fetchArticleDetail(aid: string): Promise<ParsedArticleDetail> {
    const data = await this.jsonRequest(`${this.apiBase}/article/${encodeURIComponent(aid)}`) as Record<string, unknown>;
    const article = (data?.data ?? null) as Record<string, unknown> | null;
    if (!data || data.success !== true || !article) {
      throw new FeaturedParseError('article_detail_invalid', `文章 ${aid} 详情结构异常`);
    }
    const title = typeof article.title === 'string' ? article.title.trim() : '';
    const content = typeof article.content === 'string' ? article.content : '';
    if (!title || content.trim().length === 0) {
      throw new FeaturedParseError('article_content_empty', `文章 ${aid} 缺少标题或正文`);
    }
    return {
      aid,
      title,
      desc: typeof article.desc === 'string' ? article.desc : '',
      content,
      publishAt: msFromIso(typeof article.publish_at === 'string' ? article.publish_at : null),
      author: typeof article.author === 'string' ? article.author : null,
    };
  }

  private githubHeaders(accept: string): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  async fetchExplainerTree(): Promise<ExplainerTreeEntry[]> {
    const data = await this.jsonRequestWithHeaders(
      `${this.githubApiBase}/repos/HelloGitHub-Team/Article/git/trees/master?recursive=1`,
      this.githubHeaders('application/vnd.github+json'),
    ) as Record<string, unknown>;
    if (!data || !Array.isArray(data.tree)) {
      throw new FeaturedParseError('explainer_tree_invalid', '讲解文章仓库 tree 结构异常');
    }
    return (data.tree as Record<string, unknown>[])
      .filter((entry) => typeof entry?.path === 'string' && typeof entry?.sha === 'string')
      .map((entry) => ({ path: String(entry.path), sha: String(entry.sha), type: String(entry.type ?? '') }));
  }

  private async jsonRequestWithHeaders(url: string, headers: Record<string, string>): Promise<unknown> {
    const result = await this.request(url, { headers: { Accept: 'application/json', ...headers } });
    if (!result) throw new FeaturedUpstreamError(`请求返回 404: ${url}`, 404);
    try {
      return JSON.parse(result.text);
    } catch {
      throw new FeaturedParseError('json_invalid', `响应不是合法 JSON: ${url}`);
    }
  }

  async fetchExplainerReadme(): Promise<string> {
    const result = await this.request(`${this.githubRawBase}/HelloGitHub-Team/Article/master/README.md`, { headers: { Accept: 'text/plain' } });
    return result?.text ?? '';
  }

  async fetchExplainerRawFile(path: string): Promise<string> {
    const encoded = path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
    const result = await this.request(`${this.githubRawBase}/HelloGitHub-Team/Article/master/${encoded}`, { headers: { Accept: 'text/plain' } });
    if (!result) throw new FeaturedParseError('explainer_file_missing', `讲解文章文件不存在: ${path}`);
    return result.text;
  }

  async fetchExplainerDir(dir: string, files: string[], options: { catalogTitle?: string | null; slug?: string | null } = {}): Promise<ParsedExplainerArticle> {
    const ordered = [...files].sort((a, b) => {
      const rank = (path: string) => (/\/catalog\.md$/i.test(path) ? 0 : /\/content\.md$/i.test(path) ? 1 : 2);
      return rank(a) - rank(b) || a.localeCompare(b);
    });
    let title = options.catalogTitle?.trim() || '';
    let preferredRepos: GitHubRepoRef[] = [];
    let fallbackRepos: GitHubRepoRef[] = [];
    let mainPath = ordered[0] ?? '';
    for (const filePath of ordered) {
      const raw = await this.fetchExplainerRawFile(filePath);
      if (!title) {
        const h1 = /^#\s+(.+)$/m.exec(raw);
        if (h1) title = h1[1]!.trim();
      }
      const preferred = extractFromAddressLines(raw);
      if (preferred.length > 0 && preferredRepos.length === 0) {
        preferredRepos = preferred;
        if (!mainPath || mainPath !== filePath) mainPath = mainPath || filePath;
      }
      const all = extractGitHubReposFromMarkdown(raw);
      for (const ref of all) {
        if (!fallbackRepos.some((existing) => existing.fullNameLower === ref.fullNameLower)) fallbackRepos.push(ref);
      }
      if (preferredRepos.length > 0 && title) break;
      if (fallbackRepos.length > 0 && title && ordered.length === 1) break;
    }
    let repos = preferredRepos.length > 0 ? preferredRepos : fallbackRepos;
    if (preferredRepos.length === 0 && options.slug) {
      const slug = options.slug.toLowerCase().replace(/[^a-z0-9]/g, '');
      const matches = repos.filter((ref) => ref.name.toLowerCase().replace(/[^a-z0-9]/g, '') === slug);
      if (matches.length > 0) repos = [...matches, ...repos.filter((ref) => !matches.includes(ref))];
    }
    if (!title) {
      const slugName = dir.split('/').pop() ?? '未命名文章';
      title = slugName;
    }
    return { title, mainPath: mainPath || ordered[0] || '', repos };
  }

  async fetchExplainerPublishedAt(dir: string): Promise<number | null> {
    const url = `${this.githubApiBase}/repos/HelloGitHub-Team/Article/commits?path=${encodeURIComponent(dir)}&per_page=100`;
    const result = await this.request(url, { headers: { Accept: 'application/vnd.github+json', ...this.githubHeaders('application/vnd.github+json') }, notFoundNull: true });
    if (!result || result.status === 304) return null;
    try {
      const commits = JSON.parse(result.text) as Record<string, unknown>[];
      if (!Array.isArray(commits) || commits.length === 0) return null;
      let earliest: number | null = null;
      for (const commit of commits) {
        const info = commit?.commit as Record<string, unknown> | undefined;
        const author = info?.author as Record<string, unknown> | undefined;
        const committer = info?.committer as Record<string, unknown> | undefined;
        const date = msFromIso(typeof author?.date === 'string' ? author.date : typeof committer?.date === 'string' ? committer.date : null);
        if (date !== null && (earliest === null || date < earliest)) earliest = date;
      }
      return earliest;
    } catch {
      return null;
    }
  }
}

function extractFromAddressLines(markdown: string): GitHubRepoRef[] {
  const out: GitHubRepoRef[] = [];
  const push = (ref: GitHubRepoRef | null) => {
    if (!ref) return;
    if (!out.some((existing) => existing.fullNameLower === ref.fullNameLower)) out.push(ref);
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (!PREFERRED_LINE_RE.test(line)) continue;
    for (const match of line.matchAll(REPO_URL_RE)) push(normalizeGitHubRepo(match[1]!, match[2]!));
  }
  return out;
}

export function buildExplainerDirs(tree: ExplainerTreeEntry[], catalog: { title: string; path: string }[]): Promise<ExplainerDirInput[]> {
  const byDir = new Map<string, { path: string; sha: string }[]>();
  for (const entry of tree) {
    if (entry.type && entry.type !== 'blob') continue;
    if (!entry.path.startsWith('contents/') || !entry.path.toLowerCase().endsWith('.md')) continue;
    const parts = entry.path.split('/');
    if (parts.length < 3) continue;
    const dir = parts.slice(0, 3).join('/');
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir)!.push({ path: entry.path, sha: entry.sha });
  }
  const titleByDir = new Map<string, { title: string; path: string }>();
  for (const item of catalog) {
    const parts = item.path.split('/');
    if (parts.length < 3) continue;
    const dir = parts.slice(0, 3).join('/');
    if (!titleByDir.has(dir)) titleByDir.set(dir, { title: item.title, path: item.path });
  }
  return Promise.all(
    [...byDir.entries()].map(async ([dir, files]) => {
      files.sort((a, b) => a.path.localeCompare(b.path));
      const rev = await sha256Hex(files.map((file) => `${file.path}:${file.sha}`).join('|'));
      const catalogEntry = titleByDir.get(dir);
      return {
        dir,
        files,
        rev,
        catalogTitle: catalogEntry?.title ?? null,
        catalogPath: catalogEntry?.path ?? null,
      };
    }),
  );
}

export function parseExplainerCatalog(readme: string): { title: string; path: string }[] {
  const out: { title: string; path: string }[] = [];
  for (const match of readme.matchAll(/\[([^\]]+)\]\((contents\/[^)]+\.md)\)/g)) {
    const title = match[1]!.trim();
    const path = match[2]!.trim();
    if (title && path) out.push({ title, path });
  }
  return out;
}
