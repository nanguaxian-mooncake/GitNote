import type { Lifecycle, ScoringConfig } from '../../domain/src/types.ts';
import { SCORING_CONFIG_V1 } from '../../domain/src/config.ts';
import { daysBetween } from '../../domain/src/time.ts';

export interface ScoreInputs {
  stars: number;
  forks: number;
  contributors: number;
  releases12m: number;
  pushedAt: number | null;
  createdAt: number | null;
  archived: boolean;
  lifecycle?: Lifecycle;
  readmeBytes: number;
  readmeHeadings: string[];
  hasInstall: boolean;
  hasUsage: boolean;
  hasFeatures: boolean;
  hasScreenshots: boolean;
  hasDemo: boolean;
  hasHomepage: boolean;
  hasDescription: boolean;
  hasTopics: boolean;
  hasLicense: boolean;
  hasRelease: boolean;
  hasChangelog: boolean;
  hasDocs: boolean;
  validImages: number;
  aiValueScore?: number | null;
  aiPresentationScore?: number | null;
  trendingHits7d?: number;
  stars7dAgo?: number | null;
  sourceType?: string | null;
  now: number;
}

export interface ScoreSubScores {
  value: number;
  activity: number;
  community: number;
  completeness: number;
  growth: number;
  presentation: number;
}

export interface ScoreResult {
  configVersion: number;
  qualityScore: number;
  popularityScore: number;
  subScores: ScoreSubScores;
  lifecycle: Lifecycle;
  eligibility: 'publish' | 'emerging' | 'reject';
  reasons: string[];
  breakdown: Record<string, unknown>;
}

export function clamp(value: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, value));
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function classifyLifecycle(input: {
  archived: boolean;
  stars: number;
  pushedAt: number | null;
  createdAt: number | null;
  hasLicense: boolean;
  readmeBytes: number;
  now: number;
}): Lifecycle {
  if (input.archived) return 'archived';
  const daysSincePush = daysBetween(input.pushedAt, input.now);
  const ageDays = input.createdAt ? (input.now - input.createdAt) / 86_400_000 : Infinity;
  if (ageDays < 90 && daysSincePush <= 30) return 'emerging';
  if (daysSincePush <= 30) return 'active';
  if (daysSincePush <= 180) return 'maintenance';
  if (daysSincePush <= 365) {
    return input.stars >= 1000 && input.hasLicense && input.readmeBytes >= 800 ? 'stable' : 'maintenance';
  }
  return input.stars >= 1000 && input.hasLicense && input.readmeBytes >= 800 ? 'stable' : 'dormant';
}

export function computeActivityScore(input: ScoreInputs, lifecycle: Lifecycle): number {
  const days = daysBetween(input.pushedAt, input.now);
  const recency = Number.isFinite(days) ? Math.exp(-Math.max(days, 0) / 120) : 0;
  const releases = Math.min(Math.max(input.releases12m, 0), 6) / 6;
  const contributors = Math.min(Math.max(input.contributors, 0), 10) / 10;
  let score = 100 * (0.55 * recency + 0.25 * releases + 0.2 * contributors);
  if (lifecycle === 'stable') score = Math.max(score, 40);
  if (lifecycle === 'archived') score = Math.min(score, 15);
  return round1(clamp(score));
}

export function computeCommunityScore(input: Pick<ScoreInputs, 'stars' | 'forks' | 'contributors'>): number {
  const starNorm = clamp(Math.log10(1 + Math.max(input.stars, 0)) / 5.3, 0, 1);
  const forkNorm = clamp(Math.log10(1 + Math.max(input.forks, 0)) / 4.3, 0, 1);
  const contributorNorm = Math.min(Math.max(input.contributors, 0), 20) / 20;
  return round1(clamp(100 * (0.55 * starNorm + 0.2 * forkNorm + 0.25 * contributorNorm)));
}

export function computeCompletenessScore(input: ScoreInputs): { score: number; parts: Record<string, number> } {
  const license = input.hasLicense ? 25 : 0;
  let readme = 0;
  if (input.readmeBytes >= 1500) readme += 10;
  else if (input.readmeBytes >= 500) readme += 5;
  else if (input.readmeBytes > 0) readme += 2;
  if (input.hasInstall) readme += 5;
  if (input.hasUsage) readme += 5;
  if (input.hasFeatures) readme += 5;
  readme = Math.min(readme, 25);
  const media = Math.min((input.hasScreenshots || input.validImages > 0 ? 10 : 0) + (input.hasDemo ? 5 : 0), 15);
  const metadata = (input.hasDescription ? 5 : 0) + (input.hasTopics ? 5 : 0) + (input.hasHomepage ? 5 : 0);
  const docs = (input.hasRelease ? 8 : 0) + (input.hasChangelog ? 6 : 0) + (input.hasDocs ? 6 : 0);
  const score = license + readme + media + metadata + docs;
  return { score: round1(clamp(score)), parts: { license, readme, media, metadata, docs } };
}

export function computeGrowthScore(input: ScoreInputs): number {
  const ageDays = input.createdAt ? Math.max((input.now - input.createdAt) / 86_400_000, 1) : 365;
  const velocity = Math.min(1, input.stars / ageDays / 50);
  if (input.stars7dAgo === null || input.stars7dAgo === undefined) {
    // New projects have no historical snapshot yet; use age-adjusted velocity so low-star
    // new repositories can still qualify for emerging/exploration exposure.
    if (ageDays <= 180) {
      const relative = Math.min(1, Math.max(input.stars, 0) / (15 + 2 * ageDays));
      const dailyVelocity = Math.min(1, input.stars / ageDays / 5);
      return round1(clamp(100 * (0.7 * relative + 0.3 * dailyVelocity)));
    }
    return round1(clamp(35 + 20 * velocity));
  }
  const stars7dAgo = Math.max(input.stars7dAgo, 0);
  const delta7 = Math.max(input.stars - stars7dAgo, 0);
  const relative = Math.min(1, delta7 / Math.max(10, 0.12 * stars7dAgo));
  const weightVelocity = ageDays < 180 ? 0.25 : 0.15;
  return round1(clamp(100 * ((1 - weightVelocity) * relative + weightVelocity * velocity)));
}

export function computePopularityScore(input: Pick<ScoreInputs, 'stars' | 'forks' | 'stars7dAgo' | 'trendingHits7d'>): number {
  const starNorm = clamp(Math.log10(1 + Math.max(input.stars, 0)) / 5.3, 0, 1);
  const forkNorm = clamp(Math.log10(1 + Math.max(input.forks, 0)) / 4.3, 0, 1);
  const delta7 = input.stars7dAgo !== null && input.stars7dAgo !== undefined ? Math.max(input.stars - input.stars7dAgo, 0) : 0;
  const delta7Norm = clamp(Math.log10(1 + delta7) / 4, 0, 1);
  const trendNorm = clamp((input.trendingHits7d ?? 0) / 3, 0, 1);
  return round1(clamp(100 * (0.5 * starNorm + 0.2 * forkNorm + 0.15 * delta7Norm + 0.15 * trendNorm)));
}

export function computeScores(input: ScoreInputs, config: ScoringConfig = SCORING_CONFIG_V1): ScoreResult {
  const lifecycle = input.lifecycle ?? classifyLifecycle({
    archived: input.archived,
    stars: input.stars,
    pushedAt: input.pushedAt,
    createdAt: input.createdAt,
    hasLicense: input.hasLicense,
    readmeBytes: input.readmeBytes,
    now: input.now,
  });

  const value = round1(clamp(input.aiValueScore ?? 50));
  const activity = computeActivityScore(input, lifecycle);
  const community = computeCommunityScore(input);
  const completenessResult = computeCompletenessScore(input);
  const completeness = completenessResult.score;
  const growth = computeGrowthScore(input);

  const deterministicPresentation = input.validImages >= 2 ? 100 : input.validImages === 1 ? 70 : input.hasScreenshots || input.hasDemo ? 50 : input.hasHomepage ? 30 : 0;
  const aiPresentation = input.aiPresentationScore ?? 50;
  const presentation = round1(clamp(100 * (0.6 * (deterministicPresentation / 100) + 0.4 * (clamp(aiPresentation) / 100))));

  const weights = config.weights;
  const quality = round1(
    weights.value * value +
      weights.activity * activity +
      weights.community * community +
      weights.completeness * completeness +
      weights.growth * growth +
      weights.presentation * presentation,
  );
  const popularity = computePopularityScore(input);
  const thresholds = config.thresholds;

  const reasons: string[] = [];
  const ageDays = input.createdAt ? (input.now - input.createdAt) / 86_400_000 : Infinity;
  const isEmergingCandidate =
    ageDays < 180 ||
    input.sourceType === 'SEARCH_TOPIC_NEW' ||
    input.sourceType === 'TRENDING_PAGE';

  let eligibility: ScoreResult['eligibility'] = 'reject';
  if (input.archived) {
    reasons.push('archived');
  } else if (quality >= thresholds.publishQuality && value >= thresholds.publishValue) {
    eligibility = 'publish';
    reasons.push('quality_high');
  } else if (
    isEmergingCandidate &&
    quality >= thresholds.emergingQuality &&
    growth >= thresholds.emergingGrowth &&
    completeness >= thresholds.emergingCompleteness
  ) {
    eligibility = 'emerging';
    reasons.push('emerging_candidate');
  } else {
    if (quality < thresholds.publishQuality) reasons.push(`quality_below_${thresholds.publishQuality}`);
    if (value < thresholds.publishValue) reasons.push(`value_below_${thresholds.publishValue}`);
  }

  return {
    configVersion: config.version,
    qualityScore: quality,
    popularityScore: popularity,
    subScores: { value, activity, community, completeness, growth, presentation },
    lifecycle,
    eligibility,
    reasons,
    breakdown: {
      completenessParts: completenessResult.parts,
      deterministicPresentation,
      thresholds,
      weights,
    },
  };
}
