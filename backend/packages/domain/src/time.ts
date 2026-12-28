export function nowMs(): number {
  return Date.now();
}

export function isoFromMs(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function msFromIso(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function dayKeyUtc(ms: number = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function daysBetween(earlierMs: number | null | undefined, laterMs: number): number {
  if (!earlierMs) return Infinity;
  return (laterMs - earlierMs) / 86_400_000;
}
