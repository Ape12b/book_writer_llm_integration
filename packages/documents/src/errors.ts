import { AppError, type ErrorCode, type ImportFailureKind } from '@nocturne/domain';

const CODES: Record<ImportFailureKind, ErrorCode> = {
  missing_file: 'NOT_FOUND',
  parse_error: 'PARSE',
  unsupported_format: 'UNSUPPORTED_FORMAT',
  encrypted: 'UNSUPPORTED_FORMAT',
  too_large: 'UNSUPPORTED_FORMAT',
  unsafe_archive: 'UNSUPPORTED_FORMAT',
  storage_failure: 'STORAGE',
  interrupted: 'STORAGE'
};

/** An AppError whose `details.kind` says which import failure it is. Details never contain file contents. */
export function importError(kind: ImportFailureKind, message: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError(CODES[kind], message, { kind, ...extra });
}

export function failureKindOf(err: unknown): ImportFailureKind | null {
  if (err instanceof AppError && typeof err.details.kind === 'string') return err.details.kind as ImportFailureKind;
  return null;
}
