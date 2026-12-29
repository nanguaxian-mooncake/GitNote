export type TaskStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'dead';
export type ContentStatus = 'draft' | 'approved' | 'rejected' | 'superseded' | 'failed';
export type Lifecycle = 'emerging' | 'active' | 'maintenance' | 'stable' | 'archived' | 'dormant';

export interface CategoryConfig {
  slug: string;
  nameZh: string;
  topics: string[];
  keywords: string[];
  color: string;
  sortOrder: number;
}

export interface ScoringConfig {
  version: number;
  weights: {
    value: number;
    activity: number;
    community: number;
    completeness: number;
    growth: number;
    presentation: number;
  };
  thresholds: {
    publishQuality: number;
    publishValue: number;
    emergingQuality: number;
    emergingGrowth: number;
    emergingCompleteness: number;
    stableQuality: number;
  };
  formulaNotes: string;
}

export interface GitHubRepo {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string; avatar_url?: string };
  html_url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  license: { spdx_id: string | null; name: string | null } | null;
  topics?: string[];
  default_branch?: string;
  stargazers_count: number;
  forks_count: number;
  subscribers_count?: number;
  watchers_count?: number;
  open_issues_count: number;
  archived: boolean;
  fork?: boolean;
  is_template?: boolean;
  created_at: string;
  updated_at: string;
  pushed_at: string | null;
  size?: number;
}

export interface GitHubRelease {
  tag_name: string;
  name: string | null;
  html_url: string;
  published_at: string | null;
  body: string | null;
  prerelease?: boolean;
  draft?: boolean;
}

export interface GitHubContributor {
  login: string;
  contributions: number;
  avatar_url?: string;
}

export interface SearchResultItem {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  html_url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  license: { spdx_id: string | null; name: string | null } | null;
  topics?: string[];
  default_branch?: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  archived: boolean;
  fork: boolean;
  is_template?: boolean;
  created_at: string;
  updated_at: string;
  pushed_at: string | null;
}

export interface TrendingRepo {
  owner: string;
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  language: string | null;
  stars_today: string | null;
}

export interface ImageCandidate {
  url: string;
  source_page: 'readme' | 'homepage' | 'github_og' | 'generated';
  priority: number;
  kind: 'screenshot' | 'demo' | 'banner' | 'generated';
  alt?: string;
  host: string;
}

export interface AiContentInput {
  repo: {
    full_name: string;
    description: string | null;
    homepage: string | null;
    language: string | null;
    topics: string[];
    license_spdx: string | null;
    stars: number;
    forks: number;
    created_at: string | null;
    pushed_at: string | null;
    archived: boolean;
    default_branch: string;
  };
  readme_excerpt: string;
  readme_headings?: string[];
  release_excerpt: string;
  files_summary: string[];
  image_notes: string[];
  category_hint: string;
}

export interface ContentHighlight {
  name: string;
  detail: string;
}

export interface AiContentOutput {
  title_zh: string;
  tagline_zh: string;
  summary_zh: string;
  features: { name: string; detail: string }[];
  highlights: ContentHighlight[];
  use_cases: string[];
  audience: string[];
  tech_stack: string[];
  category: string;
  topics: string[];
  reason_zh: string;
  value_evidence: string[];
  confidence: number;
}

export interface AiUsage {
  provider: string;
  model_id: string;
  tokens_in: number;
  tokens_out: number;
  cost_micros: number;
}

export interface AiResult {
  output: unknown;
  raw_text: string;
  usage: AiUsage;
}

export interface FeedCard {
  repo_id: string;
  full_name: string;
  title_zh: string;
  tagline_zh: string;
  category: string;
  category_slug: string;
  language: string | null;
  stars: number;
  forks: number;
  topics: string[];
  cover: {
    image_id: string | null;
    url: string;
    width: number | null;
    height: number | null;
    aspect_ratio: number | null;
    storage_mode: string;
  };
  images_count: number;
  license_spdx: string | null;
  repo_pushed_at: string | null;
  rank_reason: string[];
}
