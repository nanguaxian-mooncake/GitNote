export class PipelineError extends Error {
  retryable: boolean;
  retryAfterMs: number | null;
  constructor(message: string, options: { retryable?: boolean; retryAfterMs?: number | null } = {}) {
    super(message);
    this.retryable = options.retryable ?? true;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}
