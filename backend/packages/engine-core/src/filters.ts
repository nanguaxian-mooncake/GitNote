import { BLOCKLIST_KEYWORDS } from '../../domain/src/config.ts';
import type { GitHubRepo, SearchResultItem } from '../../domain/src/types.ts';

export interface BasicFilterResult {
  pass: boolean;
  isNonProject: boolean;
  needsReview: boolean;
  reasons: string[];
}

const AWESOME_NAME_RE = /(^|[-_])awesome($|[-_])/i;
const CURATED_DESC_RE = /(curated list|awesome list|a list of resources|collection of resources)/i;
const BLOCK_TOPICS = new Set(['awesome', 'awesome-list', 'curated-list', 'roadmap', 'interview', 'tutorial', 'course', 'homework']);

export function applyBasicFilters(
  repo: Pick<GitHubRepo | SearchResultItem, 'description' | 'topics' | 'archived' | 'fork' | 'name' | 'full_name' | 'is_template'> & { topics?: string[] },
  blocklist: string[] = BLOCKLIST_KEYWORDS,
): BasicFilterResult {
  const reasons: string[] = [];
  const topics = (repo.topics ?? []).map((topic) => topic.toLowerCase());
  if (repo.archived) reasons.push('archived');
  if (repo.fork) reasons.push('fork');
  if (reasons.length > 0) return { pass: false, isNonProject: false, needsReview: false, reasons };

  const haystack = `${repo.name} ${repo.description ?? ''} ${topics.join(' ')}`.toLowerCase();
  const blocked = blocklist.find((keyword) => haystack.includes(keyword.toLowerCase()));
  let needsReview = false;
  if (blocked) {
    needsReview = true;
    reasons.push(`blocklist:${blocked}`);
  }

  let isNonProject = false;
  if (repo.is_template) {
    isNonProject = true;
    reasons.push('template');
  }
  if (AWESOME_NAME_RE.test(repo.name) || CURATED_DESC_RE.test(repo.description ?? '') || topics.some((topic) => BLOCK_TOPICS.has(topic))) {
    isNonProject = true;
    reasons.push('curated_list_or_non_project');
  }

  return { pass: true, isNonProject, needsReview, reasons };
}
