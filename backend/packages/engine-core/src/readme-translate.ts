// Unicode brackets U+27E6/U+27E7 are preserved far more reliably by translation models than ASCII tokens.
const TOKEN_PATTERN = /⟦[BILT]\d+⟧/g;
const TOKEN_SPLIT_PATTERN = /(⟦[BILT]\d+⟧)/g;
const SINGLE_TOKEN_PATTERN = /^⟦[BILT]\d+⟧$/;

export interface MarkdownTranslationChunking {
  protectedText: string;
  tokens: Map<string, string>;
  chunks: string[];
}

/**
 * Mask code blocks, inline code, images, URLs and raw HTML so a translation model can only
 * rewrite natural-language prose. Placeholders are restored verbatim afterwards.
 */
export function protectMarkdown(markdown: string): { text: string; tokens: Map<string, string> } {
  const tokens = new Map<string, string>();
  let counter = 0;
  const put = (kind: 'BLOCK' | 'INLINE' | 'LINK' | 'TAG', value: string): string => {
    const token = `⟦${kind[0]}${counter++}⟧`;
    tokens.set(token, value);
    return token;
  };
  let text = markdown.replace(/\r\n/g, '\n');

  text = text.replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1?\2[ \t]*$/gm, (match, indent: string) => put('BLOCK', match));
  text = text.replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?\1/g, (match) => put('BLOCK', match));
  text = text.replace(/<!--[\s\S]*?-->/g, (match) => put('TAG', match));
  text = text.replace(/<[^>\n]+>/g, (match) => put('TAG', match));
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, (match) => put('BLOCK', match));
  text = text.replace(/!\[[^\]]*\]\[[^\]]*\]/g, (match) => put('BLOCK', match));
  text = text.replace(/`[^`\n]+`/g, (match) => put('INLINE', match));
  text = text.replace(/\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g, (match, inner: string) => (inner.trim().length > 0 ? `](${put('LINK', inner)})` : match));
  text = text.replace(/^\s{0,3}\[[^\]]+\]:\s*\S+.*$/gm, (match) => put('LINK', match));
  text = text.replace(/\bhttps?:\/\/[^\s<>()]+/g, (match) => put('LINK', match));
  text = text.replace(/\bwww\.[^\s<>()]+\.[A-Za-z]{2,}[^\s<>()]*/g, (match) => put('LINK', match));

  return { text, tokens };
}

export function restoreMarkdown(text: string, tokens: Map<string, string>): string {
  let restored = text;
  for (const [token, value] of tokens) restored = restored.split(token).join(value);
  return restored;
}

function splitLongSegment(segment: string, maxChars: number): string[] {
  if (segment.length <= maxChars) return [segment];
  const parts: string[] = [];
  const pieces = segment.split(TOKEN_SPLIT_PATTERN);
  let current = '';
  const flush = () => {
    if (current.trim()) parts.push(current);
    current = '';
  };
  for (const piece of pieces) {
    if (!piece) continue;
    if (piece.length > maxChars && !SINGLE_TOKEN_PATTERN.test(piece)) {
      flush();
      let remaining = piece;
      while (remaining.length > maxChars) {
        let cut = remaining.lastIndexOf('\n', maxChars);
        if (cut < Math.floor(maxChars * 0.5)) cut = remaining.lastIndexOf(' ', maxChars);
        if (cut < Math.floor(maxChars * 0.5)) cut = maxChars;
        parts.push(remaining.slice(0, cut + (remaining[cut] === '\n' ? 1 : 0)));
        remaining = remaining.slice(cut + (remaining[cut] === '\n' ? 1 : 0));
      }
      current = remaining;
    } else if (current.length + piece.length > maxChars) {
      flush();
      current = piece;
    } else {
      current += piece;
    }
  }
  flush();
  return parts;
}

export function chunkProtectedMarkdown(protectedText: string, maxChars = 1800): string[] {
  const paragraphs = protectedText.split(/(\n{2,})/);
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (!paragraph) continue;
    if (/⟦T\d+⟧/.test(paragraph) && !/⟦[BIL]\d+⟧/.test(paragraph) && !hasTranslatableText(paragraph)) {
      if (current.trim()) chunks.push(current);
      current = '';
      chunks.push(paragraph);
      continue;
    }
    if (current.length + paragraph.length > maxChars && current.trim()) {
      chunks.push(current);
      current = '';
    }
    if (paragraph.length > maxChars) {
      for (const part of splitLongSegment(paragraph, maxChars)) {
        if (current.length + part.length > maxChars && current.trim()) {
          chunks.push(current);
          current = '';
        }
        if (part.length >= maxChars) {
          if (current.trim()) {
            chunks.push(current);
            current = '';
          }
          chunks.push(part);
        } else {
          current += part;
        }
      }
    } else {
      current += paragraph;
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks.filter((chunk) => chunk.trim().length > 0);
}

export function prepareMarkdownTranslation(markdown: string, maxChars = 1800): MarkdownTranslationChunking {
  const { text, tokens } = protectMarkdown(markdown);
  return { protectedText: text, tokens, chunks: chunkProtectedMarkdown(text, maxChars) };
}

export function hasTranslatableText(chunk: string): boolean {
  const stripped = chunk.replace(TOKEN_PATTERN, ' ').replace(/[\s|*_~#>=\-[\]().,:;!?/\\]+/g, '');
  TOKEN_PATTERN.lastIndex = 0;
  return stripped.length > 0;
}

export function missingTokens(sourceChunk: string, translatedChunk: string): string[] {
  const present = new Set(translatedChunk.match(TOKEN_PATTERN) ?? []);
  TOKEN_PATTERN.lastIndex = 0;
  const required = sourceChunk.match(TOKEN_PATTERN) ?? [];
  TOKEN_PATTERN.lastIndex = 0;
  return [...new Set(required)].filter((token) => !present.has(token));
}

/**
 * Translate protected Markdown chunks through a caller-supplied provider. No local strings are
 * invented: every translated chunk comes from the provider, and failures propagate to the caller.
 */
export async function translateMarkdownChunks(
  markdown: string,
  translateChunk: (chunk: string, index: number, total: number) => Promise<string>,
  options: { maxChars?: number; maxChunks?: number; maxMissingTokenRetries?: number } = {},
): Promise<{
  markdown: string;
  partial: boolean;
  chunksTotal: number;
  chunksTranslated: number;
  maxChars: number;
}> {
  const maxChars = Math.max(800, Math.min(options.maxChars ?? 1800, 8000));
  const maxChunks = Math.max(1, Math.min(options.maxChunks ?? 8, 24));
  const prepared = prepareMarkdownTranslation(markdown, maxChars);
  const total = prepared.chunks.length;
  if (total === 0) {
    return { markdown, partial: false, chunksTotal: 0, chunksTranslated: 0, maxChars };
  }
  const limit = Math.min(total, maxChunks);
  const retryLimit = Math.max(0, Math.min(options.maxMissingTokenRetries ?? 0, 2));
  const normalizeTranslation = (raw: string): string => {
    let value = raw.replace(/\r\n/g, '\n').trim();
    const wrapped = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/i.exec(value);
    if (wrapped) value = wrapped[1]!;
    return value;
  };
  const translateStrict = async (source: string, index: number): Promise<string> => {
    let translated = '';
    let missing: string[] = [];
    for (let attempt = 0; attempt <= retryLimit; attempt++) {
      translated = normalizeTranslation(await translateChunk(source, index, total));
      missing = missingTokens(source, translated);
      if (missing.length === 0) return translated;
    }
    throw new Error(`translation_lost_placeholders:${missing.slice(0, 3).join(',')}`);
  };
  let output = '';
  let translatedCount = 0;
  for (let index = 0; index < total; index++) {
    const chunk = prepared.chunks[index]!;
    if (index >= limit || !hasTranslatableText(chunk)) {
      output += chunk;
      continue;
    }
    let translated: string;
    try {
      translated = await translateStrict(chunk, index);
    } catch (error) {
      const lostPlaceholders = error instanceof Error && error.message.startsWith('translation_lost_placeholders');
      if (!lostPlaceholders || chunk.length <= 700) throw error;
      const parts = chunkProtectedMarkdown(chunk, Math.max(400, Math.floor(chunk.length / 2)));
      if (parts.length <= 1) throw error;
      let combined = '';
      for (const part of parts) {
        if (!hasTranslatableText(part)) {
          combined += part;
          continue;
        }
        const leading = /^\n*/.exec(part)?.[0] ?? '';
        const trailing = /\n*$/.exec(part)?.[0] ?? '';
        combined += leading + (await translateStrict(part, index)) + trailing;
      }
      if (missingTokens(chunk, combined).length > 0) throw error;
      translated = combined;
    }
    const leading = /^\n*/.exec(chunk)?.[0] ?? '';
    const trailing = /\n*$/.exec(chunk)?.[0] ?? '';
    output += leading + translated.trim() + trailing;
    translatedCount++;
  }
  return {
    markdown: restoreMarkdown(output, prepared.tokens),
    partial: total > limit,
    chunksTotal: total,
    chunksTranslated: translatedCount,
    maxChars,
  };
}
