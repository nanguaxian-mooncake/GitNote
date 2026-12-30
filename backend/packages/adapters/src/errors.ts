export class PipelineError extends Error {
  retryable: boolean;
  retryAfterMs: number | null;
  constructor(message: string, options: { retryable?: boolean; retryAfterMs?: number | null } = {}) {
    super(message);
    this.retryable = options.retryable ?? true;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export class ApiError extends Error {
  code: string;
  status: number;
  retryAfter?: number;
  details?: Record<string, unknown>;
  constructor(code: string, message: string, status: number, options: { retryAfter?: number; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfter = options.retryAfter;
    this.details = options.details;
  }
}
