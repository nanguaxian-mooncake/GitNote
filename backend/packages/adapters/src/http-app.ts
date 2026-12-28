import type { Db } from './db.ts';
import { CATEGORIES, CATEGORY_BY_SLUG, SCORING_CONFIG_V1 } from '../../domain/src/config.ts';
import { sha256Hex, ulid } from '../../domain/src/id.ts';
import { isoFromMs, nowMs } from '../../domain/src/time.ts';
import { buildGeneratedCoverSvg, GENERATED_COVER_ASPECT, GENERATED_COVER_HEIGHT, GENERATED_COVER_WIDTH } from '../../engine-core/src/images.ts';
import {
  ApiError,
  anonymousAuth,
  authenticate,
  browseCards,
  createCollection,
  deleteAccount,
  deleteCollection,
  getCoverSeed,
  getMe,
  getPreferences,
  getRepoDetail,
  getRepoReadme,
  getRepoReleases,
  getRepoSimilar,
  getRepoStats,
  importFallbackRepo,
  listBookmarks,
  listCategories,
  listCollections,
  listFeedCards,
  listFollows,
  listTopics,
  patchMe,
  recordImpressions,
  recordInteractions,
  removeBookmark,
  searchCards,
  setBookmarks,
  setFollow,
  setLike,
  updateCollection,
  updatePreferences,
} from './api-store.ts';
import type { AuthContext, GitHubFallbackClient } from './api-store.ts';
import { GitHubClient } from './github.ts';
import { createAiProviders } from './ai.ts';
import type { AiProvider } from './ai.ts';
import { publicAndroidUpdate, resolveAndroidUpdate } from './app-update.ts';
import type { AppUpdateSource, ResolvedAndroidUpdate } from './app-update.ts';
import {
  approveContent,
  claimTask,
  completeTask,
  enqueueDiscoveryTasks,
  enqueueManualRepo,
  enqueueTask,
  failTask,
  getContentById,
  getDailyMetrics,
  getRepositoryById,
  getRepositoryByFullName,
  getTask,
  listReviewQueue,
  listTasks,
  rejectContent,
  takedownRepository,
} from './storage.ts';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_LIMIT = 50;
const GITHUB_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export interface ApiEnv {
  APP_ENV?: string;
  ENGINE_SECRET?: string;
  GITHUB_TOKEN?: string;
  GITHUB_SEARCH_FALLBACK?: string;
  GITHUB_SEARCH_CACHE_TTL_SECONDS?: string | number;
  GITHUB_SEARCH_TIMEOUT_MS?: string | number;
  AI?: { run: (model: string, inputs: Record<string, unknown>) => Promise<unknown> };
  WORKERS_AI_MODEL?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  DEEPSEEK_BASE_URL?: string;
  AI_PROVIDER?: string;
  README_TRANSLATE_ENABLED?: string | boolean;
  README_TRANSLATE_DAILY_LIMIT?: string | number;
  README_TRANSLATE_MAX_CHARS?: string | number;
  README_TRANSLATE_CHUNKS?: string | number;
  translator?: AiProvider | null;
  dailyLimit?: number;
  maxChars?: number;
  maxChunks?: number;
  appUpdate?: AppUpdateSource;
  APP_UPDATE_REPO?: string;
  APP_UPDATE_CACHE_SECONDS?: string | number;
  fetchImpl?: typeof fetch;
  github?: GitHubFallbackClient;
  now?: () => number;
}

export interface ApiHandlerOptions {
  db: Db;
  env?: ApiEnv;
}

type JsonValue = Record<string, unknown> | unknown[] | null;

interface ResponseOptions {
  status?: number;
  cacheControl?: string;
  headers?: Record<string, string>;
}

function textResponse(body: string, init: ResponseInit): Response {
  return new Response(body, init);
}

function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  const target = etag.replace(/^W\//, '');
  return header.split(',').some((part) => part.trim().replace(/^W\//, '') === target || part.trim() === '*');
}

export function createApiHandler(options: ApiHandlerOptions): (request: Request) => Promise<Response> {
  const { db } = options;
  const env = options.env ?? {};
  const nowFn = env.now ?? nowMs;
  const fallbackDisabled = env.GITHUB_SEARCH_FALLBACK === '0' || env.GITHUB_SEARCH_FALLBACK === 'false';
  const fallbackTimeoutRaw = Number(env.GITHUB_SEARCH_TIMEOUT_MS ?? 6000);
  const fallbackTimeoutMs = Number.isFinite(fallbackTimeoutRaw) && fallbackTimeoutRaw > 0 ? Math.min(fallbackTimeoutRaw, 15_000) : 6000;
  const fallbackCacheTtlRaw = Number(env.GITHUB_SEARCH_CACHE_TTL_SECONDS ?? 600);
  const fallbackCacheTtlMs = Number.isFinite(fallbackCacheTtlRaw) && fallbackCacheTtlRaw > 0 ? Math.max(30_000, Math.min(fallbackCacheTtlRaw * 1000, 3_600_000)) : 600_000;
  const githubFallback: GitHubFallbackClient | null = fallbackDisabled
    ? null
    : env.github ?? (env.GITHUB_TOKEN ? new GitHubClient({ token: env.GITHUB_TOKEN, timeoutMs: fallbackTimeoutMs }) : null);
  const translateDisabled = env.README_TRANSLATE_ENABLED === false || env.README_TRANSLATE_ENABLED === '0' || env.README_TRANSLATE_ENABLED === 'false';
  const translationTranslator: AiProvider | null =
    env.translator !== undefined
      ? env.translator
      : translateDisabled
        ? null
        : createAiProviders({
            AI: env.AI,
            WORKERS_AI_MODEL: env.WORKERS_AI_MODEL,
            DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY,
            DEEPSEEK_MODEL: env.DEEPSEEK_MODEL,
            DEEPSEEK_BASE_URL: env.DEEPSEEK_BASE_URL,
            AI_PROVIDER: env.AI_PROVIDER,
            fetchImpl: env.fetchImpl,
            now: nowFn,
          }).translators[0] ?? null;
  const readmeDailyLimit = Number(env.dailyLimit ?? env.README_TRANSLATE_DAILY_LIMIT ?? 60);
  const readmeMaxChars = Number(env.maxChars ?? env.README_TRANSLATE_MAX_CHARS ?? 3600);
  const readmeMaxChunks = Number(env.maxChunks ?? env.README_TRANSLATE_CHUNKS ?? 8);
  const appUpdateTtlRaw = Number(env.APP_UPDATE_CACHE_SECONDS ?? 300);
  const appUpdateTtlMs = Number.isFinite(appUpdateTtlRaw) && appUpdateTtlRaw > 0
    ? Math.max(15_000, Math.min(appUpdateTtlRaw * 1000, 3_600_000))
    : 300_000;
  const appUpdateRepo = (env.APP_UPDATE_REPO ?? 'wzhdgithub/GitNote').trim();
  const appUpdateSource: AppUpdateSource | null = (() => {
    if (env.appUpdate) return env.appUpdate;
    const parts = appUpdateRepo.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [owner, name] = parts as [string, string];
    const client = new GitHubClient({ token: env.GITHUB_TOKEN ?? null, timeoutMs: fallbackTimeoutMs });
    return {
      getLatestRelease: () => client.getLatestRelease(owner, name),
      getReleaseAssetText: (assetUrl) => client.getReleaseAssetText(assetUrl),
      openReleaseAsset: (assetUrl) => client.openReleaseAsset(assetUrl),
    };
  })();
  let appUpdateCache: { at: number; value: ResolvedAndroidUpdate | null } | null = null;

  async function getResolvedAndroidUpdate(): Promise<ResolvedAndroidUpdate | null> {
    if (!appUpdateSource) return null;
    if (appUpdateCache && nowFn() - appUpdateCache.at < appUpdateTtlMs) return appUpdateCache.value;
    const value = await resolveAndroidUpdate(appUpdateSource);
    appUpdateCache = value ? { at: nowFn(), value } : null;
    return value;
  }

  function makeRequestId(): string {
    return `req_${ulid(nowFn())}`;
  }

  function jsonResponse(data: JsonValue, meta: Record<string, unknown>, requestId: string, responseOptions: ResponseOptions = {}): Response {
    const status = responseOptions.status ?? 200;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': requestId,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...(responseOptions.headers ?? {}),
    };
    if (responseOptions.cacheControl) headers['Cache-Control'] = responseOptions.cacheControl;
    const body = JSON.stringify({ data, meta: { ...meta, request_id: requestId } });
    return textResponse(body, { status, headers });
  }

  async function cachedJson(
    request: Request,
    data: JsonValue,
    meta: Record<string, unknown>,
    requestId: string,
    cacheControl: string,
    cacheable: boolean,
  ): Promise<Response> {
    if (!cacheable) return jsonResponse(data, meta, requestId, { cacheControl: 'private, no-store' });
    const etag = `"${(await sha256Hex(JSON.stringify({ data, meta }))).slice(0, 32)}"`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': requestId,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': cacheControl,
      ETag: etag,
    };
    if (matchesEtag(request.headers.get('if-none-match'), etag)) {
      return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': cacheControl, 'X-Request-Id': requestId } });
    }
    const body = JSON.stringify({ data, meta: { ...meta, request_id: requestId } });
    return textResponse(body, { status: 200, headers });
  }

  function errorResponse(error: unknown, requestId: string): Response {
    let apiError: ApiError;
    if (error instanceof ApiError) {
      apiError = error;
    } else {
      apiError = new ApiError('INTERNAL', '服务内部错误，请稍后重试', 500);
      console.error(`[${requestId}] unhandled error:`, error instanceof Error ? error.stack ?? error.message : String(error));
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': requestId,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    if (apiError.retryAfter) headers['Retry-After'] = String(apiError.retryAfter);
    const body = JSON.stringify({
      error: {
        code: apiError.code,
        message: apiError.message,
        ...(apiError.retryAfter ? { retry_after: apiError.retryAfter } : {}),
        request_id: requestId,
        ...(apiError.details ? { details: apiError.details } : {}),
      },
    });
    return textResponse(body, { status: apiError.status, headers });
  }

  async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
    const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('application/json')) {
      throw new ApiError('INVALID_REQUEST', 'Content-Type 必须为 application/json', 400);
    }
    const lengthHeader = request.headers.get('content-length');
    if (lengthHeader && Number(lengthHeader) > MAX_BODY_BYTES) {
      throw new ApiError('INVALID_REQUEST', '请求体不能超过 64KB', 400);
    }
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > MAX_BODY_BYTES) throw new ApiError('INVALID_REQUEST', '请求体不能超过 64KB', 400);
    if (buffer.byteLength === 0) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      throw new ApiError('INVALID_REQUEST', '请求体不是合法的 JSON', 400);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ApiError('INVALID_REQUEST', '请求体必须为 JSON 对象', 400);
    return parsed as Record<string, unknown>;
  }

  async function optionalAuth(request: Request, now: number): Promise<AuthContext | null> {
    const header = request.headers.get('authorization');
    if (!header) return null;
    const context = await authenticate(db, header, now);
    if (!context) throw new ApiError('UNAUTHENTICATED', '登录状态已失效，请重新匿名登录', 401);
    return context;
  }

  async function requireAuth(request: Request, now: number): Promise<AuthContext> {
    const context = await optionalAuth(request, now);
    if (!context) throw new ApiError('UNAUTHENTICATED', '请先完成匿名登录', 401);
    return context;
  }

  function requireInternal(request: Request): void {
    const secret = env.ENGINE_SECRET;
    if (!secret) throw new ApiError('FORBIDDEN', '内部接口未启用（未配置 ENGINE_SECRET）', 403);
    const header = request.headers.get('authorization') ?? '';
    const token = header.replace(/^Bearer\s+/i, '').trim();
    if (token.length === 0 || token.length !== secret.length || token !== secret) {
      throw new ApiError('FORBIDDEN', '无权访问内部接口', 403);
    }
  }

  function intParam(url: URL, name: string, options: { min?: number; max?: number } = {}): number | null {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === '') return null;
    if (!/^-?\d+$/.test(raw)) throw new ApiError('INVALID_REQUEST', `参数 ${name} 必须为整数`, 400);
    const value = Number(raw);
    if (options.min !== undefined && value < options.min) throw new ApiError('INVALID_REQUEST', `参数 ${name} 不能小于 ${options.min}`, 400);
    if (options.max !== undefined && value > options.max) throw new ApiError('INVALID_REQUEST', `参数 ${name} 不能大于 ${options.max}`, 400);
    return value;
  }

  function limitParam(url: URL): number {
    const value = intParam(url, 'limit', { min: 1, max: MAX_LIMIT });
    return value ?? 20;
  }

  async function handleRequest(request: Request): Promise<Response> {
    const requestId = makeRequestId();
    const now = nowFn();
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    let segments: string[];
    try {
      segments = url.pathname.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment));
    } catch {
      return errorResponse(new ApiError('INVALID_REQUEST', 'URL 编码无效', 400), requestId);
    }
    const path = `/${segments.join('/')}`;
    const isInternal = segments[0] === 'internal';

    try {
      // ---- health & config ----
      if (path === '/v1/health' && method === 'GET') {
        await db.prepare('SELECT 1 AS ok').first();
        return jsonResponse(
          { status: 'ok', version: '0.1.0', env: env.APP_ENV ?? 'local', time: isoFromMs(now), db: 'ok' },
          {},
          requestId,
          { cacheControl: 'no-store' },
        );
      }
      if (path === '/v1/config' && method === 'GET') {
        return cachedJson(
          request,
          {
            api_version: 'v1',
            min_app_version: '0.1.0',
            feed: { default_limit: 20, max_limit: MAX_LIMIT, channels: ['recommend', 'hot', 'new'] },
            default_weights: { interest: 0.5, popularity: 0.3, discovery: 0.2 },
            features: { anonymous_auth: true, bookmarks: true, interactions: true, reports: false, personalization: 'rules_v1' },
            cover: { width: GENERATED_COVER_WIDTH, height: GENERATED_COVER_HEIGHT, aspect_ratio: GENERATED_COVER_ASPECT, generated_svg_url: '/v1/covers/{repo_id}.svg' },
            scoring_version: SCORING_CONFIG_V1.version,
            categories: CATEGORIES.map((category) => ({ slug: category.slug, name_zh: category.nameZh, color: category.color, sort_order: category.sortOrder })),
          },
          {},
          requestId,
          'public, max-age=300',
          true,
        );
      }

      // ---- android app update ----
      if (path === '/v1/app/version' && method === 'GET') {
        let update: ResolvedAndroidUpdate | null;
        try {
          update = await getResolvedAndroidUpdate();
        } catch (error) {
          console.error(`[${requestId}] app update resolve failed:`, error instanceof Error ? error.message : String(error));
          throw new ApiError('UPSTREAM', '检查更新服务暂时不可用，请稍后重试', 503);
        }
        if (!update) throw new ApiError('NOT_FOUND', '暂未发布可用更新', 404);
        return cachedJson(request, publicAndroidUpdate(update), {}, requestId, 'public, max-age=300', true);
      }
      if (path === '/v1/app/download' && method === 'GET') {
        let update: ResolvedAndroidUpdate | null;
        try {
          update = await getResolvedAndroidUpdate();
        } catch (error) {
          console.error(`[${requestId}] app download resolve failed:`, error instanceof Error ? error.message : String(error));
          throw new ApiError('UPSTREAM', '安装包暂时无法下载，请稍后重试', 503);
        }
        if (!update) throw new ApiError('NOT_FOUND', '暂未发布可用更新', 404);
        const requestedVersion = intParam(url, 'version_code', { min: 1 });
        if (requestedVersion !== null && requestedVersion !== update.latest_version_code) {
          throw new ApiError('NOT_FOUND', '该版本安装包已不可用，请重新检查更新', 404);
        }
        if (!appUpdateSource) throw new ApiError('NOT_FOUND', '暂未发布可用更新', 404);
        let assetResponse: Response | null;
        try {
          assetResponse = await appUpdateSource.openReleaseAsset(update.asset_fetch_url);
        } catch (error) {
          console.error(`[${requestId}] app download upstream failed:`, error instanceof Error ? error.message : String(error));
          throw new ApiError('UPSTREAM', '安装包暂时无法下载，请稍后重试', 503);
        }
        if (!assetResponse?.body) throw new ApiError('UPSTREAM', '安装包暂时无法下载，请稍后重试', 503);
        const upstreamLength = Number(assetResponse.headers.get('content-length') ?? '');
        if (Number.isFinite(upstreamLength) && upstreamLength > 0 && upstreamLength !== update.apk_size) {
          try {
            await assetResponse.body.cancel();
          } catch {
            // ignore stream cancel errors
          }
          throw new ApiError('UPSTREAM', '安装包大小校验失败，请稍后重试', 502);
        }
        const safeName = update.latest_version_name.replace(/[^A-Za-z0-9._-]/g, '_');
        return new Response(assetResponse.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Length': String(update.apk_size),
            'Content-Disposition': `attachment; filename="GitNote-${safeName}.apk"`,
            'Cache-Control': 'public, max-age=300',
            'X-Request-Id': requestId,
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      // ---- auth ----
      if (path === '/v1/auth/anonymous' && method === 'POST') {
        const body = await readJsonBody(request);
        const result = await anonymousAuth(db, body, now);
        return jsonResponse(result, {}, requestId, { cacheControl: 'no-store' });
      }

      // ---- public discovery ----
      if (path === '/v1/categories' && method === 'GET') {
        const items = await listCategories(db);
        return cachedJson(request, { items }, {}, requestId, 'public, max-age=300', true);
      }
      if (path === '/v1/topics' && method === 'GET') {
        const category = url.searchParams.get('category');
        const q = url.searchParams.get('q');
        if (q && q.length > 50) throw new ApiError('INVALID_REQUEST', 'q 不能超过 50 个字符', 400);
        const limit = intParam(url, 'limit', { min: 1, max: 100 }) ?? 50;
        const items = await listTopics(db, { category: category || null, q: q || null, limit });
        return cachedJson(request, { items }, {}, requestId, 'public, max-age=300', true);
      }

      // ---- covers ----
      if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'covers' && method === 'GET') {
        const fileName = segments[2]!;
        if (!fileName.endsWith('.svg')) throw new ApiError('NOT_FOUND', '封面不存在', 404);
        const repoId = fileName.slice(0, -4);
        const seed = await getCoverSeed(db, repoId);
        if (!seed) throw new ApiError('NOT_FOUND', '封面不存在', 404);
        const categoryName = seed.category ? CATEGORY_BY_SLUG[seed.category]?.nameZh ?? seed.category : null;
        const svg = buildGeneratedCoverSvg({ repoName: seed.name, fullName: seed.fullName, language: seed.language, category: categoryName });
        const etag = `"${(await sha256Hex(svg)).slice(0, 32)}"`;
        const headers: Record<string, string> = {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
          ETag: etag,
          'X-Request-Id': requestId,
          'X-Content-Type-Options': 'nosniff',
        };
        if (matchesEtag(request.headers.get('if-none-match'), etag)) {
          return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'public, max-age=86400' } });
        }
        return textResponse(svg, { status: 200, headers });
      }

      // ---- feed & public lists ----
      if (path === '/v1/feed' && method === 'GET') {
        await requireAuth(request, now);
        const result = await listFeedCards(
          db,
          {
            channel: url.searchParams.get('channel') ?? 'recommend',
            category: url.searchParams.get('category'),
            language: url.searchParams.get('language'),
            cursor: url.searchParams.get('cursor'),
            limit: limitParam(url),
          },
          now,
        );
        return jsonResponse({ items: result.items }, { cursor: result.cursor, has_more: result.has_more }, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/repos/trending' && method === 'GET') {
        const window = url.searchParams.get('window') ?? '24h';
        if (!['24h', '7d', '30d'].includes(window)) throw new ApiError('INVALID_REQUEST', 'window 仅支持 24h/7d/30d', 400);
        const result = await listFeedCards(
          db,
          { channel: 'hot', category: url.searchParams.get('category'), language: url.searchParams.get('language'), cursor: url.searchParams.get('cursor'), limit: limitParam(url) },
          now,
        );
        return cachedJson(request, { items: result.items }, { cursor: result.cursor, has_more: result.has_more }, requestId, 'public, max-age=300', true);
      }
      if (path === '/v1/repos/new' && method === 'GET') {
        const result = await listFeedCards(
          db,
          { channel: 'new', category: url.searchParams.get('category'), language: url.searchParams.get('language'), cursor: url.searchParams.get('cursor'), limit: limitParam(url) },
          now,
        );
        return cachedJson(request, { items: result.items }, { cursor: result.cursor, has_more: result.has_more }, requestId, 'public, max-age=300', true);
      }
      if (path === '/v1/discover' && method === 'GET') {
        const minStars = intParam(url, 'min_stars', { min: 0 });
        const maxStars = intParam(url, 'max_stars', { min: 0 });
        const createdDays = intParam(url, 'created_days', { min: 0 });
        const result = await browseCards(
          db,
          {
            channel: url.searchParams.get('channel'),
            category: url.searchParams.get('category'),
            language: url.searchParams.get('language'),
            min_stars: minStars,
            max_stars: maxStars,
            created_days: createdDays,
            sort: url.searchParams.get('sort'),
            cursor: url.searchParams.get('cursor'),
            limit: limitParam(url),
          },
          now,
        );
        return cachedJson(request, { items: result.items, mode: result.mode }, { cursor: result.cursor, has_more: result.has_more }, requestId, 'public, max-age=300', true);
      }
      if (path === '/v1/search' && method === 'GET') {
        const q = url.searchParams.get('q');
        if (q && q.length > 100) throw new ApiError('INVALID_REQUEST', '搜索关键词不能超过 100 个字符', 400);
        const minStars = intParam(url, 'min_stars', { min: 0 });
        const maxStars = intParam(url, 'max_stars', { min: 0 });
        const createdDays = intParam(url, 'created_days', { min: 0 });
        const result = await searchCards(
          db,
          {
            q,
            category: url.searchParams.get('category'),
            language: url.searchParams.get('language'),
            min_stars: minStars,
            max_stars: maxStars,
            created_days: createdDays,
            sort: url.searchParams.get('sort'),
            cursor: url.searchParams.get('cursor'),
            limit: limitParam(url),
          },
          now,
          { github: githubFallback, cacheTtlMs: fallbackCacheTtlMs },
        );
        const meta: Record<string, unknown> = { cursor: result.cursor, has_more: result.has_more };
        if (result.fallback) meta.fallback = result.fallback;
        if (result.fallback_reason) meta.fallback_reason = result.fallback_reason;
        return cachedJson(request, { items: result.items, mode: result.mode }, meta, requestId, 'public, max-age=300', true);
      }

      // ---- repo detail & sub resources ----
      if (segments[0] === 'v1' && segments[1] === 'repos' && segments.length >= 4) {
        if (segments.length === 4 && (method === 'PUT' || method === 'DELETE') && (segments[3] === 'like' || segments[3] === 'follow')) {
          const auth = await requireAuth(request, now);
          const repoId = segments[2]!;
          if (segments[3] === 'like') {
            const result = await setLike(db, auth.user.id, repoId, method === 'PUT', now);
            return jsonResponse(result, {}, requestId, { cacheControl: 'no-store' });
          }
          const result = await setFollow(db, auth.user.id, repoId, method === 'PUT', now);
          return jsonResponse(result, {}, requestId, { cacheControl: 'no-store' });
        }
        const owner = segments[2]!;
        const repo = segments[3]!;
        if (method === 'GET') {
          if (segments.length === 4) {
            if (!GITHUB_NAME_RE.test(owner) || !GITHUB_NAME_RE.test(repo)) throw new ApiError('INVALID_REQUEST', '仓库名称格式错误', 400);
            const auth = await optionalAuth(request, now);
            let detail: Record<string, unknown>;
            try {
              detail = await getRepoDetail(db, owner, repo, auth, now);
            } catch (error) {
              if (error instanceof ApiError && error.code === 'NOT_FOUND' && githubFallback) {
                const imported = await importFallbackRepo(db, githubFallback, owner, repo, now);
                if (!imported) throw error;
                detail = await getRepoDetail(db, owner, repo, auth, now);
              } else {
                throw error;
              }
            }
            return cachedJson(request, detail, {}, requestId, 'public, max-age=300', auth === null);
          }
          if (segments.length === 5) {
            if (!GITHUB_NAME_RE.test(owner) || !GITHUB_NAME_RE.test(repo)) throw new ApiError('INVALID_REQUEST', '仓库名称格式错误', 400);
            const sub = segments[4]!;
            if (sub === 'readme') {
              const lang = url.searchParams.get('lang');
              const retry = url.searchParams.get('retry') === '1' || url.searchParams.get('retry') === 'true';
              const data = await getRepoReadme(db, owner, repo, now, {
                lang,
                retry,
                github: githubFallback,
                translator: translationTranslator,
                translateDisabled,
                dailyLimit: Number.isFinite(readmeDailyLimit) ? readmeDailyLimit : 60,
                maxChars: Number.isFinite(readmeMaxChars) ? readmeMaxChars : 3600,
                maxChunks: Number.isFinite(readmeMaxChunks) ? readmeMaxChunks : 8,
              });
              const display = (data.display ?? {}) as { source?: string };
              const degraded = display.source === 'original_fallback' || display.source === 'fallback_excerpt' || display.source === 'empty';
              const cacheControl = lang ? (degraded ? 'private, no-store' : 'public, max-age=120') : 'public, max-age=300';
              return cachedJson(request, data, {}, requestId, cacheControl, !degraded);
            }
            if (sub === 'releases') {
              const list = await getRepoReleases(db, owner, repo);
              return cachedJson(request, { items: list }, {}, requestId, 'public, max-age=300', true);
            }
            if (sub === 'similar') {
              const items = await getRepoSimilar(db, owner, repo, now);
              return cachedJson(request, { items }, {}, requestId, 'public, max-age=300', true);
            }
            if (sub === 'stats') {
              const items = await getRepoStats(db, owner, repo, now);
              return cachedJson(request, { items }, {}, requestId, 'public, max-age=300', true);
            }
          }
        }
      }

      // ---- me ----
      if (path === '/v1/me' && method === 'GET') {
        const auth = await requireAuth(request, now);
        return jsonResponse(await getMe(db, auth.user.id), {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/me' && method === 'PATCH') {
        const auth = await requireAuth(request, now);
        const body = await readJsonBody(request);
        const allowed = new Set(['display_name']);
        for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
        return jsonResponse(await patchMe(db, auth.user.id, body, now), {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/me' && method === 'DELETE') {
        const auth = await requireAuth(request, now);
        await deleteAccount(db, auth, now);
        return jsonResponse({ deleted: true }, {}, requestId, { cacheControl: 'no-store' });
      }
      if (path === '/v1/me/preferences' && method === 'GET') {
        const auth = await requireAuth(request, now);
        return jsonResponse(await getPreferences(db, auth.user.id), {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/me/preferences' && method === 'PUT') {
        const auth = await requireAuth(request, now);
        const body = await readJsonBody(request);
        const allowed = new Set(['weights', 'onboarding_topics', 'theme', 'glass_enabled', 'personalized', 'analytics_enabled']);
        for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
        return jsonResponse(await updatePreferences(db, auth.user.id, body, now), {}, requestId, { cacheControl: 'private, no-store' });
      }

      // ---- interaction feedback ----
      if (path === '/v1/interactions' && method === 'POST') {
        const auth = await requireAuth(request, now);
        const body = await readJsonBody(request);
        const allowed = new Set(['events']);
        for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
        const result = await recordInteractions(db, auth.user.id, body, now);
        return jsonResponse(result, {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/feed/impressions' && method === 'POST') {
        const auth = await requireAuth(request, now);
        const body = await readJsonBody(request);
        const allowed = new Set(['session_id', 'items']);
        for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
        const result = await recordImpressions(db, auth.user.id, body, now);
        return jsonResponse(result, {}, requestId, { cacheControl: 'private, no-store' });
      }

      // ---- bookmarks ----
      if (path === '/v1/bookmark-collections' && method === 'GET') {
        const auth = await requireAuth(request, now);
        return jsonResponse({ items: await listCollections(db, auth.user.id) }, {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/bookmark-collections' && method === 'POST') {
        const auth = await requireAuth(request, now);
        const body = await readJsonBody(request);
        const allowed = new Set(['name', 'icon']);
        for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
        return jsonResponse(await createCollection(db, auth.user.id, body, now), {}, requestId, { status: 201, cacheControl: 'private, no-store' });
      }
      if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'bookmark-collections' && (method === 'PATCH' || method === 'DELETE')) {
        const auth = await requireAuth(request, now);
        const id = segments[2]!;
        if (method === 'PATCH') {
          const body = await readJsonBody(request);
          const allowed = new Set(['name', 'sort_order']);
          for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
          return jsonResponse(await updateCollection(db, auth.user.id, id, body, now), {}, requestId, { cacheControl: 'private, no-store' });
        }
        await deleteCollection(db, auth.user.id, id);
        return jsonResponse({ deleted: true, id }, {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/bookmarks' && method === 'GET') {
        const auth = await requireAuth(request, now);
        const result = await listBookmarks(
          db,
          auth.user.id,
          { collectionId: url.searchParams.get('collection_id'), sort: url.searchParams.get('sort'), cursor: url.searchParams.get('cursor'), limit: limitParam(url) },
          now,
        );
        return jsonResponse({ items: result.items }, { cursor: result.cursor, has_more: result.has_more }, requestId, { cacheControl: 'private, no-store' });
      }
      if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'bookmarks' && (method === 'PUT' || method === 'DELETE')) {
        const auth = await requireAuth(request, now);
        const repoId = segments[2]!;
        if (method === 'PUT') {
          const body = await readJsonBody(request);
          const allowed = new Set(['collection_ids']);
          for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ApiError('INVALID_REQUEST', `不支持的字段: ${key}`, 400);
          return jsonResponse(await setBookmarks(db, auth.user.id, repoId, body, now), {}, requestId, { cacheControl: 'private, no-store' });
        }
        const result = await removeBookmark(db, auth.user.id, repoId, url.searchParams.get('collection_id'));
        return jsonResponse({ repo_id: repoId, ...result }, {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (path === '/v1/follows' && method === 'GET') {
        const auth = await requireAuth(request, now);
        const items = await listFollows(db, auth.user.id, now);
        return jsonResponse({ items }, {}, requestId, { cacheControl: 'private, no-store' });
      }
      if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'follows' && (method === 'PUT' || method === 'DELETE')) {
        const auth = await requireAuth(request, now);
        const result = await setFollow(db, auth.user.id, segments[2]!, method === 'PUT', now);
        return jsonResponse(result, {}, requestId, { cacheControl: 'private, no-store' });
      }

      // ---- internal ops ----
      if (isInternal) {
        requireInternal(request);
        if (path === '/internal/tasks/claim' && method === 'POST') {
          const body = await readJsonBody(request);
          const limit = Math.max(1, Math.min(Number(body.limit ?? 1) || 1, 20));
          const tasks = [];
          for (let i = 0; i < limit; i++) {
            const task = await claimTask(db, now);
            if (!task) break;
            tasks.push(task);
          }
          return jsonResponse({ tasks }, {}, requestId, { cacheControl: 'no-store' });
        }
        if (path === '/internal/tasks/complete' && method === 'POST') {
          const body = await readJsonBody(request);
          const taskId = typeof body.task_id === 'string' ? body.task_id : '';
          if (!taskId) throw new ApiError('INVALID_REQUEST', 'task_id 必填', 400);
          const task = await getTask(db, taskId);
          if (!task) throw new ApiError('NOT_FOUND', '任务不存在', 404);
          if (body.status === 'failed') {
            const outcome = await failTask(db, task, String(body.error ?? 'external_failure'), { retryable: body.retryable !== false, retryAfterMs: typeof body.retry_after_ms === 'number' ? body.retry_after_ms : undefined, now });
            return jsonResponse({ task_id: taskId, status: outcome }, {}, requestId, { cacheControl: 'no-store' });
          }
          await completeTask(db, taskId, (body.result as Record<string, unknown>) ?? {}, now);
          return jsonResponse({ task_id: taskId, status: 'succeeded' }, {}, requestId, { cacheControl: 'no-store' });
        }
        if (path === '/internal/tasks/enqueue' && method === 'POST') {
          const body = await readJsonBody(request);
          const created: unknown[] = [];
          if (typeof body.manual_repo === 'string') created.push(await enqueueManualRepo(db, body.manual_repo, Number(body.priority ?? 0) || 0, now));
          if (Array.isArray(body.manual_repos)) {
            for (const repo of body.manual_repos.slice(0, 50)) {
              if (typeof repo === 'string' && repo.includes('/')) created.push(await enqueueManualRepo(db, repo, Number(body.priority ?? 0) || 0, now));
            }
          }
          if (body.discover === true) created.push(await enqueueDiscoveryTasks(db, now));
          if (typeof body.task_type === 'string') {
            created.push(
              await enqueueTask(
                db,
                {
                  taskType: body.task_type,
                  targetType: typeof body.target_type === 'string' ? body.target_type : null,
                  targetKey: typeof body.target_key === 'string' ? body.target_key : null,
                  payload: (body.payload as Record<string, unknown>) ?? {},
                  priority: Number(body.priority ?? 0) || 0,
                  idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : null,
                },
                now,
              ),
            );
          }
          if (created.length === 0) throw new ApiError('INVALID_REQUEST', '未提供可入队的任务', 400);
          return jsonResponse({ created }, {}, requestId, { cacheControl: 'no-store' });
        }
        if (path === '/internal/content/review' && method === 'POST') {
          const body = await readJsonBody(request);
          const action = String(body.action ?? '');
          const note = typeof body.note === 'string' ? body.note.slice(0, 200) : null;
          if (action === 'approve' || action === 'reject') {
            const contentId = typeof body.content_id === 'string' ? body.content_id : '';
            if (!contentId) throw new ApiError('INVALID_REQUEST', 'content_id 必填', 400);
            if (!(await getContentById(db, contentId))) throw new ApiError('NOT_FOUND', '内容不存在', 404);
            const result = action === 'approve' ? await approveContent(db, contentId, note, now) : await rejectContent(db, contentId, note, now);
            return jsonResponse({ action, content_id: contentId, ...result }, {}, requestId, { cacheControl: 'no-store' });
          }
          if (action === 'takedown') {
            let repoId = typeof body.repo_id === 'string' ? body.repo_id : '';
            if (!repoId && typeof body.full_name === 'string') {
              const repo = await getRepositoryByFullName(db, body.full_name);
              repoId = repo?.id ?? '';
            }
            if (!repoId) throw new ApiError('INVALID_REQUEST', 'repo_id 或 full_name 必填', 400);
            const result = await takedownRepository(db, repoId, note ?? '运营下架', now);
            if (!result.ok) throw new ApiError('NOT_FOUND', '项目不存在', 404);
            return jsonResponse({ action, repo_id: repoId, ok: true }, {}, requestId, { cacheControl: 'no-store' });
          }
          throw new ApiError('INVALID_REQUEST', 'action 仅支持 approve/reject/takedown', 400);
        }
        if (path === '/internal/content/queue' && method === 'GET') {
          const status = url.searchParams.get('status') ?? 'draft';
          if (!['draft', 'approved', 'rejected', 'superseded'].includes(status)) throw new ApiError('INVALID_REQUEST', 'status 无效', 400);
          const limit = intParam(url, 'limit', { min: 1, max: 100 }) ?? 50;
          const rows = await listReviewQueue(db, status, limit);
          return jsonResponse({ items: rows }, {}, requestId, { cacheControl: 'no-store' });
        }
        if (path === '/internal/tasks' && method === 'GET') {
          const limit = intParam(url, 'limit', { min: 1, max: 200 }) ?? 50;
          const rows = await listTasks(db, url.searchParams.get('status') ?? undefined, limit);
          return jsonResponse({ items: rows }, {}, requestId, { cacheControl: 'no-store' });
        }
        if (path === '/internal/metrics/daily' && method === 'GET') {
          const day = url.searchParams.get('day') ?? new Date(now).toISOString().slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ApiError('INVALID_REQUEST', 'day 格式应为 YYYY-MM-DD', 400);
          return jsonResponse(await getDailyMetrics(db, day), { day }, requestId, { cacheControl: 'no-store' });
        }
        if (path === '/internal/repos' && method === 'GET') {
          const repoId = url.searchParams.get('repo_id');
          if (repoId) {
            const repo = await getRepositoryById(db, repoId);
            if (!repo) throw new ApiError('NOT_FOUND', '项目不存在', 404);
            return jsonResponse({ repo }, {}, requestId, { cacheControl: 'no-store' });
          }
          const rows = await db.prepare('SELECT id, full_name, stars, lifecycle, deleted_at, updated_at FROM repositories ORDER BY updated_at DESC LIMIT 50').all();
          return jsonResponse({ items: rows.results }, {}, requestId, { cacheControl: 'no-store' });
        }
      }

      throw new ApiError('NOT_FOUND', '接口不存在', 404);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  }

  return async (request: Request): Promise<Response> => handleRequest(request);
}

