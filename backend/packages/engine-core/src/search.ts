import { buildFtsMatchExpression, buildQueryTokens, buildSafeLikePattern, buildSearchTokens } from '../../domain/src/text.ts';

export interface SearchDocument {
  title_zh: string;
  tagline_zh: string;
  summary_zh: string;
  full_name: string;
  category?: string | null;
  topics?: string[];
}

export function buildSearchDocumentFields(doc: SearchDocument): { search_tokens: string } {
  return {
    search_tokens: buildSearchTokens(doc.title_zh, doc.tagline_zh, doc.summary_zh, doc.full_name, doc.category, ...(doc.topics ?? [])),
  };
}

export interface PreparedSearchQuery {
  mode: 'fts' | 'like' | 'none';
  ftsExpr: string | null;
  likePattern: string | null;
  tokens: string[];
}

export function prepareSearchQuery(query: string): PreparedSearchQuery {
  const trimmed = query.trim();
  if (!trimmed) return { mode: 'none', ftsExpr: null, likePattern: null, tokens: [] };
  const { tokens } = buildQueryTokens(trimmed);
  const likePattern = buildSafeLikePattern(trimmed);
  if (tokens.length > 0) {
    return { mode: 'fts', ftsExpr: buildFtsMatchExpression(tokens), likePattern, tokens };
  }
  return likePattern ? { mode: 'like', ftsExpr: null, likePattern, tokens: [] } : { mode: 'none', ftsExpr: null, likePattern: null, tokens: [] };
}
