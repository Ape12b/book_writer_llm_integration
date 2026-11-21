export declare const ERROR_CODES: readonly ['VALIDATION', 'CONFLICT', 'STORAGE', 'NOT_FOUND', 'UNSUPPORTED_FORMAT', 'PARSE', 'PERMISSION', 'PROVIDER_UNAVAILABLE', 'AUTH', 'RATE_LIMIT', 'CONTEXT_LIMIT', 'CANCELLED'];
export type ErrorCode = (typeof ERROR_CODES)[number];
/** Structured error with safe detail only: never secrets or manuscript excerpts. */
export declare class AppError extends Error {
    readonly code: ErrorCode;
    readonly details: Record<string, unknown>;
    constructor(code: ErrorCode, message: string, details?: Record<string, unknown>);
}
export interface SafeError {
    code: ErrorCode;
    message: string;
    details: Record<string, unknown>;
}
export type Result<T> = {
    ok: true;
    data: T;
} | {
    ok: false;
    error: SafeError;
};
export declare function toSafeError(err: unknown): SafeError;
