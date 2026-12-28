// Reusable API ingress smoke test. Works against any HTTPS API entry (default: production Pages URL).
const BASE = (process.argv[2] || process.env.GITNOTE_API_BASE_URL || 'https://gitnote-api-edge.pages.dev').trim().replace(/\/+$/, '');
const results = [];

function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
}

async function call(path, options = {}) {
  const started = Date.now();
  const response = await fetch(`${BASE}${path}`, { ...options, redirect: 'manual' });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: response.status, headers: response.headers, text, json, elapsedMs: Date.now() - started };
}

const bearer = (token, extra = {}) => ({ Authorization: `Bearer ${token}`, ...extra });
const normalizeEtag = (value) => (value ?? '').replace(/^W\//, '');

async function main() {
  const stamp = Date.now();
  const deviceId = `edge-smoke-${stamp}`;
  let token = null;
  let userId = null;

  try {
    const health = await call('/v1/health');
    check('GET /v1/health', health.status === 200 && health.json?.data?.status === 'ok' && health.json?.data?.db === 'ok', `status=${health.status} env=${health.json?.data?.env} db=${health.json?.data?.db} cache=${health.headers.get('cache-control')} ms=${health.elapsedMs}`);
    check('health headers', health.headers.get('cache-control') === 'no-store' && health.headers.get('x-content-type-options') === 'nosniff' && health.headers.get('x-request-id') === health.json?.meta?.request_id, `request_id_match=${health.headers.get('x-request-id') === health.json?.meta?.request_id}`);

    const config = await call('/v1/config');
    const configEtag = config.headers.get('etag');
    check('GET /v1/config', config.status === 200 && config.json?.data?.api_version === 'v1' && Boolean(configEtag), `status=${config.status} cache=${config.headers.get('cache-control')}`);
    const config304 = await call('/v1/config', { headers: { 'If-None-Match': configEtag } });
    check('GET /v1/config ETag 304', config304.status === 304 && config304.text.length === 0 && normalizeEtag(config304.headers.get('etag')) === normalizeEtag(configEtag), `status=${config304.status}`);

    const discover = await call('/v1/discover?limit=2');
    const repoId = discover.json?.data?.items?.[0]?.repo_id;
    check('GET /v1/discover', discover.status === 200 && discover.json?.data?.items?.length === 2 && Boolean(repoId), `status=${discover.status} items=${discover.json?.data?.items?.length} ms=${discover.elapsedMs}`);

    const search = await call('/v1/search?q=linux&limit=3');
    check('GET /v1/search', search.status === 200 && Array.isArray(search.json?.data?.items), `status=${search.status} items=${search.json?.data?.items?.length}`);

    if (repoId) {
      const cover = await call(`/v1/covers/${repoId}.svg`);
      const coverEtag = cover.headers.get('etag');
      check('GET cover SVG', cover.status === 200 && cover.headers.get('content-type')?.startsWith('image/svg+xml') && cover.text.startsWith('<svg') && Boolean(coverEtag), `status=${cover.status} bytes=${cover.text.length}`);
      const cover304 = await call(`/v1/covers/${repoId}.svg`, { headers: { 'If-None-Match': coverEtag } });
      check('GET cover ETag 304', cover304.status === 304 && cover304.text.length === 0, `status=${cover304.status}`);
    } else {
      check('cover tests', false, 'no repository id returned');
    }

    const auth = await call('/v1/auth/anonymous', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: deviceId, app_version: '0.2.0-edge-smoke', device_model: 'node-smoke' }),
    });
    token = auth.json?.data?.token ?? null;
    userId = auth.json?.data?.user_id ?? null;
    check('POST /v1/auth/anonymous', auth.status === 200 && auth.json?.data?.is_new === true && Boolean(token) && Boolean(userId), `status=${auth.status} is_new=${auth.json?.data?.is_new} cache=${auth.headers.get('cache-control')}`);

    const me = await call('/v1/me', { headers: bearer(token) });
    check('GET /v1/me', me.status === 200 && me.json?.data?.user_id === userId, `status=${me.status}`);

    const patchMe = await call('/v1/me', { method: 'PATCH', headers: bearer(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ display_name: 'EdgeSmoke' }) });
    check('PATCH /v1/me', patchMe.status === 200 && patchMe.json?.data?.display_name === 'EdgeSmoke', `status=${patchMe.status}`);

    const prefPut = await call('/v1/me/preferences', { method: 'PUT', headers: bearer(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ theme: 'dark', glass_enabled: false }) });
    const prefGet = await call('/v1/me/preferences', { headers: bearer(token) });
    check('PUT/GET /v1/me/preferences', prefPut.status === 200 && prefGet.status === 200 && prefGet.json?.data?.theme === 'dark', `put=${prefPut.status} get=${prefGet.status}`);

    const createCol = await call('/v1/bookmark-collections', { method: 'POST', headers: bearer(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ name: 'EdgeSmoke收藏夹', icon: 'star' }) });
    const colId = createCol.json?.data?.id;
    check('POST /v1/bookmark-collections 201', createCol.status === 201 && Boolean(colId), `status=${createCol.status}`);

    const patchCol = await call(`/v1/bookmark-collections/${colId}`, { method: 'PATCH', headers: bearer(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ name: 'EdgeSmoke收藏夹2' }) });
    check('PATCH /v1/bookmark-collections/:id', patchCol.status === 200 && patchCol.json?.data?.name === 'EdgeSmoke收藏夹2', `status=${patchCol.status}`);

    if (repoId) {
      const putBookmark = await call(`/v1/bookmarks/${repoId}`, { method: 'PUT', headers: bearer(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ collection_ids: [colId] }) });
      const listBookmarks = await call('/v1/bookmarks', { headers: bearer(token) });
      const listed = Array.isArray(listBookmarks.json?.data?.items) && listBookmarks.json.data.items.some((item) => item.repo_id === repoId);
      check('PUT/GET /v1/bookmarks', putBookmark.status === 200 && listBookmarks.status === 200 && listed, `put=${putBookmark.status} get=${listBookmarks.status} contains=${listed}`);
      const delBookmark = await call(`/v1/bookmarks/${repoId}?collection_id=${colId}`, { method: 'DELETE', headers: bearer(token) });
      check('DELETE /v1/bookmarks/:id', delBookmark.status === 200 && delBookmark.json?.data?.removed >= 1, `status=${delBookmark.status}`);
    }

    const delCol = await call(`/v1/bookmark-collections/${colId}`, { method: 'DELETE', headers: bearer(token) });
    check('DELETE /v1/bookmark-collections/:id', delCol.status === 200 && delCol.json?.data?.deleted === true, `status=${delCol.status}`);

    const unauth = await call('/v1/me');
    check('GET /v1/me unauth 401', unauth.status === 401 && unauth.json?.error?.code === 'UNAUTHENTICATED' && unauth.headers.get('cache-control') === 'no-store', `status=${unauth.status}`);
    const badToken = await call('/v1/me', { headers: bearer('invalid-token-value-that-is-long-enough') });
    check('GET /v1/me invalid token 401', badToken.status === 401, `status=${badToken.status}`);
    const badJson = await call('/v1/auth/anonymous', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not-json' });
    check('POST malformed JSON 400', badJson.status === 400 && badJson.json?.error?.code === 'INVALID_REQUEST', `status=${badJson.status}`);
    const badType = await call('/v1/auth/anonymous', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    check('POST wrong content-type 400', badType.status === 400, `status=${badType.status}`);
    const badQuery = await call('/v1/discover?limit=abc');
    check('GET invalid query 400', badQuery.status === 400, `status=${badQuery.status}`);
    const notFound = await call('/v1/does-not-exist');
    check('GET unknown path 404', notFound.status === 404 && notFound.headers.get('cache-control') === 'no-store', `status=${notFound.status}`);
    const wrongMethod = await call('/v1/health', { method: 'PUT' });
    check('PUT /v1/health 404', wrongMethod.status === 404, `status=${wrongMethod.status}`);
    const internal = await call('/internal/content/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check('internal route requires secret', internal.status === 403 && internal.json?.error?.code === 'FORBIDDEN', `status=${internal.status}`);
    const options = await call('/v1/health', { method: 'OPTIONS', headers: { Origin: 'https://example.invalid', 'Access-Control-Request-Method': 'GET' } });
    check('OPTIONS passthrough (no edge CORS)', options.status === 404 && !options.headers.get('access-control-allow-origin'), `status=${options.status} acao=${options.headers.get('access-control-allow-origin') ?? 'none'}`);
    const largeBad = await call('/v1/auth/anonymous', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: `edge-big-${stamp}`, padding: 'x'.repeat(70000) }) });
    check('POST >64KB rejected', largeBad.status === 400 && String(largeBad.json?.error?.message).includes('64KB'), `status=${largeBad.status}`);

    const largeOk = await call('/v1/auth/anonymous', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: `edge-large-${stamp}`, padding: 'x'.repeat(50000) }) });
    const largeToken = largeOk.json?.data?.token;
    let largeDeleted = 0;
    if (largeToken) largeDeleted = (await call('/v1/me', { method: 'DELETE', headers: bearer(largeToken) })).status;
    check('POST ~50KB forwarded', largeOk.status === 200 && Boolean(largeToken) && largeDeleted === 200, `status=${largeOk.status} cleanup=${largeDeleted}`);
  } finally {
    if (token) {
      const del = await call('/v1/me', { method: 'DELETE', headers: bearer(token) });
      check('cleanup DELETE /v1/me', del.status === 200 && del.json?.data?.deleted === true, `status=${del.status}`);
      const after = await call('/v1/me', { headers: bearer(token) });
      check('cleanup token invalid', after.status === 401, `status=${after.status}`);
    }
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`SUMMARY base=${BASE} total=${results.length} passed=${results.length - failed.length} failed=${failed.length}`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
