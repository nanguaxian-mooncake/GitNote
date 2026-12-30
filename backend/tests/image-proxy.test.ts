import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { fetchImageForProxy, ImageProxyError, isAllowedImageHost, validateImageProxyUrl } from '../packages/adapters/src/image-proxy.ts';
import { FIXED_NOW, setupDb } from './helpers.ts';

test('image proxy validates hosts, scheme and credentials', () => {
  assert.equal(isAllowedImageHost('raw.githubusercontent.com'), true);
  assert.equal(isAllowedImageHost('github.com'), true);
  assert.equal(isAllowedImageHost('opengraph.githubassets.com'), true);
  assert.equal(isAllowedImageHost('private-user-images.githubusercontent.com'), true);
  assert.equal(isAllowedImageHost('example.com'), false);
  assert.equal(isAllowedImageHost('raw.githubusercontent.com.evil.example'), false);
  assert.equal(validateImageProxyUrl('https://raw.githubusercontent.com/a/b/main/x.png').hostname, 'raw.githubusercontent.com');
  assert.throws(() => validateImageProxyUrl('http://raw.githubusercontent.com/a/x.png'), /HTTPS/);
  assert.throws(() => validateImageProxyUrl('https://user:pass@raw.githubusercontent.com/a/x.png'), /认证/);
  assert.throws(() => validateImageProxyUrl('https://example.com/x.png'), /GitHub/);
});

test('image proxy follows allowlisted redirects and rejects non-image responses', async () => {
  const followFetch = ((input: string | URL | Request) => {
    if (String(input).includes('private-user-images')) {
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'image/png' } }));
    }
    return Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://private-user-images.githubusercontent.com/a.png' } }));
  }) as unknown as typeof fetch;
  const result = await fetchImageForProxy('https://github.com/user-attachments/assets/abc', { fetchImpl: followFetch });
  assert.equal(result.contentType, 'image/png');
  assert.equal(result.bytes.byteLength, 4);

  const evilRedirect = (async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x.png' } })) as typeof fetch;
  await assert.rejects(() => fetchImageForProxy('https://raw.githubusercontent.com/a/b/main/x.png', { fetchImpl: evilRedirect }), (error: unknown) => error instanceof ImageProxyError && error.status === 403);

  const htmlFetch = (async () => new Response('<html>no</html>', { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch;
  await assert.rejects(() => fetchImageForProxy('https://raw.githubusercontent.com/a/b/main/x.png', { fetchImpl: htmlFetch }), (error: unknown) => error instanceof ImageProxyError && error.status === 502);

  const tooBigFetch = (async () => new Response(new Uint8Array(16), { status: 200, headers: { 'content-type': 'image/png', 'content-length': '100' } })) as typeof fetch;
  await assert.rejects(() => fetchImageForProxy('https://raw.githubusercontent.com/a/b/main/x.png', { fetchImpl: tooBigFetch, maxBytes: 10 }), (error: unknown) => error instanceof ImageProxyError && error.status === 413);
});

test('API /v1/image proxies allowlisted image and rejects invalid requests', async () => {
  const db = await setupDb();
  const fakeFetch = (async () => new Response(new Uint8Array([9, 8, 7]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch;
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', now: () => FIXED_NOW, imageFetch: fakeFetch } });
  const target = encodeURIComponent('https://raw.githubusercontent.com/acme/demo/main/shot.png');

  const ok = await handler(new Request(`https://api.test/v1/image?url=${target}`));
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=86400');
  assert.equal((await ok.arrayBuffer()).byteLength, 3);

  const missing = await handler(new Request('https://api.test/v1/image'));
  assert.equal(missing.status, 400);
  const http = await handler(new Request(`https://api.test/v1/image?url=${encodeURIComponent('http://raw.githubusercontent.com/a/x.png')}`));
  assert.equal(http.status, 400);
  const forbidden = await handler(new Request(`https://api.test/v1/image?url=${encodeURIComponent('https://example.com/x.png')}`));
  assert.equal(forbidden.status, 403);
});
