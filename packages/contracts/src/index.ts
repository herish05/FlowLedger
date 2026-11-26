export * from './permissions';
export * from './schemas';
export * from './types';

/** Machine-readable error codes returned in `{ error: { code, message, details } }`. */
export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'CREDIT_LIMIT_OVERRIDE_REQUIRED',
  'CREDIT_LIMIT_BLOCKED',
  'ALLOCATION_INVALID',
  'INVALID_STATE',
  'LINK_EXPIRED',
  'LINK_USED',
  'GST_NOT_REGISTERED',
  'MFA_REQUIRED',
  'NOT_CONFIGURED',
  'EMAIL_NOT_VERIFIED',
  'RATE_LIMITED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; details?: unknown };
}
