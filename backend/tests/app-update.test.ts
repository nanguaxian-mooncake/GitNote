import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApiHandler } from '../packages/adapters/src/http-app.ts';
import { resolveAndroidUpdate } from '../packages/adapters/src/app-update.ts';
import type { AndroidUpdateManifest, AppReleaseInfo, AppUpdateSource } from '../packages/adapters/src/app-update.ts';
import { FIXED_NOW, setupDb } from './helpers.ts';

const APK_BYTES = new TextEncoder().encode('fake-gitnote-apk-payload-for-tests');
const APK_SHA = createHash('sha256').update(APK_BYTES).digest('hex');

const BASE_MANIFEST: AndroidUpdateManifest = {
  schema: 1,
  platform: 'android',
  application_id: 'com.gitnote.app',
  version_code: 2,
  version_name: '0.2.0',
  min_supported_version_code: 1,
  force_update: false,
  apk_asset: 'app-release.apk',
  sha256: APK_SHA,
  size: APK_BYTES.byteLength,
  release_notes: '新增应用内检查更新、下载校验与系统安装。',
  published_at: '2026-12-28T15:00:00Z',
};

function makeRelease(overrides: Partial<AppReleaseInfo> = {}): AppReleaseInfo {
  return {
    tag_name: 'v0.2.0',
    name: 'GitNote 0.2.0',
    html_url: 'https://github.com/wzhdgithub/GitNote/releases/tag/v0.2.0',
    body: 'Release body fallback notes',
    published_at: '2026-12-28T15:00:00Z',
    draft: false,
    prerelease: false,
    assets: [
      {
        name: 'app-release.apk',
        size: APK_BYTES.byteLength,
        browser_download_url: 'https://github.com/wzhdgithub/GitNote/releases/download/v0.2.0/app-release.apk',
        url: 'https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/101',
        digest: `sha256:${APK_SHA}`,
      },
      {
        name: 'gitnote-update.json',
        size: 100,
        browser_download_url: 'https://github.com/wzhdgithub/GitNote/releases/download/v0.2.0/gitnote-update.json',
        url: 'https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/102',
      },
    ],
    ...overrides,
  };
}

function makeSource(options: {
  release?: AppReleaseInfo | null;
  manifest?: AndroidUpdateManifest;
  manifestText?: string;
  sidecarText?: string;
  extraAssets?: AppReleaseInfo['assets'];
  assetTexts?: Record<string, string>;
  openStatus?: number;
  openBody?: Uint8Array | null;
  openLength?: number | null;
  failLatest?: Error;
} = {}) {
  const manifest = options.manifest ?? BASE_MANIFEST;
  const manifestText = options.manifestText ?? JSON.stringify(manifest);
  const assetTexts = options.assetTexts ?? {};
  const calls = { latest: 0, text: [] as string[], open: [] as string[] };
  const release = options.release === undefined ? makeRelease() : options.release;
  if (release?.assets && options.extraAssets) release.assets = [...release.assets, ...options.extraAssets];
  const source: AppUpdateSource = {
    async getLatestRelease() {
      calls.latest++;
      if (options.failLatest) throw options.failLatest;
      return release;
    },
    async getReleaseAssetText(url: string) {
      calls.text.push(url);
      if (url.endsWith('/assets/102') || url.endsWith('gitnote-update.json')) return manifestText;
      if (assetTexts[url]) return assetTexts[url];
      return options.sidecarText ?? null;
    },
    async openReleaseAsset(url: string) {
      calls.open.push(url);
      const status = options.openStatus ?? 200;
      if (options.openBody === null || status !== 200) {
        return new Response(options.openBody ?? null, { status });
      }
      const body = options.openBody ?? APK_BYTES;
      const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
      const length = options.openLength === undefined ? body.byteLength : options.openLength;
      if (length !== null) headers['Content-Length'] = String(length);
      return new Response(body, { status: 200, headers });
    },
  };
  return { source, calls };
}

async function call(handler: (request: Request) => Promise<Response>, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Headers; data: any; text: string }> {
  const response = await handler(new Request(`https://api.gitnote.test${path}`, { headers }));
  const text = await response.text();
  let data: any = null;
  try {
    data = (JSON.parse(text) as { data?: unknown }).data;
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, data, text };
}

test('app update: resolves manifest, caches latest release and supports ETag', async () => {
  const db = await setupDb();
  let now = FIXED_NOW;
  const { source, calls } = makeSource();
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', appUpdate: source, now: () => now } });

  const first = await call(handler, '/v1/app/version');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.data.platform, 'android');
  assert.equal(first.data.application_id, 'com.gitnote.app');
  assert.equal(first.data.latest_version_code, 2);
  assert.equal(first.data.latest_version_name, '0.2.0');
  assert.equal(first.data.min_supported_version_code, 1);
  assert.equal(first.data.force_update, false);
  assert.equal(first.data.apk_url, '/v1/app/download?version_code=2');
  assert.equal(first.data.apk_fallback_url, 'https://github.com/wzhdgithub/GitNote/releases/download/v0.2.0/app-release.apk');
  assert.equal(first.data.apk_size, APK_BYTES.byteLength);
  assert.equal(first.data.sha256, APK_SHA);
  assert.equal(first.data.release_notes, BASE_MANIFEST.release_notes);
  assert.equal(first.data.release_url, 'https://github.com/wzhdgithub/GitNote/releases/tag/v0.2.0');
  assert.equal(first.data.asset_fetch_url, undefined);
  assert.equal(first.headers.get('cache-control'), 'public, max-age=300');
  const etag = first.headers.get('etag');
  assert.ok(etag);
  assert.equal(calls.latest, 1);

  const second = await call(handler, '/v1/app/version');
  assert.equal(second.status, 200);
  assert.equal(calls.latest, 1);

  const notModified = await call(handler, '/v1/app/version', { 'If-None-Match': etag! });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.text, '');

  now += 301_000;
  const refreshed = await call(handler, '/v1/app/version');
  assert.equal(refreshed.status, 200);
  assert.equal(calls.latest, 2);
});

test('app update: proxies release APK with metadata and validates version_code', async () => {
  const db = await setupDb();
  const { source, calls } = makeSource();
  const handler = createApiHandler({ db, env: { APP_ENV: 'test', appUpdate: source, now: () => FIXED_NOW } });

  const mismatch = await call(handler, '/v1/app/download?version_code=1');
  assert.equal(mismatch.status, 404);
  assert.equal(calls.open.length, 0);

  const response = await handler(new Request('https://api.gitnote.test/v1/app/download?version_code=2'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(response.headers.get('content-length'), String(APK_BYTES.byteLength));
  assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-disposition') ?? '', /GitNote-0\.2\.0\.apk/);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual(bytes, APK_BYTES);
  assert.deepEqual(calls.open, ['https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/101']);
});

test('app update: verifies manifest checksum against GitHub digest and sidecar', async () => {
  const db = await setupDb();
  const noDigestRelease = makeRelease();
  noDigestRelease.assets = noDigestRelease.assets!.map((asset) => ({ ...asset, digest: asset.name === 'app-release.apk' ? null : asset.digest }));
  const { source } = makeSource({ release: noDigestRelease, sidecarText: `${APK_SHA}  app-release.apk\n` });
  const resolved = await resolveAndroidUpdate(source);
  assert.equal(resolved?.sha256, APK_SHA);

  const tamperedRelease = makeRelease({
    assets: [
      {
        name: 'app-release.apk',
        size: APK_BYTES.byteLength,
        browser_download_url: 'https://github.com/wzhdgithub/GitNote/releases/download/v0.2.0/app-release.apk',
        url: 'https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/101',
        digest: `sha256:${'0'.repeat(64)}`,
      },
      {
        name: 'gitnote-update.json',
        url: 'https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/102',
      },
    ],
  });
  const mismatch = await resolveAndroidUpdate(makeSource({ release: tamperedRelease }).source);
  assert.equal(mismatch, null);

  const sidecarOnlyManifest = { ...BASE_MANIFEST, sha256: undefined };
  const sidecarRelease = makeRelease();
  sidecarRelease.assets = [
    ...sidecarRelease.assets!.map((asset) => ({ ...asset, digest: null })),
    {
      name: 'app-release.apk.sha256',
      browser_download_url: 'https://github.com/wzhdgithub/GitNote/releases/download/v0.2.0/app-release.apk.sha256',
      url: 'https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/103',
    },
  ];
  const { source: sidecarSource, calls } = makeSource({
    release: sidecarRelease,
    manifest: sidecarOnlyManifest,
    assetTexts: { 'https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/103': `${APK_SHA}  app-release.apk` },
  });
  const sidecarResolved = await resolveAndroidUpdate(sidecarSource);
  assert.equal(sidecarResolved?.sha256, APK_SHA);
  assert.ok(calls.text.includes('https://api.github.com/repos/wzhdgithub/GitNote/releases/assets/103'));
});

test('app update: rejects missing, draft or invalid release manifests', async () => {
  const db = await setupDb();
  const cases: Array<{ source: AppUpdateSource }> = [
    { source: makeSource({ release: null }).source },
    { source: makeSource({ release: makeRelease({ draft: true }) }).source },
    { source: makeSource({ manifest: { ...BASE_MANIFEST, version_code: 0 } }).source },
    { source: makeSource({ manifest: { ...BASE_MANIFEST, platform: 'ios' } }).source },
    { source: makeSource({ manifest: { ...BASE_MANIFEST, application_id: 'com.other.app' } }).source },
    { source: makeSource({ manifestText: 'not-json' }).source },
    { source: makeSource({ manifest: { ...BASE_MANIFEST, size: APK_BYTES.byteLength + 1 } }).source },
  ];
  for (const { source } of cases) {
    const handler = createApiHandler({ db, env: { APP_ENV: 'test', appUpdate: source, now: () => FIXED_NOW } });
    const result = await call(handler, '/v1/app/version');
    assert.equal(result.status, 404, result.text);
  }
});

test('app update: surfaces upstream failures and incomplete downloads as 503/502', async () => {
  const db = await setupDb();
  const failing = makeSource({ failLatest: new Error('github down') }).source;
  const failHandler = createApiHandler({ db, env: { APP_ENV: 'test', appUpdate: failing, now: () => FIXED_NOW } });
  const failed = await call(failHandler, '/v1/app/version');
  assert.equal(failed.status, 503);
  assert.equal(JSON.parse(failed.text).error.code, 'UPSTREAM');

  const missingBody = makeSource({ openStatus: 502 }).source;
  const missingHandler = createApiHandler({ db, env: { APP_ENV: 'test', appUpdate: missingBody, now: () => FIXED_NOW } });
  const downloadFailed = await call(missingHandler, '/v1/app/download?version_code=2');
  assert.equal(downloadFailed.status, 503);

  const wrongLength = makeSource({ openLength: APK_BYTES.byteLength + 10 }).source;
  const lengthHandler = createApiHandler({ db, env: { APP_ENV: 'test', appUpdate: wrongLength, now: () => FIXED_NOW } });
  const lengthFailed = await call(lengthHandler, '/v1/app/download?version_code=2');
  assert.equal(lengthFailed.status, 502);
});
