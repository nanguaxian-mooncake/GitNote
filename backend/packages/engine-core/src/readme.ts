import type { ImageCandidate } from '../../domain/src/types.ts';
import { decodeHtmlEntities } from './trending.ts';

const BADGE_PATTERNS = [
  /badge/i,
  /shields\.io/i,
  /badgen\.net/i,
  /badge\.fury\.io/i,
  /codecov/i,
  /coveralls/i,
  /travis-ci/i,
  /github\.com\/[^/]+\/[^/]+\/(workflows|actions)\/.*badge/i,
  /star-history/i,
  /repo-activity/i,
  /contrib\.rocks/i,
  /opencollective/i,
  /ko-fi\.com/i,
  /patreon\.com/i,
  /snyk\.io/i,
  /sonarcloud/i,
  /deepwiki\.com/i,
  /(^|[/_.-])(logo|icon|favicon|avatar|sponsor|funding|donate)([/_.-]|$)/i,
  /npmjs\.com\/package\/.*badge/i,
  /\/badges?\//i,
  /\.svg(\?|$)/i,
];

const SCREENSHOT_HINTS = /(screenshot|screen-shot|preview|demo|showcase|interface|ui[-_]?shot|app[-_]?screen|banner)/i;
const DEMO_HINTS = /(demo|preview|showcase)/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|avi)(\?|$)/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp)(\?|$)/i;
const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?$|172\.(1[6-9]|2\d|3[01])\.)/i;

export interface ParsedReadme {
  bytes: number;
  excerpt: string;
  headings: string[];
  hasInstall: boolean;
  hasUsage: boolean;
  hasFeatures: boolean;
  hasChangelog: boolean;
  hasDocs: boolean;
  hasScreenshots: boolean;
  hasDemo: boolean;
  images: ImageCandidate[];
  markdown: string;
}

function stripCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ').replace(/`[^`\n]*`/g, ' ');
}

export function stripHtmlToText(input: string): string {
  return decodeHtmlEntities(
    input
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/\r\n/g, '\n');
}

export function toReadmeExcerpt(markdown: string, maxChars = 5000): string {
  const noCode = stripCodeBlocks(markdown);
  const text = stripHtmlToText(
    noCode
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1 ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1 ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n'),
  ).trim();
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head - 8;
  return `${text.slice(0, head)}\n\n[...]\n\n${text.slice(-tail)}`;
}

export function extractMarkdownHeadings(markdown: string): string[] {
  const headings: string[] = [];
  for (const match of markdown.matchAll(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/gm)) {
    const title = stripHtmlToText(match[2]).replace(/\s+/g, ' ').trim();
    if (title) headings.push(title.slice(0, 80));
    if (headings.length >= 40) break;
  }
  return headings;
}

export function isPrivateOrUnsafeHost(url: URL): boolean {
  if (url.protocol !== 'https:') return true;
  if (url.username || url.password) return true;
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST_RE.test(host)) return true;
  if (!host.includes('.') && host !== 'localhost') return true;
  return false;
}

export function normalizeImageUrl(rawUrl: string, ctx?: { owner?: string; repo?: string; branch?: string }): string | null {
  let value = rawUrl.trim();
  if (!value || value.startsWith('#')) return null;
  if (/^(data|javascript|blob|mailto|tel):/i.test(value)) return null;
  value = value.replace(/^<|>$/g, '');
  if (value.startsWith('//')) value = `https:${value}`;
  if (!/^https?:\/\//i.test(value)) {
    if (!ctx?.owner || !ctx?.repo) return null;
    const branch = ctx.branch || 'main';
    const path = value.replace(/^\.\//, '').replace(/^\/+/, '');
    value = `https://raw.githubusercontent.com/${ctx.owner}/${ctx.repo}/${branch}/${path}`;
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'http:') url.protocol = 'https:';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith('utm_') || key === 'fbclid') url.searchParams.delete(key);
    }
    // GitHub blob URLs point to HTML pages; convert to raw file URLs.
    const ghBlob = url.hostname === 'github.com' && url.pathname.match(/^\/([^/]+)\/([^/]+)\/(blob|raw)\/(.+)$/);
    if (ghBlob) {
      const next = `https://raw.githubusercontent.com/${ghBlob[1]}/${ghBlob[2]}/${ghBlob[4]}`;
      return next;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function classifyImage(url: string, alt: string): { kind: ImageCandidate['kind']; priority: number; host: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (isPrivateOrUnsafeHost(parsed)) return null;
  const lower = url.toLowerCase();
  if (VIDEO_EXT.test(lower)) return null;
  const haystack = `${lower} ${alt}`;
  if (BADGE_PATTERNS.some((pattern) => pattern.test(haystack))) return null;
  const host = parsed.hostname.toLowerCase();
  const githubHost = /(^|\.)(githubusercontent\.com|github\.com)$/i.test(host);
  let priority = githubHost ? 20 : 45;
  let kind: ImageCandidate['kind'] = 'screenshot';
  if (SCREENSHOT_HINTS.test(haystack)) priority -= 10;
  if (/\.gif(\?|$)/i.test(lower)) {
    kind = 'demo';
    priority += 5;
  } else if (DEMO_HINTS.test(haystack)) {
    kind = 'demo';
  }
  if (/(^|\/)(banner|cover|hero)[^/]*\.(png|jpe?g|webp)/i.test(lower)) {
    kind = 'banner';
    priority += 15;
  }
  if (!IMAGE_EXT.test(lower) && !/^https:\/\/(raw\.githubusercontent\.com|camo\.githubusercontent\.com|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com)\//i.test(url)) {
    // Unknown extension on a non-GitHub host: keep as low-priority candidate.
    priority += 20;
  }
  return { kind, priority, host };
}

export function parseReadme(markdown: string, ctx: { owner?: string; repo?: string; branch?: string } = {}): ParsedReadme {
  const clean = markdown.replace(/\r\n/g, '\n');
  const bytes = new TextEncoder().encode(clean).length;
  const headings = extractMarkdownHeadings(clean);
  const textLower = clean.toLowerCase();
  const withoutCode = stripCodeBlocks(clean);

  const refs = new Map<string, string>();
  for (const match of clean.matchAll(/^\s{0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/gm)) {
    refs.set(match[1].trim().toLowerCase(), match[2].trim());
  }

  const rawCandidates: { url: string; alt: string; source: 'readme' }[] = [];
  for (const match of withoutCode.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    rawCandidates.push({ url: match[2], alt: match[1] ?? '', source: 'readme' });
  }
  for (const match of withoutCode.matchAll(/!\[([^\]]*)\]\[([^\]]+)\]/g)) {
    const ref = refs.get(match[2].trim().toLowerCase());
    if (ref) rawCandidates.push({ url: ref, alt: match[1] ?? '', source: 'readme' });
  }
  for (const match of withoutCode.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const altMatch = match[0].match(/\balt\s*=\s*["']([^"']*)["']/i);
    rawCandidates.push({ url: match[1], alt: altMatch?.[1] ?? '', source: 'readme' });
  }
  for (const match of withoutCode.matchAll(/<source\b[^>]*?\bsrcset\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const first = match[1].split(',')[0]?.trim().split(/\s+/)[0];
    if (first) rawCandidates.push({ url: first, alt: '', source: 'readme' });
  }

  const images: ImageCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of rawCandidates) {
    const normalized = normalizeImageUrl(candidate.url, ctx);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    const classified = classifyImage(normalized, candidate.alt);
    if (!classified) continue;
    images.push({
      url: normalized,
      source_page: 'readme',
      priority: Math.max(1, classified.priority),
      kind: classified.kind,
      alt: candidate.alt || undefined,
      host: classified.host,
    });
  }
  images.sort((a, b) => a.priority - b.priority || a.url.localeCompare(b.url));

  const hasScreenshots = images.some((image) => image.kind === 'screenshot' || image.kind === 'banner');
  const hasDemo = images.some((image) => image.kind === 'demo') || /\.gif|youtube\.com|youtu\.be|asciinema\.org/i.test(clean);
  return {
    bytes,
    excerpt: toReadmeExcerpt(clean),
    headings,
    hasInstall: /(^|\n)\s*#{1,6}\s*.*(install|安装|getting started|quick start)/i.test(clean) || /\b(npm install|pip install|cargo install|go install|docker run|brew install)\b/i.test(textLower),
    hasUsage: /(^|\n)\s*#{1,6}\s*.*(usage|用法|使用|how to use|example)/i.test(clean),
    hasFeatures: /(^|\n)\s*#{1,6}\s*.*(features|特性|功能|highlights)/i.test(clean),
    hasChangelog: /changelog|release notes|更新日志/i.test(textLower),
    hasDocs: /(^|\n)\s*#{1,6}\s*.*(docs|documentation|文档)/i.test(clean) || /\bdocs\//i.test(clean),
    hasScreenshots,
    hasDemo,
    images,
    markdown: clean,
  };
}

export function parseReadmeSafe(markdown: string, ctx: { owner?: string; repo?: string; branch?: string } = {}): ParsedReadme {
  try {
    return parseReadme(markdown, ctx);
  } catch {
    return {
      bytes: 0,
      excerpt: '',
      headings: [],
      hasInstall: false,
      hasUsage: false,
      hasFeatures: false,
      hasChangelog: false,
      hasDocs: false,
      hasScreenshots: false,
      hasDemo: false,
      images: [],
      markdown: '',
    };
  }
}

export type ReadmeLanguage = 'zh' | 'en' | 'other' | 'unknown';

export interface ReadmeLanguageInfo {
  language: ReadmeLanguage;
  cjk: number;
  latinWords: number;
}

/**
 * Heuristic language detection on prose only. Code, URLs and badge markup are removed first
 * so that English code/URLs do not make a Chinese README look bilingual.
 */
export function detectReadmeLanguage(markdown: string): ReadmeLanguageInfo {
  const prose = stripCodeBlocks(markdown)
    .replace(/^\s{0,3}\[[^\]]+\]:\s*\S+.*$/gm, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
  const cjk = (prose.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latinWords = (prose.match(/[A-Za-z]{2,}/g) ?? []).length;
  let language: ReadmeLanguage;
  if (cjk >= 60 && cjk >= latinWords * 1.5) language = 'zh';
  else if (cjk >= 20 && cjk * 2 >= latinWords) language = 'zh';
  else if (latinWords >= 20 && cjk < 30) language = 'en';
  else if (latinWords > 0) language = 'other';
  else language = 'unknown';
  return { language, cjk, latinWords };
}

export function isChineseReadme(markdown: string): boolean {
  return detectReadmeLanguage(markdown).language === 'zh';
}

const CHINESE_README_EXT = /\.(?:md|markdown|mdown|mkd|txt|rst)$/i;
const NATIVE_CHINESE_NAME_TOKEN =
  /(?:^|[._\-\s])(?:zh(?:[-_.]?(?:cn|tw|hk|mo|sg|hans|hant)){0,2}|cn|chs|cht|zho|chinese)(?=$|[._\-\s])|中文|简体|繁体|繁體|漢語|汉语/i;
const NATIVE_CHINESE_DIR_SEGMENT =
  /^(?:zh(?:[-_.]?(?:cn|tw|hk|mo|sg|hans|hant)){0,2}|cn|chs|cht|zho|chinese|中文|简体|繁体|繁體|漢語|汉语)$/i;
const TRADITIONAL_CHINESE_RE = /(?:^|[._\-/\s])(?:zh[-_.]?(?:tw|hk|mo|hant)|cht|tw|hk|mo)(?=$|[._\-/\s])/i;
const README_DISCOVERY_ROOTS = new Set([
  'docs',
  'doc',
  'documents',
  '.github',
  'i18n',
  'l10n',
  'locale',
  'locales',
  'lang',
  'languages',
  'translation',
  'translations',
  'readme',
  'readmes',
  'support',
]);
const README_DISCOVERY_NESTED = new Set([
  'readme',
  'readmes',
  'i18n',
  'l10n',
  'locale',
  'locales',
  'lang',
  'languages',
  'translation',
  'translations',
]);

function normalizeReadmePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function isChineseReadmePath(path: string): boolean {
  const normalized = normalizeReadmePath(path).toLowerCase();
  if (!normalized) return false;
  const segments = normalized.split('/');
  const fileName = segments[segments.length - 1] ?? normalized;
  if (!/readme|说明|介绍|简介/i.test(fileName)) return false;
  if (/\.[^./]+$/.test(fileName) && !CHINESE_README_EXT.test(fileName)) return false;
  const stem = fileName.replace(CHINESE_README_EXT, '');
  if (NATIVE_CHINESE_NAME_TOKEN.test(stem)) return true;
  return segments.slice(0, -1).some((segment) => NATIVE_CHINESE_DIR_SEGMENT.test(segment));
}

function isAllowedChineseReadmeLocation(normalizedPath: string): boolean {
  const parents = normalizedPath.split('/').slice(0, -1);
  if (parents.length === 0) return true;
  if (!README_DISCOVERY_ROOTS.has(parents[0]!)) return false;
  return parents
    .slice(1)
    .every((segment) => README_DISCOVERY_ROOTS.has(segment) || README_DISCOVERY_NESTED.has(segment) || NATIVE_CHINESE_DIR_SEGMENT.test(segment));
}

function nativeChineseReadmeScore(path: string): number {
  const lower = path.toLowerCase();
  const segments = lower.split('/');
  const fileName = segments[segments.length - 1] ?? lower;
  const depth = segments.length - 1;
  const traditional = TRADITIONAL_CHINESE_RE.test(lower) ? 1 : 0;
  const hasRegion =
    /(?:^|[._-])zh[-_.]?(?:cn|hans|hant|tw|hk|mo|sg)(?=$|[._-])|(?:^|[._-])(?:cn|chs|cht|hans|hant)(?=$|[._-])/i.test(fileName) ||
    segments.slice(0, -1).some((segment) => /^(?:zh[-_.]?(?:cn|hans|hant|tw|hk|mo|sg)|cn|chs|cht|hans|hant)$/i.test(segment));
  const noDot = fileName.includes('.') ? 0 : 2;
  return depth * 10 + traditional * 3 + (hasRegion ? 0 : 1) + noDot;
}

/**
 * Rank repository-provided Chinese README paths. Root-level localized files are preferred,
 * followed by dedicated docs/i18n/locale directories; unrelated nested package docs are ignored.
 */
export function rankNativeChineseReadmePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const matches: { path: string; score: number; index: number }[] = [];
  paths.forEach((rawPath, index) => {
    const path = normalizeReadmePath(rawPath);
    if (!path || path.length >= 160) return;
    const lower = path.toLowerCase();
    if (seen.has(lower)) return;
    if (!isChineseReadmePath(lower) || !isAllowedChineseReadmeLocation(lower)) return;
    seen.add(lower);
    matches.push({ path, score: nativeChineseReadmeScore(lower), index });
  });
  matches.sort((a, b) => a.score - b.score || a.index - b.index);
  return matches.map((entry) => entry.path);
}

/** Pick a native Chinese README path from repository file paths, preferring root-level files. */
export function pickNativeChineseReadmePath(paths: string[]): string | null {
  return rankNativeChineseReadmePaths(paths)[0] ?? null;
}

function normalizeLinkedReadmePath(
  raw: string,
  options: { owner?: string; repo?: string; primaryPath?: string | null } = {},
): string | null {
  let target = raw.trim();
  if (!target || target.startsWith('#')) return null;
  const githubBlob = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/i.exec(target);
  const rawGithub = /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i.exec(target);
  if (githubBlob || rawGithub) {
    const match = (githubBlob ?? rawGithub)!;
    if (options.owner && options.repo && (match[1]!.toLowerCase() !== options.owner.toLowerCase() || match[2]!.toLowerCase() !== options.repo.toLowerCase())) {
      return null;
    }
    target = match[4]!;
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
    return null;
  } else {
    target = target.split('#')[0]!.split('?')[0]!.trim();
    if (!target) return null;
    try {
      target = decodeURIComponent(target);
    } catch {
      // Keep the raw path when it contains invalid escapes.
    }
    target = target.replace(/\\/g, '/');
    if (!target.startsWith('/')) {
      const baseDir = (options.primaryPath ?? 'README.md')
        .replace(/\\/g, '/')
        .split('/')
        .slice(0, -1)
        .filter(Boolean)
        .join('/');
      target = baseDir ? `${baseDir}/${target}` : target;
    }
  }
  target = target.split('#')[0]!.split('?')[0]!.trim().replace(/^\/+/, '');
  if (!target || !/\.(?:md|markdown|mdown|mkd|txt|rst)$/i.test(target)) return null;
  const segments: string[] = [];
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  const normalized = segments.join('/');
  if (!normalized || normalized.length >= 160) return null;
  return normalized;
}

function htmlAnchorLabel(innerHtml: string): string {
  const text = innerHtml.replace(/<[^>]+>/g, ' ');
  const attrs = [...innerHtml.matchAll(/<img\b[^>]*>/gi)]
    .flatMap((tag) => [...tag[0].matchAll(/\b(?:alt|title)\s*=\s*["']([^"']*)["']/gi)].map((match) => match[1] ?? ''))
    .join(' ');
  return `${text} ${attrs}`;
}

/**
 * Find repository-relative Chinese README paths referenced from the primary README,
 * covering inline links, reference-style links, HTML anchors (including icon-only anchors
 * whose Chinese label lives in alt/title), and localized docs/i18n directories.
 */
export function extractChineseReadmeLinkPaths(
  markdown: string,
  options: { owner?: string; repo?: string; primaryPath?: string | null } = {},
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (label: string, target: string): void => {
    const looksChineseLabel = /中文|简体|繁體|繁体|汉语|漢語|chinese/i.test(label);
    const stripped = target.split('#')[0]!.split('?')[0]!.trim();
    const directLooksChinese = isChineseReadmePath(stripped);
    const normalized = normalizeLinkedReadmePath(target, options);
    const normalizedLooksChinese = normalized ? isChineseReadmePath(normalized) : false;
    if (!looksChineseLabel && !directLooksChinese && !normalizedLooksChinese) return;
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    found.push(normalized);
  };
  const markdownLink = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of markdown.matchAll(markdownLink)) {
    push(match[1] ?? '', match[2] ?? '');
  }
  const refDefinitions = new Map<string, string>();
  for (const match of markdown.matchAll(/^\s{0,3}\[([^\]\n]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/gm)) {
    refDefinitions.set(match[1]!.trim().toLowerCase(), match[2]!.trim());
  }
  const referenceLink = /\[([^\]\n]*)\]\[([^\]\n]*)\]/g;
  for (const match of markdown.matchAll(referenceLink)) {
    const label = match[1] ?? '';
    const refId = (match[2] || match[1] || '').trim().toLowerCase();
    const target = refDefinitions.get(refId);
    if (target) push(label, target);
  }
  const shortcutReference = /(?<!!)\[([^\]\n]+)\](?![(\[:])/g;
  for (const match of markdown.matchAll(shortcutReference)) {
    const label = match[1] ?? '';
    const target = refDefinitions.get(label.trim().toLowerCase());
    if (target) push(label, target);
  }
  const htmlLink = /<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of markdown.matchAll(htmlLink)) {
    push(htmlAnchorLabel(match[2] ?? ''), match[1] ?? '');
  }
  return found;
}
