import type { CategoryConfig } from '../../domain/src/types.ts';
import { CATEGORIES, CATEGORY_BY_SLUG, CONTENT_LIMITS, DEFAULT_CATEGORY_SLUG, SCHEMA_VERSION } from '../../domain/src/config.ts';
import { inferCategorySlug } from './content.ts';
import { decodeHtmlEntities } from './trending.ts';
import { detectReadmeLanguage } from './readme.ts';

export const PROJECT_EXTRACTION_VERSION = 'rules-v1';

export interface ProjectExtractionInput {
  repo: {
    full_name: string;
    description: string | null;
    homepage?: string | null;
    language: string | null;
    topics: string[];
    default_branch?: string;
  };
  readmeMarkdown: string;
  readmePath?: string | null;
  readmeLanguage?: string | null;
  readmeSha256?: string | null;
  nativeZhMarkdown?: string | null;
  nativeZhPath?: string | null;
  categoryHint?: string | null;
}

export interface ExtractionItem {
  name: string;
  detail: string;
}

export interface ProjectExtractionSource {
  kind: 'readme_intro' | 'readme_section' | 'readme_preamble' | 'github_description' | 'none';
  path: string | null;
  heading: string | null;
  language: string | null;
}

export interface ProjectExtractionMeta {
  version: string;
  used_native_zh: boolean;
  source_path: string | null;
  source_language: string;
  summary_source: ProjectExtractionSource;
  highlights_source: ProjectExtractionSource & { count: number };
  features_source: ProjectExtractionSource & { count: number };
  ignored_headings: string[];
  warnings: string[];
}

export interface ExtractedProjectContent {
  title: string;
  tagline: string;
  summary: string;
  features: ExtractionItem[];
  highlights: ExtractionItem[];
  useCases: string[];
  audience: string[];
  techStack: string[];
  category: string;
  categorySlug: string;
  topics: string[];
  confidence: number;
  meta: ProjectExtractionMeta;
}

interface HeadingBlock {
  level: number;
  title: string;
  body: string;
  children: HeadingBlock[];
}

interface CleanedSection {
  block: HeadingBlock;
  paragraphs: string[];
  items: string[];
}

const MAX_SUMMARY_CHARS = CONTENT_LIMITS.summaryZh;
const MAX_HIGHLIGHTS = 4;
const MAX_FEATURES = 6;
const MAX_ITEM_NAME = 64;
const MAX_ITEM_DETAIL = 180;

const INTRO_HEADING_RE =
  /^(?:about\b.*|introduction\b.*|overview\b.*|what\s+is\b.*|description\b.*|project\s+description\b.*|项目简介|项目介绍|简介|介绍|关于.*|概述|概览|背景.*|什么是.*|这是一.*)$/i;
const HIGHLIGHT_HEADING_RE =
  /(?:highlights?|advantages?|why\s+(?!shouldn'?t\b|not\b).+|strengths?|differentiators?|selling\s+points?|what\s+makes\s+it\s+different|核心亮点|产品亮点|亮点|特色优势|核心优势|优势|为什么选择|为什么值得|核心特性|主要特点|特点|特色)/i;
const FEATURE_HEADING_RE =
  /(?:^|\s)(?:features?(?!\s+(?:comparison|compare|matrix|table))|capabilities|key\s+features?|key\s+capabilities|what\s+(?:it|you)\s+can\s+do|what's\s+inside|主要功能|核心功能|功能特性|功能列表|功能|特性|能做什么)/i;
const EXCLUDED_HEADING_RE =
  /(install(?:ation|ing)?|quick\s*start|getting\s+started|setup|build(?:ing)?|development|dev\s*(?:setup|guide)|contribut(?:ing|ion)|license|licen[cs]e|changelog|release\s*notes|releases?|roadmap|faq|support|acknowledg|sponsor|credits|requirements?|prerequisites?|dependencies|installation|usage|how\s+to\s+use|api\s+reference|configuration|config|deploy(?:ment)?|testing|tests?|benchmarks?|security\s+policy|tech\s*stack|architecture|project\s+structure|directory\s+structure|changes?\b|changes\s+from|differences?|what'?s\s+new|history|breaking\s+changes?|migration|目录|安装|构建|开发|贡献|许可|协议|更新日志|版本历史|常见问题|鸣谢|赞助|环境要求|环境依赖|依赖|快速开始|部署|配置|测试|基准|技术栈|架构|项目结构)/i;

const JUNK_LINE_RE =
  /^(?:table\s+of\s+contents?|contents?|目录|简体中文|繁體中文|english|中文|chinese|license|mit|apache|gpl|see\s+\[|see\s+https?:|badge|build|ci|status|coverage|npm|version|downloads?|stars?|forks?|watchers?|contributors?|sponsors?|backers?|donate|join\s+our|community|discord|slack|twitter|wechat)\b/i;
const METADATA_SENTENCE_RE =
  /(?:^|\b)(?:(?:stars?|forks?|watchers?)\s*(?:count|[:：=])|(?:stars?|forks?|watchers?)\b(?=\s*[、,，/]|\s+\d)|license|许可证|开源协议|latest\s+release|最新版本|built\s+with|powered\s+by|made\s+with|maintained\s+by|contributors?|contributions?|npm\s+version|downloads?|badges?)(?:\b|$)|当前获得|获得\s*\d+\s*(?:star|fork)/i;
const DEPENDENCY_ITEM_RE =
  /^(?:requires?|requirements?|dependencies?|needs?|prerequisites?|install(?:ation|ing)?|install\s+with|npm\s+install|pnpm\s+install|yarn\s+add|pip\s+install|uv\s+add|poetry\s+add|cargo\s+install|go\s+install|docker\s+run|brew\s+install|apt(?:-get)?\s+install|choco\s+install|winget\s+install|composer\s+require|bundle\s+install|maven|gradle|build\s+from\s+source|clone\s+the\s+repo|需要|依赖|安装|环境要求)/i;
const CONTRIBUTION_ITEM_RE =
  /^(?:contribut(?:ing|e|ions?)|pull\s+requests?|issues?|license|licen[cs]e|sponsor(?:s|ing)?|donate|support\s+(?:the\s+)?project|star\s+(?:the\s+)?repo|fork\s+this|贡献|许可证|开源协议|赞助|捐赠)/i;

function cleanInlineMarkdown(input: string): string {
  let text = input.replace(/\r\n/g, '\n');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|noscript|iframe|object|embed)\b[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  text = text.replace(/!\[[^\]]*\]\[[^\]]*\]/g, ' ');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  text = text.replace(/<a\b[^>]*>(.*?)<\/a>/gi, '$1');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeHtmlEntities(text);
  text = text.replace(/`([^`\n]+)`/g, '$1');
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(\*|_)([^*_\n]+)\1/g, '$2');
  text = text.replace(/~~(.*?)~~/g, '$1');
  text = text.replace(/^\s{0,3}>\s?/gm, '');
  text = text.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/gm, '');
  text = text.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '');
  text = text.replace(/[ \t]+/g, ' ');
  return text.trim();
}

function normalizeTitle(title: string): string {
  return cleanInlineMarkdown(title)
    .replace(/^[\d一二三四五六七八九十]+[.、)\s-]+/, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[：:]\s*$/, '')
    .trim();
}

function stripMarkdownForParsing(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n');
  text = text.replace(/^---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, '');
  // Keep headings/list marker structure while removing fenced code and HTML noise.
  text = text.replace(/```[\s\S]*?```/g, '\n');
  text = text.replace(/~~~[\s\S]*?~~~/g, '\n');
  text = text.replace(/<!--[\s\S]*?-->/g, '\n');
  text = text.replace(/<(script|style|noscript|iframe|object|embed)\b[\s\S]*?<\/\1>/gi, '\n');
  text = text.replace(/^>\s*\[!(?:CAUTION|WARNING)\][^\n]*(?:\n>[^\n]*)*/gim, '\n');
  return text;
}

function normalizeBlockHtml(input: string): string {
  return input.replace(/<\/?(?:p|div|h[1-6]|br|li|tr|td|th|table|picture|source|img|kbd)\b[^>]*>/gi, '\n\n');
}

function extractPreHeadingText(markdown: string): string {
  const lines = stripMarkdownForParsing(markdown).split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s{0,3}#{1,6}\s+/.test(line)) break;
    if (i + 1 < lines.length && line.trim() && !/^\s*[-*+]\s+/.test(line) && /^\s*(=+|-+)\s*$/.test(lines[i + 1]!)) break;
    out.push(line);
  }
  return out.join('\n');
}

function parseHeadingBlocks(markdown: string): HeadingBlock[] {
  const lines = stripMarkdownForParsing(markdown).split('\n');
  const flat: { level: number; title: string; start: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const atx = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (atx) {
      const title = normalizeTitle(atx[2] ?? '');
      if (title) flat.push({ level: atx[1]!.length, title, start: i });
      continue;
    }
    if (i + 1 < lines.length && line.trim() && !/^\s*[-*+]\s+/.test(line) && /^\s*(=+|-+)\s*$/.test(lines[i + 1]!)) {
      const title = normalizeTitle(line);
      const seen = flat[flat.length - 1];
      if (title && !(seen && seen.start === i)) {
        flat.push({ level: lines[i + 1]!.trim().startsWith('=') ? 1 : 2, title, start: i });
        i++;
      }
    }
  }
  const roots: HeadingBlock[] = [];
  const stack: HeadingBlock[] = [];
  for (let index = 0; index < flat.length; index++) {
    const current = flat[index]!;
    const nextStart = flat[index + 1]?.start ?? lines.length;
    const bodyStart = current.start + 1;
    const body = lines
      .slice(bodyStart, nextStart)
      .filter((line) => !/^\s*(=+|-+)\s*$/.test(line))
      .join('\n');
    const block: HeadingBlock = { level: current.level, title: current.title, body, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.level >= block.level) stack.pop();
    if (stack.length === 0) roots.push(block);
    else stack[stack.length - 1]!.children.push(block);
    stack.push(block);
  }
  return roots;
}

function isBadgeOrMediaLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^!\[[^\]]*\]\([^)]*\)$/.test(trimmed) && /badge|shields\.io|badgen|codecov|travis|workflow|actions|star-history|contrib\.rocks|opencollective|ko-fi|patreon|snyk|sonar/i.test(trimmed)) return true;
  if (/^\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)$/.test(trimmed) && /badge|shields\.io|github\.com\/[^/]+\/[^/]+\/actions|workflow/i.test(trimmed)) return true;
  if (/^<\/?(?:p|div|h[1-6]|a|img|table|tr|td|picture|source|br)\b/i.test(trimmed)) {
    const text = cleanInlineMarkdown(trimmed);
    if (!/[\p{L}\p{N}]/u.test(text)) return true;
  }
  if (/^[-*_]{3,}$/.test(trimmed)) return true;
  return false;
}

function isNavigationLine(rawLine: string, text: string): boolean {
  const hasSeparator = /[|·•]/.test(text);
  const markdownLinks = (rawLine.match(/\[[^\]]*\]\([^)]*\)/g) ?? []).length;
  const htmlLinks = (rawLine.match(/<a\b/gi) ?? []).length;
  const linkCount = markdownLinks + htmlLinks;
  if (linkCount >= 2 && hasSeparator && !/[。！？.!?]$/.test(text)) return true;
  if (linkCount >= 3 && hasSeparator) return true;
  if (linkCount >= 1 && hasSeparator && text.length <= 40 && !/[。！？.!?]/.test(text)) return true;
  if (/README[-_.][A-Za-z]{2,}/i.test(rawLine) && hasSeparator) return true;
  if (text.length <= 180 && hasSeparator && text.split(/[|·•]/).length >= 3 && !/[。！？]$/.test(text)) {
    const languageTokens = text.match(/\b(?:English|Chinese|Deutsch|Français|Español|日本語|한국어|Русский|Українська|Português|Italiano|Polski|Nederlands|Magyar|česky|فارسی|العربي|Tiếng Việt|Ελληνικά|Suomi|Indonesian|Esperanto|中文|繁體)\b/gi) ?? [];
    if (languageTokens.length >= 2) return true;
    if (text.length <= 80 && linkCount >= 2) return true;
  }
  return false;
}

function isMetadataLine(line: string): boolean {
  const trimmed = line.trim();
  if (/^\[[^\]]+\]:\s*\S+/.test(trimmed)) return true;
  const text = cleanInlineMarkdown(line);
  if (!text) return true;
  if (/^\[!\w+\]$/.test(text)) return true;
  if (/^(?:免责声明|disclaimer|声明|warning|caution)\s*[:：]?/i.test(text)) return true;
  if (JUNK_LINE_RE.test(text)) return true;
  if (/shields\.io|badge|github\.com\/.*\/workflows|npmjs\.com/i.test(line) && text.length <= 240 && !/[\u4e00-\u9fff]/.test(text)) return true;
  if (isNavigationLine(line, text)) return true;
  if (/^(?:English|中文|简体中文|繁體中文|日本語|한국어|Español|Français|Deutsch|Português|Русский)(?:\s*[·•|/]\s*(?:English|中文|简体中文|繁體中文|日本語|한국어|Español|Français|Deutsch|Português|Русский))*$/i.test(text)) return true;
  if (/^(?:stars?|forks?|watchers?|license|license:|licence|version|npm|downloads?)\s*[:：]?\s*[\d,.kKmM]+/i.test(text)) return true;
  if (/^(?:[⭐🌟✨🚀🔥📦🔧🛠]+\s*)+/.test(text) && text.length < 12) return true;
  return false;
}

function cleanLineToText(line: string): string {
  if (isBadgeOrMediaLine(line)) return '';
  const cleaned = cleanInlineMarkdown(line).replace(/\s+/g, ' ').trim();
  if (!cleaned || isMetadataLine(line)) return '';
  return cleaned;
}

function joinProseLines(lines: string[]): string {
  let out = '';
  for (const line of lines) {
    const text = cleanLineToText(line);
    if (!text) continue;
    if (!out) {
      out = text;
      continue;
    }
    const cjkEnd = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]$/.test(out);
    const cjkStart = /^[\u3400-\u9fff]/.test(text);
    out += cjkEnd && cjkStart ? text : ` ${text}`;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function splitParagraphs(body: string): string[] {
  const lines = normalizeBlockHtml(body.replace(/\r\n/g, '\n')).split('\n');
  const paragraphs: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const joined = joinProseLines(current);
    current = [];
    if (joined) paragraphs.push(joined);
  };
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      flush();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^\s*#{1,6}\s+/.test(line)) {
      flush();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (isBadgeOrMediaLine(line)) {
      flush();
      continue;
    }
    if (/^\s{0,3}(?:[-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return paragraphs;
}

function collectSectionTextMarks(body: string): string[] {
  const lines = normalizeBlockHtml(body.replace(/\r\n/g, '\n')).split('\n');
  const out: string[] = [];
  let inFence = false;
  let currentBullet: string[] | null = null;
  const flushBullet = () => {
    if (!currentBullet) return;
    const text = joinProseLines(currentBullet);
    currentBullet = null;
    if (text) out.push(text);
  };
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      flushBullet();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^\s*#{1,6}\s+/.test(line)) {
      flushBullet();
      continue;
    }
    if (!line.trim()) {
      flushBullet();
      continue;
    }
    if (isBadgeOrMediaLine(line)) {
      flushBullet();
      continue;
    }
    const bullet = /^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/.exec(line);
    if (bullet) {
      flushBullet();
      currentBullet = [bullet[1] ?? ''];
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushBullet();
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cleanInlineMarkdown(cell).trim());
      if (cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === '')) continue;
      if (cells.length >= 1 && cells[0]) {
        const first = cells[0];
        if (/^(?:feature|name|item|function|capability|功能|特性)$/i.test(first)) continue;
        const second = cells[1] && !/^(?:status|stable|beta|alpha|yes|no|✅|✔|状态)$/i.test(cells[1]) ? cells[1] : '';
        out.push(second ? `${first}：${second}` : first);
      }
      continue;
    }
    if (currentBullet) {
      currentBullet.push(line);
    } else {
      // Emit bold-lead or standalone lines as separate candidates when the section is list-like.
      const cleaned = cleanLineToText(line);
      if (cleaned) out.push(cleaned);
    }
  }
  flushBullet();
  // De-duplicate and filter low-value lines.
  return out.filter((item, index) => {
    if (item.length < 2 || item.length > 360) return false;
    if (JUNK_LINE_RE.test(item)) return false;
    if (isMetadataLine(item)) return false;
    return out.indexOf(item) === index;
  });
}

function flattenBlocks(blocks: HeadingBlock[]): HeadingBlock[] {
  const out: HeadingBlock[] = [];
  const visit = (block: HeadingBlock) => {
    out.push(block);
    for (const child of block.children) visit(child);
  };
  for (const block of blocks) visit(block);
  return out;
}

function findMatchingBlocks(blocks: HeadingBlock[], matcher: RegExp, excluded: string[] = []): HeadingBlock[] {
  const result: HeadingBlock[] = [];
  const visit = (block: HeadingBlock, ancestorExcluded: boolean) => {
    const selfExcluded = EXCLUDED_HEADING_RE.test(block.title) && !matcher.test(block.title);
    const nextAncestorExcluded = ancestorExcluded || selfExcluded || EXCLUDED_HEADING_RE.test(block.title);
    if (!ancestorExcluded && !selfExcluded && !excluded.some((title) => title === block.title) && matcher.test(block.title)) {
      result.push(block);
    }
    for (const child of block.children) visit(child, nextAncestorExcluded);
  };
  for (const block of blocks) visit(block, false);
  return result;
}

function findIntroSection(blocks: HeadingBlock[]): HeadingBlock | null {
  const all = flattenBlocks(blocks);
  for (const block of all) {
    if (EXCLUDED_HEADING_RE.test(block.title)) continue;
    if (INTRO_HEADING_RE.test(block.title)) return block;
  }
  return null;
}

function pickSummaryParagraph(paragraphs: string[]): string {
  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (trimmed.length < 12) continue;
    if (trimmed.length < 24 && !/[。.!！?？;；:：,，]/.test(trimmed)) continue;
    if (/^\[[^\]]+\]:\s*\S+/.test(trimmed)) continue;
    if (/[:：]\s*$/.test(trimmed) && trimmed.length < 180) continue;
    if ((trimmed.match(/https?:\/\//g) ?? []).length >= 2) continue;
    if (/^(?:see|check|view|read|look at|visit|click|fork|star|download|install|open|与我们交流|join|follow us)\b/i.test(trimmed) && trimmed.length < 120) continue;
    if (/^https?:\/\//i.test(trimmed)) continue;
    if (/^[^\p{L}\p{N}]+$/u.test(trimmed)) continue;
    if (/^(?:免责声明|disclaimer)\b/i.test(trimmed)) continue;
    if (/^\[(?:!|x|\s)\]$/i.test(trimmed)) continue;
    return truncatedSanitize(trimmed);
  }
  return '';
}

function truncatedSanitize(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/\[[^\]]*\]\([^)]*\)/g, (match) => match.replace(/^\[([^\]]*)\]\([^)]*\)$/, '$1'))
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateAtSentence(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const sliced = trimmed.slice(0, maxChars);
  const cutAt = Math.max(
    sliced.lastIndexOf('。'),
    sliced.lastIndexOf('！'),
    sliced.lastIndexOf('？'),
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf('! '),
    sliced.lastIndexOf('? '),
    sliced.lastIndexOf('；'),
    sliced.lastIndexOf('; '),
  );
  const minKeep = Math.floor(maxChars * 0.55);
  if (cutAt >= minKeep) {
    const end = /[.!?]/.test(sliced[cutAt] ?? '') ? cutAt + 1 : cutAt + 1;
    return sliced.slice(0, end).trim();
  }
  const boundary = Math.max(sliced.lastIndexOf(' '), sliced.lastIndexOf('，'), sliced.lastIndexOf(','));
  const cut = boundary >= minKeep ? sliced.slice(0, boundary) : sliced;
  return `${cut.trimEnd()}…`;
}

function cleanDescription(description: string | null | undefined): string {
  if (!description) return '';
  const cleaned = cleanInlineMarkdown(description.replace(/\s+/g, ' '));
  if (!cleaned || cleaned.length < 4) return '';
  const sentences = cleaned
    .split(/(?<=[。！？.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !METADATA_SENTENCE_RE.test(sentence));
  const joined = sentences.join(' ').trim();
  if (!joined) return '';
  return truncateAtSentence(joined, MAX_SUMMARY_CHARS);
}

function stripLeadingDecorations(text: string): string {
  return text
    .replace(/^[\s\-*+•·●▪▫⭐🌟✨🚀🔥📦🔧🛠✅✔️❌⚠️💡🎯📌]+/u, '')
    .replace(/^\[[ xX✓]\]\s+/, '')
    .trim();
}

function boundarySlice(text: string, maxChars: number, ellipsis = true): { head: string; tail: string } {
  if (text.length <= maxChars) return { head: text, tail: '' };
  const slice = text.slice(0, maxChars);
  const cjkBoundary = Math.max(slice.lastIndexOf('，'), slice.lastIndexOf('、'), slice.lastIndexOf('；'), slice.lastIndexOf('。'), slice.lastIndexOf('：'));
  const wordBoundary = slice.lastIndexOf(' ');
  const cut = Math.max(cjkBoundary >= Math.floor(maxChars * 0.4) ? cjkBoundary : -1, wordBoundary >= Math.floor(maxChars * 0.4) ? wordBoundary : -1);
  const end = cut > 0 ? cut : maxChars;
  const head = `${slice.slice(0, end).trimEnd()}${ellipsis && end < text.length ? '…' : ''}`;
  const tail = text.slice(end).replace(/^[\s,，;；:：、-]+/, '').trimStart();
  return { head, tail };
}

function splitItemNameDetail(raw: string, maxName: number = MAX_ITEM_NAME): ExtractionItem | null {
  let text = stripLeadingDecorations(cleanInlineMarkdown(raw));
  if (!text) return null;
  if (text.length < 2) return null;
  if (JUNK_LINE_RE.test(text) || DEPENDENCY_ITEM_RE.test(text) || CONTRIBUTION_ITEM_RE.test(text)) return null;
  const boldLead = /^\*\*(.+?)\*\*\s*[:：\-—–]\s*(.+)$/.exec(raw.trim()) ?? /^__(.+?)__\s*[:：\-—–]\s*(.+)$/.exec(raw.trim());
  if (boldLead) {
    const nameRaw = stripLeadingDecorations(cleanInlineMarkdown(boldLead[1] ?? ''));
    const detailRaw = cleanInlineMarkdown(boldLead[2] ?? '');
    if (nameRaw && detailRaw) {
      return {
        name: boundarySlice(nameRaw, maxName, false).head.slice(0, maxName),
        detail: boundarySlice(detailRaw, MAX_ITEM_DETAIL).head.slice(0, MAX_ITEM_DETAIL),
      };
    }
  }
  const colon = /^([^：:]{2,48})[：:]\s*(.+)$/.exec(text);
  if (colon && !/[，,。.!?！？；;]/.test(colon[1] ?? '')) {
    return {
      name: boundarySlice((colon[1] ?? '').trim(), maxName, false).head.slice(0, maxName),
      detail: boundarySlice((colon[2] ?? '').trim(), MAX_ITEM_DETAIL).head.slice(0, MAX_ITEM_DETAIL),
    };
  }
  const dash = /^([^—–-]{2,40})\s+[—–-]\s+(.+)$/.exec(text);
  if (dash && !/[，,。.!?！？；;]/.test(dash[1] ?? '')) {
    return {
      name: boundarySlice((dash[1] ?? '').trim(), maxName, false).head.slice(0, maxName),
      detail: boundarySlice((dash[2] ?? '').trim(), MAX_ITEM_DETAIL).head.slice(0, MAX_ITEM_DETAIL),
    };
  }
  text = text.replace(/[。.!！?？;；]+$/, '').trim();
  if (!text) return null;
  if (text.length <= maxName) return { name: text, detail: '' };
  const sentenceMatch = /^(.{6,120}?[。.!！?？])(?:\s+|$)(.+)$/.exec(text);
  if (sentenceMatch && (sentenceMatch[1] ?? '').length <= maxName) {
    const name = (sentenceMatch[1] ?? '').trim();
    const rest = (sentenceMatch[2] ?? '').trim();
    return {
      name: name.slice(0, maxName),
      detail: rest ? boundarySlice(rest, MAX_ITEM_DETAIL).head.slice(0, MAX_ITEM_DETAIL) : '',
    };
  }
  const split = boundarySlice(text, maxName, false);
  const detail = split.tail.trim();
  return {
    name: split.head.slice(0, maxName).trim(),
    detail: detail ? boundarySlice(detail, MAX_ITEM_DETAIL).head.slice(0, MAX_ITEM_DETAIL) : '',
  };
}

function parseItemsFromBlocks(blocks: HeadingBlock[], maxName: number, limit: number): ExtractionItem[] {
  const raw: string[] = [];
  for (const block of blocks) {
    const lines = collectSectionTextMarks(block.body);
    raw.push(...lines);
    // Feature/Highlight headings sometimes use nested subheadings as items.
    if (lines.length === 0) {
      for (const child of block.children) {
        const childBody = collectSectionTextMarks(child.body);
        if (childBody.length > 0) raw.push(`${child.title}：${childBody.join('；')}`);
        else raw.push(child.title);
      }
    }
  }
  const result: ExtractionItem[] = [];
  for (const item of raw) {
    const parsed = splitItemNameDetail(item, maxName);
    if (!parsed) continue;
    if (parsed.name.length < 2) continue;
    if (parsed.detail && parsed.detail.length > MAX_ITEM_DETAIL) {
      parsed.detail = truncateAtSentence(parsed.detail, MAX_ITEM_DETAIL);
    }
    if (result.some((existing) => comparable(`${existing.name} ${existing.detail}`).includes(comparable(parsed.name)) || comparable(parsed.name).includes(comparable(existing.name)))) continue;
    result.push(parsed);
    if (result.length >= limit) break;
  }
  return result;
}

function comparable(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').trim();
}

function nearDuplicate(a: string, b: string): boolean {
  const x = comparable(a);
  const y = comparable(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const shorter = x.length <= y.length ? x : y;
  const longer = x.length <= y.length ? y : x;
  return shorter.length >= 6 && longer.includes(shorter);
}

function dedupeAgainst(items: ExtractionItem[], already: string[]): ExtractionItem[] {
  const out: ExtractionItem[] = [];
  for (const item of items) {
    const text = `${item.name} ${item.detail}`.trim();
    if (already.some((known) => nearDuplicate(text, known) || nearDuplicate(item.name, known))) continue;
    if (out.some((existing) => nearDuplicate(text, `${existing.name} ${existing.detail}`))) continue;
    out.push(item);
  }
  return out;
}

function inferTopics(repoTopics: string[], category: CategoryConfig): string[] {
  const topics: string[] = [];
  for (const raw of [...repoTopics, ...category.topics]) {
    const slug = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff+#.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    if (slug && !topics.includes(slug)) topics.push(slug);
    if (topics.length >= 8) break;
  }
  return topics;
}

function taglineFrom(summary: string, fallbackDescription: string, repoName: string): string {
  const source = summary || fallbackDescription || repoName;
  const first = source.split(/(?<=[。！？.!?])\s*/)[0]?.trim() || source;
  if (first.length <= CONTENT_LIMITS.taglineZh) return first;
  const cut = first.slice(0, CONTENT_LIMITS.taglineZh - 1);
  const boundary = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('，'), cut.lastIndexOf(','));
  return `${(boundary >= 12 ? cut.slice(0, boundary) : cut).trimEnd()}…`;
}

/**
 * Deterministic project profile extraction from repository metadata and README.
 * It never calls an LLM and never invents capabilities that are absent from sources.
 */
export function extractProjectContent(input: ProjectExtractionInput): ExtractedProjectContent {
  const repoName = input.repo.full_name.split('/').pop() || input.repo.full_name;
  const primaryLanguage = input.readmeLanguage || detectReadmeLanguage(input.readmeMarkdown).language;
  const nativeZh = input.nativeZhMarkdown?.trim() ? input.nativeZhMarkdown : null;
  const useNativeZh = Boolean(nativeZh && detectReadmeLanguage(nativeZh).language === 'zh');
  const sourceMarkdown = useNativeZh ? nativeZh! : input.readmeMarkdown || '';
  const sourcePath = useNativeZh ? input.nativeZhPath ?? null : input.readmePath ?? null;
  const sourceLanguage = useNativeZh ? 'zh' : primaryLanguage;
  const blocks = parseHeadingBlocks(sourceMarkdown);
  const warnings: string[] = [];
  const ignoredHeadings: string[] = [];
  for (const block of flattenBlocks(blocks)) {
    if (EXCLUDED_HEADING_RE.test(block.title)) ignoredHeadings.push(block.title);
  }

  const introBlock = findIntroSection(blocks);
  const introParagraphs = introBlock ? splitParagraphs(introBlock.body) : [];
  const introFromSection = pickSummaryParagraph(introParagraphs);
  const flatBlocks = flattenBlocks(blocks);
  const preambleMarkdown = flatBlocks[0]?.level === 1 ? flatBlocks[0].body : extractPreHeadingText(sourceMarkdown);
  const preambleParagraphs = splitParagraphs(preambleMarkdown);
  const preamble = pickSummaryParagraph(preambleParagraphs);
  const description = cleanDescription(input.repo.description);

  let summary = '';
  let summarySource: ProjectExtractionSource = { kind: 'none', path: sourcePath, heading: null, language: null };
  if (sourceLanguage === 'zh') {
    if (introFromSection) {
      summary = truncateAtSentence(introFromSection, MAX_SUMMARY_CHARS);
      summarySource = { kind: 'readme_intro', path: sourcePath, heading: introBlock?.title ?? null, language: 'zh' };
    } else if (preamble) {
      summary = truncateAtSentence(preamble, MAX_SUMMARY_CHARS);
      summarySource = { kind: 'readme_preamble', path: sourcePath, heading: null, language: 'zh' };
    } else if (description && detectReadmeLanguage(description).language === 'zh') {
      summary = description;
      summarySource = { kind: 'github_description', path: null, heading: null, language: 'zh' };
    } else if (description) {
      summary = description;
      summarySource = { kind: 'github_description', path: null, heading: null, language: detectReadmeLanguage(description).language };
    }
  } else {
    if (description) {
      summary = description;
      summarySource = { kind: 'github_description', path: null, heading: null, language: detectReadmeLanguage(description).language };
    } else if (introFromSection) {
      summary = truncateAtSentence(introFromSection, MAX_SUMMARY_CHARS);
      summarySource = { kind: 'readme_intro', path: sourcePath, heading: introBlock?.title ?? null, language: sourceLanguage };
    } else if (preamble) {
      summary = truncateAtSentence(preamble, MAX_SUMMARY_CHARS);
      summarySource = { kind: 'readme_preamble', path: sourcePath, heading: null, language: sourceLanguage };
    }
  }
  if (!summary) warnings.push('summary_missing');
  if (summary && detectReadmeLanguage(summary).language === 'en' && sourceLanguage === 'zh') warnings.push('summary_not_chinese');

  const highlightBlocks = findMatchingBlocks(blocks, HIGHLIGHT_HEADING_RE, introBlock ? [introBlock.title] : []);
  const featureBlocks = findMatchingBlocks(blocks, FEATURE_HEADING_RE, introBlock ? [introBlock.title] : []);
  let highlightSourceBlock = highlightBlocks[0] ?? null;
  const featureSourceBlock = featureBlocks[0] ?? null;
  const rawHighlights = parseItemsFromBlocks(highlightBlocks, MAX_ITEM_NAME, MAX_HIGHLIGHTS);
  const rawFeatures = parseItemsFromBlocks(featureBlocks, MAX_ITEM_NAME, MAX_FEATURES);
  let highlights = dedupeAgainst(rawHighlights, summary ? [summary] : []);
  const highlightTexts = highlights.map((item) => `${item.name} ${item.detail}`);
  let features = dedupeAgainst(rawFeatures, [...(summary ? [summary] : []), ...highlightTexts]);
  features = features.slice(0, MAX_FEATURES);
  if (highlights.length > 0 && features.length > 0) {
    features = features.filter((feature) => !highlights.some((highlight) => nearDuplicate(`${feature.name} ${feature.detail}`, `${highlight.name} ${highlight.detail}`)));
  }
  if (highlights.length === 0 && features.length === 0 && introBlock && introBlock.children.length >= 2) {
    const childItems: ExtractionItem[] = [];
    for (const child of introBlock.children) {
      const childText = pickSummaryParagraph(splitParagraphs(child.body));
      if (!childText) continue;
      childItems.push({
        name: boundarySlice(child.title, MAX_ITEM_NAME, false).head.slice(0, MAX_ITEM_NAME),
        detail: boundarySlice(childText, Math.min(MAX_ITEM_DETAIL, 160)).head,
      });
      if (childItems.length >= MAX_HIGHLIGHTS) break;
    }
    highlights = dedupeAgainst(childItems, summary ? [summary] : []);
    if (highlights.length > 0) highlightSourceBlock = introBlock;
  }
  if (highlights.length === 0 && features.length >= 3) {
    const promoteCount = features.length >= 4 ? 2 : 1;
    highlights = features.slice(0, promoteCount);
    features = features.slice(promoteCount);
    highlightSourceBlock = featureSourceBlock;
    warnings.push('highlights_promoted_from_features');
  }
  if (highlights.length === 0) warnings.push('highlights_missing');
  if (features.length === 0) warnings.push('features_missing');

  const categorySlug = inferCategorySlug({
    categoryHint: input.categoryHint ?? undefined,
    topics: input.repo.topics,
    language: input.repo.language,
  });
  const category = CATEGORY_BY_SLUG[categorySlug] ?? CATEGORY_BY_SLUG[DEFAULT_CATEGORY_SLUG]!;
  const topics = inferTopics(input.repo.topics, category);
  const techStack = [input.repo.language, ...input.repo.topics].filter((item): item is string => Boolean(item && item.trim())).slice(0, CONTENT_LIMITS.maxTechStack);
  const title = repoName.slice(0, CONTENT_LIMITS.titleZh) || input.repo.full_name.slice(0, CONTENT_LIMITS.titleZh);
  const confidence = summary ? (highlights.length + features.length > 0 ? 0.86 : 0.72) : 0.4;

  const meta: ProjectExtractionMeta = {
    version: PROJECT_EXTRACTION_VERSION,
    used_native_zh: useNativeZh,
    source_path: sourcePath,
    source_language: sourceLanguage,
    summary_source: summarySource,
    highlights_source: {
      kind: highlights.length > 0 ? 'readme_section' : 'none',
      path: sourcePath,
      heading: highlightSourceBlock?.title ?? null,
      language: sourceLanguage,
      count: highlights.length,
    },
    features_source: {
      kind: features.length > 0 ? 'readme_section' : 'none',
      path: sourcePath,
      heading: featureSourceBlock?.title ?? null,
      language: sourceLanguage,
      count: features.length,
    },
    ignored_headings: ignoredHeadings.slice(0, 30),
    warnings,
  };

  return {
    title,
    tagline: taglineFrom(summary, description, repoName),
    summary,
    features,
    highlights,
    useCases: [],
    audience: [],
    techStack,
    category: category.nameZh,
    categorySlug,
    topics,
    confidence,
    meta,
  };
}

export { PROJECT_EXTRACTION_VERSION as EXTRACTION_VERSION, SCHEMA_VERSION as PROJECT_EXTRACTION_SCHEMA_VERSION };
