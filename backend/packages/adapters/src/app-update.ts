export interface AppReleaseAsset {
  name?: string | null;
  browser_download_url?: string | null;
  url?: string | null;
  size?: number | null;
  digest?: string | null;
  content_type?: string | null;
}

export interface AppReleaseInfo {
  tag_name?: string | null;
  name?: string | null;
  html_url?: string | null;
  body?: string | null;
  published_at?: string | null;
  prerelease?: boolean | null;
  draft?: boolean | null;
  assets?: AppReleaseAsset[] | null;
}

export interface AndroidUpdateManifest {
  schema?: number;
  platform?: string;
  application_id?: string;
  version_code?: number;
  version_name?: string;
  min_supported_version_code?: number;
  force_update?: boolean;
  apk_asset?: string;
  sha256?: string;
  size?: number;
  release_notes?: string;
  published_at?: string;
}

export interface AppUpdateSource {
  getLatestRelease(): Promise<AppReleaseInfo | null>;
  getReleaseAssetText(assetUrl: string): Promise<string | null>;
  openReleaseAsset(assetUrl: string): Promise<Response | null>;
}

export interface ResolvedAndroidUpdate {
  platform: 'android';
  application_id: string;
  latest_version_code: number;
  latest_version_name: string;
  min_supported_version_code: number;
  force_update: boolean;
  apk_url: string;
  apk_fallback_url: string;
  apk_size: number;
  sha256: string;
  release_notes: string;
  published_at: string | null;
  release_url: string;
  release_tag: string;
  asset_fetch_url: string;
}

export interface ResolveAndroidUpdateOptions {
  manifestAssetName?: string;
  defaultApkAssetName?: string;
  applicationId?: string;
  downloadPath?: string;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;
const MAX_RELEASE_NOTES_CHARS = 4000;

function normalizeSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/^sha256:/i, '');
  const match = /^([0-9a-f]{64})(?:\s|$)/i.exec(cleaned);
  return match ? match[1]!.toLowerCase() : null;
}

function resolveAssetTextUrl(asset: AppReleaseAsset): string | null {
  if (asset.url && asset.url.startsWith('https://api.github.com/')) return asset.url;
  if (asset.browser_download_url && /^https:\/\//i.test(asset.browser_download_url)) return asset.browser_download_url;
  return null;
}

export async function resolveAndroidUpdate(
  source: AppUpdateSource,
  options: ResolveAndroidUpdateOptions = {},
): Promise<ResolvedAndroidUpdate | null> {
  const release = await source.getLatestRelease();
  if (!release || release.draft || release.prerelease) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const manifestAssetName = options.manifestAssetName ?? 'gitnote-update.json';
  const manifestAsset = assets.find((asset) => asset.name === manifestAssetName);
  if (!manifestAsset) return null;
  const manifestUrl = resolveAssetTextUrl(manifestAsset);
  if (!manifestUrl) return null;
  const manifestText = await source.getReleaseAssetText(manifestUrl);
  if (!manifestText) return null;

  let manifest: AndroidUpdateManifest;
  try {
    const parsed: unknown = JSON.parse(manifestText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    manifest = parsed as AndroidUpdateManifest;
  } catch {
    return null;
  }

  if (manifest.platform && manifest.platform !== 'android') return null;
  const applicationId = options.applicationId ?? 'com.gitnote.app';
  if (manifest.application_id && manifest.application_id !== applicationId) return null;
  const versionCode = Number(manifest.version_code);
  if (!Number.isInteger(versionCode) || versionCode <= 0) return null;
  const versionName = typeof manifest.version_name === 'string' ? manifest.version_name.trim() : '';
  if (!versionName || versionName.length > 32) return null;
  const minSupportedRaw = Number(manifest.min_supported_version_code);
  const minSupportedVersionCode = Number.isInteger(minSupportedRaw) && minSupportedRaw > 0 ? minSupportedRaw : 0;
  if (minSupportedVersionCode > versionCode) return null;

  const apkAssetName = manifest.apk_asset?.trim() || options.defaultApkAssetName || 'app-release.apk';
  const apkAsset = assets.find((asset) => asset.name === apkAssetName);
  if (!apkAsset?.browser_download_url || !/^https:\/\/github\.com\/.+\/releases\/download\/.+/i.test(apkAsset.browser_download_url)) return null;
  const assetFetchUrl = resolveAssetTextUrl(apkAsset);
  if (!assetFetchUrl) return null;

  const assetDigest = normalizeSha256(apkAsset.digest);
  let sha256 = normalizeSha256(manifest.sha256);
  if (sha256 && assetDigest && sha256 !== assetDigest) return null;
  if (!sha256 && assetDigest) sha256 = assetDigest;
  if (!sha256) {
    const sidecarAsset = assets.find((asset) => asset.name === `${apkAssetName}.sha256`);
    const sidecarUrl = sidecarAsset ? resolveAssetTextUrl(sidecarAsset) : null;
    if (sidecarUrl) {
      const sidecarText = await source.getReleaseAssetText(sidecarUrl);
      sha256 = normalizeSha256(sidecarText?.trim() ?? '');
    }
  }
  if (!sha256 || !SHA256_RE.test(sha256)) return null;

  const manifestSize = Number(manifest.size);
  const assetSize = Number(apkAsset.size);
  const size = Number.isInteger(manifestSize) && manifestSize > 0 ? manifestSize : assetSize;
  if (!Number.isFinite(size) || size <= 0) return null;
  if (Number.isInteger(assetSize) && assetSize > 0 && size !== assetSize) return null;

  const releaseNotesRaw = typeof manifest.release_notes === 'string' && manifest.release_notes.trim()
    ? manifest.release_notes.trim()
    : (release.body ?? '').trim();
  const releaseNotes = releaseNotesRaw.length > MAX_RELEASE_NOTES_CHARS
    ? `${releaseNotesRaw.slice(0, MAX_RELEASE_NOTES_CHARS).trimEnd()}…`
    : releaseNotesRaw;
  const publishedAt = (typeof manifest.published_at === 'string' && manifest.published_at.trim())
    ? manifest.published_at.trim()
    : (release.published_at ?? null);
  const downloadPath = options.downloadPath ?? '/v1/app/download';
  const browserDownloadUrl = apkAsset.browser_download_url!;
  const apkFetchUrl = resolveAssetTextUrl(apkAsset)!;

  return {
    platform: 'android',
    application_id: applicationId,
    latest_version_code: versionCode,
    latest_version_name: versionName,
    min_supported_version_code: minSupportedVersionCode,
    force_update: manifest.force_update === true,
    apk_url: `${downloadPath}?version_code=${versionCode}`,
    apk_fallback_url: browserDownloadUrl,
    apk_size: size,
    sha256,
    release_notes: releaseNotes,
    published_at: publishedAt,
    release_url: release.html_url ?? '',
    release_tag: release.tag_name ?? '',
    asset_fetch_url: apkFetchUrl,
  };
}

export function publicAndroidUpdate(update: ResolvedAndroidUpdate): Record<string, unknown> {
  return {
    platform: update.platform,
    application_id: update.application_id,
    latest_version_code: update.latest_version_code,
    latest_version_name: update.latest_version_name,
    min_supported_version_code: update.min_supported_version_code,
    force_update: update.force_update,
    apk_url: update.apk_url,
    apk_fallback_url: update.apk_fallback_url,
    apk_size: update.apk_size,
    sha256: update.sha256,
    release_notes: update.release_notes,
    published_at: update.published_at,
    release_url: update.release_url,
  };
}
