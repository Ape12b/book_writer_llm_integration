export const ERROR_CODES = [
  'VALIDATION', 'CONFLICT', 'STORAGE', 'NOT_FOUND', 'UNSUPPORTED_FORMAT', 'PARSE',
  'PERMISSION', 'PROVIDER_UNAVAILABLE', 'AUTH', 'RATE_LIMIT', 'CONTEXT_LIMIT', 'CANCELLED', 'TIMEOUT', 'WORKER_FAILED'
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Structured error with safe detail only: never secrets or manuscript excerpts. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface SafeError {
  code: ErrorCode;
  message: string;
  details: Record<string, unknown>;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: SafeError };

export function toSafeError(err: unknown): SafeError {
  if (err instanceof AppError) return { code: err.code, message: err.message, details: err.details };
  return { code: 'STORAGE', message: 'Unexpected internal error', details: {} };
}