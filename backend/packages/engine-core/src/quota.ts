export interface QuotaState {
  resource: string;
  remaining: number | null;
  limit_value: number | null;
  reset_at: number | null;
  blocked_until: number | null;
  used_today: number;
  day_key: string | null;
  updated_at: number;
}

export interface RateLimitInfo {
  limit: number | null;
  remaining: number | null;
  resetAt: number | null;
  retryAfterSec: number | null;
  resource: string | null;
}

function headerValue(headers: Headers | Record<string, string | undefined>, name: string): string | null {
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name);
  }
  const record = headers as Record<string, string | undefined>;
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === name);
  return key ? record[key] ?? null : null;
}

export function parseRateLimitHeaders(headers: Headers | Record<string, string | undefined>): RateLimitInfo {
  const limitRaw = headerValue(headers, 'x-ratelimit-limit');
  const remainingRaw = headerValue(headers, 'x-ratelimit-remaining');
  const resetRaw = headerValue(headers, 'x-ratelimit-reset');
  const retryRaw = headerValue(headers, 'retry-after');
  const resource = headerValue(headers, 'x-ratelimit-resource');
  const limit = limitRaw !== null && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : null;
  const remaining = remainingRaw !== null && Number.isFinite(Number(remainingRaw)) ? Number(remainingRaw) : null;
  const resetAt = resetRaw !== null && Number.isFinite(Number(resetRaw)) ? Number(resetRaw) * 1000 : null;
  const retryAfterSec = retryRaw !== null && Number.isFinite(Number(retryRaw)) ? Number(retryRaw) : null;
  return { limit, remaining, resetAt, retryAfterSec, resource };
}

export function quotaReserve(resource: string, limit: number | null): number {
  if (resource === 'github_search') return limit && limit >= 30 ? 6 : 2;
  if (resource === 'github_core') return limit && limit >= 1000 ? 1000 : 5;
  return 0;
}

export function quotaAllows(state: QuotaState | null, resource: string, now: number): boolean {
  if (!state) return true;
  if (state.blocked_until && state.blocked_until > now) return false;
  if (state.reset_at && state.reset_at <= now) return true;
  if (state.remaining === null) return true;
  return state.remaining > quotaReserve(resource, state.limit_value);
}

export function quotaUpdateFromHeaders(
  resource: string,
  headers: Headers | Record<string, string | undefined>,
  status: number,
  now: number,
  current: QuotaState | null,
): Partial<QuotaState> {
  const info = parseRateLimitHeaders(headers);
  const limit = info.limit ?? current?.limit_value ?? null;
  let blockedUntil = current?.blocked_until ?? null;
  if (status === 403 || status === 429) {
    const retryMs = info.retryAfterSec ? info.retryAfterSec * 1000 : 60_000;
    blockedUntil = Math.max(now + retryMs, info.resetAt ?? 0);
  }
  return {
    resource,
    remaining: info.remaining ?? current?.remaining ?? null,
    limit_value: limit,
    reset_at: info.resetAt ?? current?.reset_at ?? null,
    blocked_until: blockedUntil,
    updated_at: now,
  };
}
