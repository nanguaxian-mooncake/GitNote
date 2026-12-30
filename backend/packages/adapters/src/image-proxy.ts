export const IMAGE_PROXY_TIMEOUT_MS = 15_000;
export const IMAGE_PROXY_MAX_BYTES = 15 * 1024 * 1024;

const EXACT_HOSTS = new Set([
  'raw.githubusercontent.com',
  'github.com',
  'user-images.githubusercontent.com',
  'private-user-images.githubusercontent.com',
  'avatars.githubusercontent.com',
  'objects.githubusercontent.com',
  'media.githubusercontent.com',
  'camo.githubusercontent.com',
  'opengraph.githubassets.com',
  'github.githubassets.com',
]);

export class ImageProxyError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ImageProxyError';
    this.status = status;
    this.code = code;
  }
}

export function isAllowedImageHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (EXACT_HOSTS.has(host)) return true;
  if (host.endsWith('.githubusercontent.com')) return true;
  if (host.endsWith('.githubassets.com')) return true;
  if (/^github-production-user-asset-[a-z0-9-]+\.s3\.amazonaws\.com$/.test(host)) return true;
  return false;
}

export function validateImageProxyUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new ImageProxyError(400, 'INVALID_REQUEST', '图片地址不能为空且不能超过 2048 个字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ImageProxyError(400, 'INVALID_REQUEST', '图片地址格式无效');
  }
  if (parsed.protocol !== 'https:') {
    throw new ImageProxyError(400, 'INVALID_REQUEST', '图片代理仅支持 HTTPS 地址');
  }
  if (parsed.username || parsed.password) {
    throw new ImageProxyError(400, 'INVALID_REQUEST', '图片地址不能包含认证信息');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new ImageProxyError(400, 'INVALID_REQUEST', '图片地址端口无效');
  }
  if (!isAllowedImageHost(parsed.hostname)) {
    throw new ImageProxyError(403, 'FORBIDDEN', '仅允许代理 GitHub 图片域名');
  }
  return parsed;
}

function redirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore stream cancel failures
  }
}

export async function fetchImageForProxy(
  rawUrl: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? IMAGE_PROXY_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? IMAGE_PROXY_MAX_BYTES;
  let current = validateImageProxyUrl(rawUrl);
  for (let hop = 0; hop < 5; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,*/*;q=0.5',
          'User-Agent': 'GitNote-ImageProxy/1.0',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new ImageProxyError(504, 'UPSTREAM_TIMEOUT', '图片加载超时，请稍后重试');
      }
      throw new ImageProxyError(502, 'UPSTREAM', '图片加载失败，请稍后重试');
    }
    if (redirectStatus(response.status)) {
      const location = response.headers.get('location');
      await cancelBody(response);
      if (!location) throw new ImageProxyError(502, 'UPSTREAM', '图片源重定向无效');
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        throw new ImageProxyError(502, 'UPSTREAM', '图片源重定向无效');
      }
      current = validateImageProxyUrl(next);
      continue;
    }
    if (!response.ok) {
      await cancelBody(response);
      throw new ImageProxyError(502, 'UPSTREAM', '图片源返回错误');
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!contentType.startsWith('image/')) {
      await cancelBody(response);
      throw new ImageProxyError(502, 'UPSTREAM', '上游返回的不是图片');
    }
    const declaredLength = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await cancelBody(response);
      throw new ImageProxyError(413, 'TOO_LARGE', '图片体积过大');
    }
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxBytes) {
      throw new ImageProxyError(413, 'TOO_LARGE', '图片体积过大');
    }
    return { bytes, contentType };
  }
  throw new ImageProxyError(502, 'UPSTREAM', '图片重定向次数过多');
}
