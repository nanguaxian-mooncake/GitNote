const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]+/g;
const ASCII_WORD_RE = /[a-z0-9][a-z0-9+#._-]*/g;

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function cjkBigrams(value: string): string[] {
  const result: string[] = [];
  for (const match of value.matchAll(CJK_RE)) {
    const segment = match[0];
    for (let i = 0; i < segment.length - 1; i++) result.push(segment.slice(i, i + 2));
  }
  return result;
}

export function asciiWords(value: string): string[] {
  return [...value.toLowerCase().matchAll(ASCII_WORD_RE)].map((match) => match[0]).filter((word) => word.length > 0);
}

/** Tokens written into search_fts.search_tokens: Chinese bigrams + lowercase ASCII words + original text. */
export function buildSearchTokens(...parts: (string | null | undefined)[]): string {
  const text = parts.filter((part): part is string => Boolean(part)).join(' ');
  const tokens = new Set<string>();
  for (const word of asciiWords(text)) tokens.add(word);
  for (const bigram of cjkBigrams(text)) tokens.add(bigram);
  return [...tokens].join(' ');
}

export interface SearchQueryTokens {
  tokens: string[];
  singleCharOnly: boolean;
}

/** Convert a user query into FTS tokens; single-character Chinese/ASCII queries have no usable tokens. */
export function buildQueryTokens(query: string): SearchQueryTokens {
  const trimmed = query.trim();
  const tokens: string[] = [];
  for (const word of asciiWords(trimmed)) {
    if (word.length >= 1) tokens.push(word);
  }
  for (const bigram of cjkBigrams(trimmed)) {
    if (!tokens.includes(bigram)) tokens.push(bigram);
  }
  const unique = [...new Set(tokens)];
  const hasSingleCjk = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/.test(trimmed) && cjkBigrams(trimmed).length === 0;
  return { tokens: unique, singleCharOnly: unique.length === 0 && hasSingleCjk };
}

export function buildFtsMatchExpression(tokens: string[]): string {
  return tokens
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(' AND ');
}

export function escapeLike(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/** Returns a safe LIKE pattern (%...%) or null if it would exceed SQLite/D1's 50-byte pattern limit. */
export function buildSafeLikePattern(query: string, maxBytes = 50): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const pattern = `%${escapeLike(trimmed)}%`;
  return utf8ByteLength(pattern) <= maxBytes ? pattern : null;
}

export function truncateBytes(value: string, maxBytes: number): string {
  if (utf8ByteLength(value) <= maxBytes) return value;
  let result = '';
  for (const char of value) {
    if (utf8ByteLength(result + char) > maxBytes) break;
    result += char;
  }
  return result;
}
