import type { GitHubContributor, GitHubRelease, GitHubRepo, SearchResultItem } from '../../domain/src/types.ts';
import { parseRateLimitHeaders, quotaUpdateFromHeaders } from '../../engine-core/src/quota.ts';
import type { QuotaState } from '../../engine-core/src/quota.ts';

export class GitHubError extends Error {
  status: number;
  retryAfterMs: number | null;
  rateLimited: boolean;
  constructor(message: string, status: number, options: { retryAfterMs?: number | null; rateLimited?: boolean } = {}) {
    super(message);
    this.status = status;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.rateLimited = options.rateLimited ?? false;
  }
}

export type GitHubResource = 'github_core' | 'github_search';

export interface GitHubEtagEntry {
  etag: string;
  bodyJson: string;
}

export interface GitHubEtagStore {
  get(key: string): Promise<GitHubEtagEntry | null>;
  put(key: string, etag: string, bodyJson: string, ttlMs: number): Promise<void>;
}

export interface GitHubPublicEvent {
  id: string;
  type: string;
  repo?: { id?: number; name?: string };
  created_at?: string;
}

export interface GitHubClientOptions {
  token?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  apiBase?: string;
  webBase?: string;
  userAgent?: string;
  onQuota?: (resource: GitHubResource, headers: Headers, status: number) => Promise<void> | void;
  onRequest?: (resource: GitHubResource, status: number, url: string) => Promise<void> | void;
  etagStore?: GitHubEtagStore;
  etagTtlMs?: number;
}

export interface ReadmePayload {
  path: string | null;
  sha: string | null;
  text: string;
  bytes: number;
}

export interface ContributorsPayload {
  count: number;
  top: GitHubContributor[];
}

export interface ImageProbeResult {
  ok: boolean;
  status: number;
  mime: string | null;
  bytes: number | null;
  reason?: string;
}

interface GitHubContentFile {
  path?: string;
  sha?: string;
  content?: string;
  encoding?: string;
  size?: number;
  type?: string;
}

export interface GitHubContentEntry {
  name?: string;
  path?: string;
  type?: string;
}

export interface GitHubTreeEntry {
  path?: string;
  type?: string;
}

export interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  url?: string;
  size?: number;
  digest?: string | null;
  content_type?: string;
}

export interface GitHubReleaseDetail extends GitHubRelease {
  assets?: GitHubReleaseAsset[];
  draft?: boolean;
  prerelease?: boolean;
}

function decodeContentFile(data: GitHubContentFile | null): ReadmePayload | null {
  if (!data || data.type === 'dir') return null;
  let text = '';
  if (data.content) {
    const encoded = data.content.replace(/\s+/g, '');
    if (data.encoding === 'base64' || !data.encoding) {
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } else {
      text = data.content;
    }
  }
  return { path: data.path ?? null, sha: data.sha ?? null, text, bytes: data.size ?? new TextEncoder().encode(text).length };
}

export class GitHubClient {
  readonly token: string | null;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
  readonly apiBase: string;
  readonly webBase: string;
  readonly userAgent: string;
  readonly onQuota: GitHubClientOptions['onQuota'];
  readonly onRequest: GitHubClientOptions['onRequest'];
  readonly etagStore: GitHubEtagStore | null;
  readonly etagTtlMs: number;
  requestCount = 0;

  constructor(options: GitHubClientOptions = {}) {
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.apiBase = options.apiBase ?? 'https://api.github.com';
    this.webBase = options.webBase ?? 'https://github.com';
    this.userAgent = options.userAgent ?? 'GitNote/0.1 (+https://github.com/gitnote)';
    this.onQuota = options.onQuota;
    this.onRequest = options.onRequest;
    this.etagStore = options.etagStore ?? null;
    this.etagTtlMs = options.etagTtlMs ?? 300_000;
  }

  private headers(accept: string, extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': this.userAgent,
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async rawFetch(url: string, init: RequestInit & { resource?: GitHubResource; timeoutMs?: number } = {}): Promise<Response> {
    this.requestCount++;
    const timeoutMs = init.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const { timeoutMs: _timeoutMs, resource: _resource, ...fetchInit } = init;
    try {
      const response = await this.fetchImpl(url, { ...fetchInit, signal: controller.signal });
      if (init.resource && this.onQuota) await this.onQuota(init.resource, response.headers, response.status);
      if (init.resource && this.onRequest) await this.onRequest(init.resource, response.status, url);
      return response;
    } catch (error) {
      if (init.resource && this.onRequest) await this.onRequest(init.resource, 0, url);
      const message = error instanceof Error && error.name === 'AbortError' ? `GitHub request timed out after ${timeoutMs}ms` : `GitHub request failed: ${error instanceof Error ? error.message : String(error)}`;
      throw new GitHubError(message, 0, { rateLimited: false });
    } finally {
      clearTimeout(timer);
    }
  }

  private etagEligible(url: string): boolean {
    if (!this.etagStore) return false;
    try {
      const parsed = new URL(url);
      return /^\/repos\/[^/]+\/[^/]+$/.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  private async apiRequest<T>(path: string, resource: GitHubResource, options: { absolute?: boolean; accept?: string } = {}): Promise<{ data: T; headers: Headers; status: number }> {
    const url = options.absolute ? path : `${this.apiBase}${path}`;
    let cached: GitHubEtagEntry | null = null;
    if (resource === 'github_core' && this.etagEligible(url)) {
      try {
        cached = await this.etagStore!.get(url);
      } catch {
        cached = null;
      }
    }
    const headers = this.headers(options.accept ?? 'application/vnd.github+json', cached ? { 'If-None-Match': cached.etag } : {});
    const response = await this.rawFetch(url, { method: 'GET', headers, resource });
    if (response.status === 304 && cached) {
      try {
        return { data: JSON.parse(cached.bodyJson) as T, headers: response.headers, status: 304 };
      } catch {
        // fall through and report as a normal HTTP error
      }
    }
    if (!response.ok) {
      const info = parseRateLimitHeaders(response.headers);
      const rateLimited = (response.status === 403 || response.status === 429) && (info.remaining === 0 || info.retryAfterSec !== null || response.status === 429);
      const retryAfterMs = info.retryAfterSec ? info.retryAfterSec * 1000 : info.resetAt ? Math.max(0, info.resetAt - Date.now()) : null;
      let detail = '';
      try {
        const body = (await response.json()) as { message?: string };
        detail = body?.message ? `: ${body.message}` : '';
      } catch {
        // ignore non-JSON error bodies
      }
      throw new GitHubError(`GitHub API ${response.status}${detail}`, rateLimited ? 429 : response.status, { rateLimited, retryAfterMs });
    }
    if (response.status === 204) return { data: null as T, headers: response.headers, status: 204 };
    const text = await response.text();
    const data = JSON.parse(text) as T;
    const etag = response.headers.get('etag');
    if (etag && resource === 'github_core' && this.etagEligible(url)) {
      try {
        await this.etagStore!.put(url, etag, text, this.etagTtlMs);
      } catch {
        // conditional cache is best-effort
      }
    }
    return { data, headers: response.headers, status: response.status };
  }

  async searchRepositories(query: string, options: { perPage?: number; sort?: 'stars' | 'updated' | 'best-match'; page?: number } = {}): Promise<SearchResultItem[]> {
    const perPage = Math.max(1, Math.min(options.perPage ?? 30, 50));
    const sort = options.sort ?? 'stars';
    const search = new URLSearchParams({ q: query, per_page: String(perPage), page: String((options.page ?? 0) + 1) });
    if (sort !== 'best-match') {
      search.set('sort', sort);
      search.set('order', 'desc');
    }
    const result = await this.apiRequest<{ items?: SearchResultItem[] }>(`/search/repositories?${search.toString()}`, 'github_search');
    return Array.isArray(result.data?.items) ? result.data.items : [];
  }

  async getRepo(owner: string, name: string): Promise<GitHubRepo> {
    const result = await this.apiRequest<GitHubRepo>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, 'github_core');
    return result.data;
  }

  async getReadme(owner: string, name: string): Promise<ReadmePayload | null> {
    let result: { data: GitHubContentFile | null };
    try {
      result = await this.apiRequest<GitHubContentFile | null>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/readme`, 'github_core');
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
    return decodeContentFile(result.data);
  }

  async listRootContents(owner: string, name: string, ref?: string | null): Promise<GitHubContentEntry[]> {
    const search = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    try {
      const result = await this.apiRequest<GitHubContentEntry[] | GitHubContentEntry>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents${search}`, 'github_core');
      return Array.isArray(result.data) ? result.data : [];
    } catch (error) {
      if (error instanceof GitHubError && !error.rateLimited && (error.status === 404 || error.status === 403)) return [];
      throw error;
    }
  }

  async listTree(owner: string, name: string, ref?: string | null): Promise<GitHubTreeEntry[]> {
    const encodedRef = (ref || 'main').split('/').map((part) => encodeURIComponent(part)).join('/');
    try {
      const result = await this.apiRequest<{ tree?: GitHubTreeEntry[] }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/trees/${encodedRef}?recursive=1`,
        'github_core',
      );
      const entries = result.data?.tree;
      return Array.isArray(entries) ? entries.filter((entry) => entry && (entry.type === 'blob' || !entry.type) && typeof entry.path === 'string') : [];
    } catch (error) {
      if (error instanceof GitHubError && !error.rateLimited && (error.status === 404 || error.status === 403 || error.status === 409)) return [];
      throw error;
    }
  }

  async getFile(owner: string, name: string, path: string, ref?: string | null): Promise<ReadmePayload | null> {
    const encodedPath = path.split('/').map((part) => encodeURIComponent(part)).join('/');
    const search = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    try {
      const result = await this.apiRequest<GitHubContentFile | null>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encodedPath}${search}`, 'github_core');
      return decodeContentFile(result.data);
    } catch (error) {
      if (error instanceof GitHubError && !error.rateLimited && (error.status === 404 || error.status === 403)) return null;
      throw error;
    }
  }

  async getReleases(owner: string, name: string, perPage = 10): Promise<GitHubRelease[]> {
    try {
      const result = await this.apiRequest<GitHubRelease[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=${Math.max(1, Math.min(perPage, 30))}`, 'github_core');
      return Array.isArray(result.data) ? result.data : [];
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return [];
      throw error;
    }
  }

  async getLatestRelease(owner: string, name: string): Promise<GitHubReleaseDetail | null> {
    try {
      const result = await this.apiRequest<GitHubReleaseDetail>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/latest`, 'github_core');
      return result.data ?? null;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  }

  async getReleaseAssetText(assetUrl: string): Promise<string | null> {
    if (!/^https:\/\//i.test(assetUrl)) return null;
    const response = await this.rawFetch(assetUrl, {
      method: 'GET',
      headers: this.headers('application/octet-stream'),
      timeoutMs: 15_000,
    });
    if (!response.ok) return null;
    const text = await response.text();
    return text.length > 200_000 ? null : text;
  }

  async openReleaseAsset(assetUrl: string): Promise<Response | null> {
    if (!/^https:\/\//i.test(assetUrl)) return null;
    const response = await this.rawFetch(assetUrl, {
      method: 'GET',
      headers: this.headers('application/octet-stream'),
      timeoutMs: 30_000,
    });
    return response.ok ? response : null;
  }

  async getContributors(owner: string, name: string): Promise<ContributorsPayload> {
    try {
      const result = await this.apiRequest<GitHubContributor[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contributors?per_page=100&anon=1`, 'github_core');
      const list = Array.isArray(result.data) ? result.data : [];
      let count = list.length;
      const link = result.headers.get('link');
      const lastMatch = link ? /[?&]page=(\d+)>;\s*rel="last"/.exec(link) : null;
      if (lastMatch) count = Number(lastMatch[1]) * 100;
      const top = list
        .filter((item) => typeof item.login === 'string')
        .slice(0, 5)
        .map((item) => ({ login: item.login, contributions: Number(item.contributions ?? 0), avatar_url: item.avatar_url }));
      return { count, top };
    } catch (error) {
      if (error instanceof GitHubError && error.status === 204) return { count: 0, top: [] };
      if (error instanceof GitHubError && error.status === 404) return { count: 0, top: [] };
      throw error;
    }
  }

  async fetchTrendingHtml(since: 'daily' | 'weekly' | 'monthly' = 'daily', language?: string | null): Promise<string> {
    const search = new URLSearchParams({ since });
    if (language) search.set('language', language);
    const response = await this.rawFetch(`${this.webBase}/trending?${search.toString()}`, {
      method: 'GET',
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': this.userAgent },
    });
    if (!response.ok) throw new GitHubError(`GitHub trending page ${response.status}`, response.status >= 500 ? 503 : response.status);
    return response.text();
  }

  async listPublicEvents(perPage = 30, page = 0): Promise<GitHubPublicEvent[]> {
    const search = new URLSearchParams({ per_page: String(Math.max(1, Math.min(perPage, 100))), page: String(Math.max(0, page) + 1) });
    const result = await this.apiRequest<GitHubPublicEvent[]>(`/events?${search.toString()}`, 'github_core');
    return Array.isArray(result.data) ? result.data : [];
  }

  async listUserRepos(owner: string, perPage = 10): Promise<GitHubRepo[]> {
    const search = new URLSearchParams({ per_page: String(Math.max(1, Math.min(perPage, 30))), sort: 'updated', direction: 'desc', type: 'owner' });
    try {
      const result = await this.apiRequest<GitHubRepo[]>(`/users/${encodeURIComponent(owner)}/repos?${search.toString()}`, 'github_core');
      return Array.isArray(result.data) ? result.data : [];
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return [];
      throw error;
    }
  }

  async getRepoOgImage(owner: string, name: string): Promise<string | null> {
    try {
      const response = await this.rawFetch(`${this.webBase}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
        method: 'GET',
        headers: { Accept: 'text/html', 'User-Agent': this.userAgent },
      });
      if (!response.ok) return null;
      const reader = response.body?.getReader();
      let html = '';
      if (reader) {
        const decoder = new TextDecoder();
        let total = 0;
        while (total < 300_000) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          html += decoder.decode(value, { stream: true });
          if (/<meta[^>]+og:image/i.test(html)) break;
        }
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
      } else {
        html = await response.text();
      }
      const match = /<meta[^>]+(?:property|name)=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(html) ?? /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:image["']/i.exec(html);
      if (!match) return null;
      const raw = match[1]!.replace(/&amp;/g, '&');
      try {
        const url = new URL(raw, this.webBase);
        if (url.protocol !== 'https:') return null;
        return url.toString();
      } catch {
        return null;
      }
    } catch {
      return null;
    }
  }

  async probeImage(url: string): Promise<ImageProbeResult> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 10_000));
      try {
        const response = await this.fetchImpl(url, {
          method: 'GET',
          headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5', 'User-Agent': this.userAgent, Range: 'bytes=0-2047' },
          redirect: 'follow',
          signal: controller.signal,
        });
        const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        const contentRange = response.headers.get('content-range');
        const lengthHeader = response.headers.get('content-length');
        let bytes: number | null = null;
        if (contentRange) {
          const total = /\/(\d+)$/.exec(contentRange);
          if (total) bytes = Number(total[1]);
        } else if (lengthHeader && Number.isFinite(Number(lengthHeader))) {
          bytes = Number(lengthHeader);
        }
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        if (!response.ok) return { ok: false, status: response.status, mime, bytes, reason: 'http_status' };
        if (!mime.startsWith('image/')) return { ok: false, status: response.status, mime, bytes, reason: 'not_image' };
        if (mime === 'image/svg+xml') return { ok: false, status: response.status, mime, bytes, reason: 'svg' };
        if (bytes !== null && bytes < 4096) return { ok: false, status: response.status, mime, bytes, reason: 'too_small' };
        return { ok: true, status: response.status, mime, bytes };
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      return { ok: false, status: 0, mime: null, bytes: null, reason: error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network' };
    }
  }
}

export function makeQuotaPersister(save: (resource: string, patch: Partial<QuotaState>) => Promise<void>, get: (resource: string) => Promise<QuotaState | null>, now: () => number = Date.now): GitHubClientOptions['onQuota'] {
  return async (resource, headers, status) => {
    const current = await get(resource);
    const patch = quotaUpdateFromHeaders(resource, headers, status, now(), current);
    await save(resource, patch);
  };
}
