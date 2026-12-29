import type { GitHubRepo, SearchResultItem } from '../../domain/src/types.ts';
import { BLOCKLIST_KEYWORDS } from '../../domain/src/config.ts';
import { daysBetween } from '../../domain/src/time.ts';
import { applyBasicFilters } from './filters.ts';
import { clamp, classifyLifecycle, computeActivityScore, computeCompletenessScore, computeCommunityScore, computeGrowthScore, round1 } from './scoring.ts';
import type { ScoreInputs } from './scoring.ts';

export const QUALITY_EVAL_VERSION = 'rules-v2';

export interface CandidateMetadataInput {
  full_name: string;
  name?: string;
  description: string | null;
  topics?: string[];
  archived: boolean;
  fork?: boolean;
  is_template?: boolean;
  stars: number;
  forks?: number;
  createdAt?: number | null;
  pushedAt?: number | null;
  hasLicense?: boolean;
  hasHomepage?: boolean;
  language?: string | null;
}

export interface CandidateMetadataAssessment {
  pass: boolean;
  score: number;
  isNonProject: boolean;
  needsReview: boolean;
  reasons: string[];
  flags: string[];
}

/**
 * Layer 1 discovery filter. It intentionally avoids star-only cutoffs: brand-new low-star
 * repositories pass when they carry basic project signals, and detailed evaluation happens later.
 */
export function assessCandidateMetadata(input: CandidateMetadataInput, now: number): CandidateMetadataAssessment {
  const basic = applyBasicFilters(
    {
      full_name: input.full_name,
      name: input.name ?? input.full_name.split('/')[1] ?? input.full_name,
      description: input.description,
      topics: input.topics ?? [],
      archived: input.archived,
      fork: Boolean(input.fork),
      is_template: Boolean(input.is_template),
    },
    BLOCKLIST_KEYWORDS,
  );
  const flags: string[] = [];
  const reasons = [...basic.reasons];
  if (basic.reasons.some((reason) => reason.startsWith('blocklist:'))) flags.push('blocklist');
  if (basic.isNonProject) flags.push('non_project');
  if (basic.needsReview) flags.push('needs_review');
  if (basic.reasons.includes('archived')) flags.push('archived');
  if (basic.reasons.includes('fork')) flags.push('fork');
  if (!input.description || input.description.trim().length < 6) flags.push('weak_description');
  if ((input.topics ?? []).length === 0) flags.push('no_topics');
  if (!input.hasLicense) flags.push('no_license');
  if (!input.hasHomepage) flags.push('no_homepage');
  const ageDays = input.createdAt ? (now - input.createdAt) / 86_400_000 : Infinity;
  if (ageDays <= 90) flags.push('new_project');
  const pushedDays = daysBetween(input.pushedAt, now);
  if (Number.isFinite(pushedDays) && pushedDays > 365) flags.push('stale');
  if (input.stars < 50) flags.push('low_stars');

  let score = 30;
  if (input.description && input.description.trim().length >= 12) score += 16;
  else if (input.description && input.description.trim().length >= 6) score += 8;
  if ((input.topics ?? []).length >= 1) score += 8;
  if ((input.topics ?? []).length >= 3) score += 5;
  if (input.hasLicense) score += 8;
  if (input.hasHomepage) score += 5;
  if (input.language) score += 6;
  if (input.stars >= 20) score += 7;
  if (input.stars >= 200) score += 5;
  if (input.stars >= 2000) score += 5;
  if (Number.isFinite(pushedDays)) {
    if (pushedDays <= 14) score += 10;
    else if (pushedDays <= 90) score += 6;
    else if (pushedDays > 365) score -= 10;
  }
  if (ageDays <= 30) score += 6;
  score = round1(clamp(score));

  const lowSignal = !input.description?.trim() && (input.topics ?? []).length === 0 && input.stars < 30;
  if (lowSignal) {
    reasons.push('low_signal');
    flags.push('low_signal');
  }
  const pass = basic.pass && !basic.isNonProject && !lowSignal && !basic.reasons.includes('archived') && !basic.reasons.includes('fork');
  return {
    pass,
    score,
    isNonProject: basic.isNonProject,
    needsReview: basic.needsReview,
    reasons,
    flags,
  };
}

export interface QualityAssessmentInput extends ScoreInputs {
  forks: number;
  openIssues?: number;
  isTemplate?: boolean;
  isFork?: boolean;
  language?: string | null;
  topics?: string[];
  descriptionPresent?: boolean;
  homepagePresent?: boolean;
  licensePresent?: boolean;
  firstSeenAt?: number | null;
  starDelta7d?: number | null;
}

export interface QualityDimensions {
  usefulness: number;
  docs: number;
  activity: number;
  maintenance: number;
  community: number;
  growth: number;
  freshness: number;
  presentation: number;
}

export interface QualityAssessment {
  version: string;
  score: number;
  dimensions: QualityDimensions;
  verdict: 'recommend' | 'explore' | 'review' | 'reject';
  eligibility: 'publish' | 'emerging' | 'reject';
  lowQuality: boolean;
  hiddenGem: boolean;
  dormant: boolean;
  flags: string[];
  reasons: string[];
}

function heuristicUsefulness(input: QualityAssessmentInput): number {
  let value = 28;
  if (input.descriptionPresent) value += 12;
  if (input.readmeBytes >= 500) value += 8;
  if (input.readmeBytes >= 1500) value += 7;
  if (input.hasFeatures) value += 10;
  if (input.hasUsage) value += 9;
  if (input.hasInstall) value += 6;
  if (input.hasDocs) value += 5;
  if (input.hasChangelog) value += 3;
  if (input.language) value += 3;
  if ((input.topics ?? []).length >= 2) value += 4;
  if (input.homepagePresent) value += 3;
  if (input.hasRelease) value += 2;
  return round1(clamp(value));
}

function computeFreshness(input: QualityAssessmentInput): number {
  const ageDays = input.createdAt ? Math.max(0, (input.now - input.createdAt) / 86_400_000) : 3650;
  let score: number;
  if (ageDays <= 30) score = 100;
  else if (ageDays <= 90) score = 85;
  else if (ageDays <= 180) score = 70;
  else if (ageDays <= 365) score = 55;
  else if (ageDays <= 730) score = 40;
  else score = 25;
  const pushedDays = daysBetween(input.pushedAt, input.now);
  if (Number.isFinite(pushedDays)) {
    if (pushedDays <= 7) score = Math.min(100, score + 10);
    else if (pushedDays <= 30) score = Math.min(100, score + 5);
    else if (pushedDays > 365) score = Math.max(5, score - 30);
  }
  return round1(clamp(score));
}

function computeMaintenance(input: QualityAssessmentInput, lifecycle: string): number {
  const pushedDays = daysBetween(input.pushedAt, input.now);
  const recency = Number.isFinite(pushedDays) ? Math.exp(-Math.max(pushedDays, 0) / 90) : 0;
  const releasePart = Math.min(Math.max(input.releases12m, 0), 4) / 4;
  const contributorPart = Math.min(Math.max(input.contributors, 0), 6) / 6;
  let score = 100 * (0.5 * recency + 0.3 * releasePart + 0.2 * contributorPart);
  if (input.archived) score = Math.min(score, 10);
  if (lifecycle === 'stable') score = Math.max(score, 40);
  if (input.isTemplate || input.isFork) score = Math.min(score, 20);
  return round1(clamp(score));
}

/**
 * Layer 2 repair evaluation: multi-dimensional deterministic assessment after README and
 * repository details are known. AI scores, when present, are optional inputs rather than gates.
 */
export function assessRepoQuality(input: QualityAssessmentInput): QualityAssessment {
  const lifecycleInput = {
    archived: Boolean(input.archived),
    stars: input.stars,
    pushedAt: input.pushedAt,
    createdAt: input.createdAt,
    hasLicense: Boolean(input.hasLicense),
    readmeBytes: input.readmeBytes,
    now: input.now,
  };
  const lifecycle = input.lifecycle ?? classifyLifecycle(lifecycleInput);
  const usefulness = round1(clamp(input.aiValueScore ?? heuristicUsefulness(input)));
  const completeness = computeCompletenessScore(input);
  const docs = completeness.score;
  const activity = computeActivityScore(input, lifecycle);
  const maintenance = computeMaintenance(input, lifecycle);
  const community = computeCommunityScore(input);
  const growth = computeGrowthScore(input);
  const freshness = computeFreshness(input);
  const deterministicPresentation = input.validImages >= 2 ? 100 : input.validImages === 1 ? 70 : input.hasScreenshots || input.hasDemo ? 50 : input.hasHomepage ? 30 : 0;
  const aiPresentation = input.aiPresentationScore ?? 50;
  const presentation = round1(clamp(100 * (0.6 * (deterministicPresentation / 100) + 0.4 * (clamp(aiPresentation) / 100))));

  const dimensions: QualityDimensions = { usefulness, docs, activity, maintenance, community, growth, freshness, presentation };
  const score = round1(
    0.2 * usefulness +
      0.18 * docs +
      0.16 * activity +
      0.12 * maintenance +
      0.1 * community +
      0.12 * growth +
      0.05 * freshness +
      0.07 * presentation,
  );

  const ageDays = input.createdAt ? (input.now - input.createdAt) / 86_400_000 : Infinity;
  const pushedDays = daysBetween(input.pushedAt, input.now);
  const flags: string[] = [];
  const reasons: string[] = [];
  let lowQuality = false;
  if (input.archived) {
    flags.push('archived');
    reasons.push('archived');
    lowQuality = true;
  }
  if (input.isFork) {
    flags.push('fork');
    lowQuality = true;
  }
  if (input.isTemplate) {
    flags.push('template');
    lowQuality = true;
  }
  const haystack = `${input.descriptionPresent ? 'desc' : ''} ${(input.topics ?? []).join(' ')}`.toLowerCase();
  if (input.stars < 10) flags.push('low_stars');
  if (ageDays <= 90) flags.push('new_project');
  if (!input.descriptionPresent && input.readmeBytes < 200) {
    flags.push('no_description');
    lowQuality = true;
  }
  if (input.readmeBytes < 200 && !input.hasInstall && !input.hasUsage && !input.hasFeatures && !input.hasScreenshots) {
    flags.push('thin_docs');
    lowQuality = true;
  }
  if (input.readmeBytes < 500) flags.push('short_readme');
  if (input.hasScreenshots || input.validImages > 0) flags.push('has_media');
  if (input.hasInstall && input.hasUsage) flags.push('has_run_instructions');
  if (input.hasLicense) flags.push('has_license');
  if (input.hasHomepage || input.hasDemo) flags.push('has_demo_or_site');
  if (input.stars < 500 && lifecycle === 'active') flags.push('indie_project');
  if (lifecycle === 'dormant' || (Number.isFinite(pushedDays) && pushedDays > 365 && activity < 20)) {
    flags.push('dormant');
    reasons.push('dormant');
  }
  if (score < 35) lowQuality = true;
  if (haystack.includes('awesome-list')) flags.push('curated_list');

  const dormant = flags.includes('dormant');
  const hiddenGem = !lowQuality && !dormant && input.stars < 500 && score >= 55 && docs >= 50 && activity >= 35;

  let verdict: QualityAssessment['verdict'];
  let eligibility: QualityAssessment['eligibility'];
  if (lowQuality || input.archived || dormant) {
    verdict = 'reject';
    eligibility = 'reject';
    reasons.push(lowQuality ? 'low_quality' : dormant ? 'dormant' : 'rejected');
  } else if (
    score >= 55 &&
    docs >= 45 &&
    usefulness >= 50 &&
    (activity >= 25 || lifecycle === 'stable') &&
    (input.descriptionPresent || input.readmeBytes >= 1500)
  ) {
    verdict = 'recommend';
    eligibility = 'publish';
    reasons.push('multi_dimension_quality');
  } else if (
    ageDays <= 180 &&
    score >= 42 &&
    docs >= 35 &&
    activity >= 35 &&
    (growth >= 50 || input.stars >= 10)
  ) {
    verdict = 'explore';
    eligibility = 'emerging';
    reasons.push('new_project_exploration');
  } else {
    verdict = 'review';
    eligibility = 'reject';
    reasons.push('needs_more_signal');
  }

  return {
    version: QUALITY_EVAL_VERSION,
    score,
    dimensions,
    verdict,
    eligibility,
    lowQuality,
    hiddenGem,
    dormant,
    flags,
    reasons,
  };
}

export function candidateMetadataFromGitHub(repo: GitHubRepo, now: number): CandidateMetadataInput {
  return {
    full_name: repo.full_name,
    name: repo.name,
    description: repo.description,
    topics: repo.topics ?? [],
    archived: repo.archived,
    fork: repo.fork,
    is_template: repo.is_template,
    stars: repo.stargazers_count,
    forks: repo.forks_count,
    createdAt: Date.parse(repo.created_at),
    pushedAt: repo.pushed_at ? Date.parse(repo.pushed_at) : null,
    hasLicense: Boolean(repo.license?.spdx_id || repo.license?.name),
    hasHomepage: Boolean(repo.homepage),
    language: repo.language,
  };
}

export function candidateMetadataFromSearchItem(item: SearchResultItem, now: number): CandidateMetadataInput {
  return {
    full_name: item.full_name,
    name: item.name,
    description: item.description ?? null,
    topics: item.topics ?? [],
    archived: item.archived,
    fork: item.fork,
    is_template: item.is_template,
    stars: item.stargazers_count,
    forks: item.forks_count,
    createdAt: Date.parse(item.created_at),
    pushedAt: item.pushed_at ? Date.parse(item.pushed_at) : null,
    hasLicense: Boolean(item.license?.spdx_id || item.license?.name),
    hasHomepage: Boolean(item.homepage),
    language: item.language,
  };
}
