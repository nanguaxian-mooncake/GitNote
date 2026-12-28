import { dayKeyUtc } from '../../domain/src/time.ts';

export function formatDateUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function buildSearchQuery(sourceType: string, params: Record<string, unknown>, now: number = Date.now()): string {
  const topic = typeof params.topic === 'string' ? params.topic.trim() : '';
  const language = typeof params.language === 'string' ? params.language.trim() : '';
  const keyword = typeof params.keyword === 'string' ? params.keyword.trim() : '';
  const minStars = Number(params.min_stars ?? NaN);
  switch (sourceType) {
    case 'SEARCH_TOPIC_NEW': {
      const since = formatDateUtc(now - 7 * 86_400_000);
      const stars = Number.isFinite(minStars) ? minStars : 20;
      return `topic:${topic} created:>=${since} stars:>=${stars} fork:false archived:false`;
    }
    case 'SEARCH_TOPIC_TOP': {
      const since = formatDateUtc(now - 30 * 86_400_000);
      const stars = Number.isFinite(minStars) ? minStars : 300;
      return `topic:${topic} stars:>=${stars} pushed:>=${since} fork:false archived:false`;
    }
    case 'SEARCH_LANGUAGE_ACTIVE': {
      const since = formatDateUtc(now - 3 * 86_400_000);
      const stars = Number.isFinite(minStars) ? minStars : 100;
      return `language:${language} pushed:>=${since} stars:>=${stars} fork:false archived:false`;
    }
    case 'SEARCH_KEYWORD': {
      const since = formatDateUtc(now - 60 * 86_400_000);
      const stars = Number.isFinite(minStars) ? minStars : 50;
      return `${keyword} stars:>=${stars} pushed:>=${since} fork:false archived:false`;
    }
    default:
      return '';
  }
}

export function buildTrendingUrl(params: Record<string, unknown>): string {
  const since = typeof params.since === 'string' && ['daily', 'weekly', 'monthly'].includes(params.since) ? params.since : 'daily';
  const search = new URLSearchParams({ since });
  if (typeof params.language === 'string' && params.language) search.set('language', params.language);
  return `https://github.com/trending?${search.toString()}`;
}

export function discoverySourceBucket(sourceId: string, now: number, intervalMinutes: number): string {
  const bucketMs = Math.max(60_000, intervalMinutes * 60_000);
  return `${sourceId}:${Math.floor(now / bucketMs)}`;
}

export function discoverIdempotencyKey(sourceId: string, page: number, bucket: string): string {
  return `discover:${sourceId}:p${page}:${bucket}`;
}

export function fetchRepoIdempotencyKey(githubId: number, now: number, bucket: 'day' | 'force' = 'day'): string {
  return bucket === 'force' ? `fetch:${githubId}:force:${now}` : `fetch:${githubId}:${dayKeyUtc(now)}`;
}

const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000];

export function retryDelayMs(attempts: number, jitterFraction: number = 0): number {
  const index = Math.min(Math.max(attempts - 1, 0), RETRY_DELAYS_MS.length - 1);
  const base = RETRY_DELAYS_MS[index] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
  return Math.round(base * (1 + Math.max(0, Math.min(jitterFraction, 0.2))));
}

export const TASK_LEASE_MS = 180_000;

export interface TaskMachineConfig {
  maxAttempts: number;
  leaseMs: number;
}

export const DEFAULT_TASK_CONFIG: TaskMachineConfig = { maxAttempts: 5, leaseMs: TASK_LEASE_MS };
