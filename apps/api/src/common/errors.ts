import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ExceptionFilter,
} from '@nestjs/common';
import type { ApiErrorBody, ErrorCode } from '@flowledger/contracts';
import { AllocationError, MoneyError } from '@flowledger/domain';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError('NOT_FOUND', 404, `${what} not found`);
export const forbidden = (message = 'You do not have permission to do this') => new AppError('FORBIDDEN', 403, message);
export const invalidState = (message: string, details?: unknown) => new AppError('INVALID_STATE', 409, message, details);
export const conflict = (message: string, details?: unknown) => new AppError('CONFLICT', 409, message, details);

interface PgError {
  code?: string;
  constraint?: string;
  message?: string;
}

function isPgError(e: unknown): e is PgError {
  return typeof e === 'object' && e !== null && typeof (e as PgError).code === 'string' && /^[0-9A-Z]{5}$/.test((e as PgError).code!);
}

/** Drizzle wraps driver errors; find the underlying pg error. */
function findPgError(e: unknown): PgError | null {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur; i++) {
    if (isPgError(cur)) return cur;
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

const UNIQUE_MESSAGES: Record<string, string> = {
  payments_external_ref_uq: 'A payment with this reference number has already been recorded',
  customers_org_ref_uq: 'Another customer already uses this customer reference',
  users_email_lower_uq: 'An account with this email already exists',
  memberships_org_user_uq: 'This person is already a member of the business',
  disputes_one_open_per_tx: 'This entry already has an open dispute',
  supplier_payments_external_ref_uq: 'A supplier payment with this reference number has already been recorded',
  suppliers_org_gstin_uq: 'Another supplier already uses this GSTIN',
  purchases_supplier_bill_no_uq: 'This bill number has already been recorded for this supplier',
  expenses_recurring_period_uq: 'This scheduled expense has already been recorded for that period',
  cash_opening_current_uq: 'The opening balance was changed at the same time. Please retry.',
};

/** Single place that turns every error into `{ error: { code, message, details } }`. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const [status, body] = this.toBody(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(status).json(body);
  }

  private toBody(e: unknown): [number, ApiErrorBody] {
    const make = (code: ErrorCode, message: string, details?: unknown): ApiErrorBody => ({
      error: details === undefined ? { code, message } : { code, message, details },
    });
    if (e instanceof AppError) return [e.status, make(e.code, e.message, e.details)];
    if (e instanceof z.ZodError) {
      return [
        400,
        make(
          'VALIDATION_FAILED',
          'Some fields need attention',
          e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        ),
      ];
    }
    if (e instanceof AllocationError) return [422, make('ALLOCATION_INVALID', e.message)];
    if (e instanceof MoneyError) return [400, make('VALIDATION_FAILED', e.message)];
    if (e instanceof ThrottlerException) return [429, make('RATE_LIMITED', 'Too many requests. Please wait and try again.')];
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const code: ErrorCode =
        status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : status === 400 ? 'VALIDATION_FAILED' : 'INTERNAL';
      return [status, make(code, status === 404 ? 'Route not found' : e.message)];
    }
    // Body-parser errors (e.g. upload larger than the limit) carry an HTTP status of their own.
    const bodyErr = e as { type?: string; status?: number } | null;
    if (bodyErr?.type === 'entity.too.large') return [413, make('VALIDATION_FAILED', 'The upload is too large')];
    if (bodyErr?.type === 'entity.parse.failed') return [400, make('VALIDATION_FAILED', 'The request body could not be read')];
    const pg = findPgError(e);
    if (pg) {
      if (pg.code === '23505') {
        return [409, make('CONFLICT', UNIQUE_MESSAGES[pg.constraint ?? ''] ?? 'This record already exists')];
      }
      // Integrity triggers: never leak SQL detail, but signal a state problem.
      if (pg.code === '23001' || pg.code === '23514') {
        this.logger.warn(`Integrity rule rejected a write: ${pg.message ?? ''}`);
        return [409, make('INVALID_STATE', 'This change would break ledger integrity and was rejected')];
      }
      if (pg.code === '40001' || pg.code === '40P01') {
        return [409, make('CONFLICT', 'Another change happened at the same time. Please retry.')];
      }
    }
    return [HttpStatus.INTERNAL_SERVER_ERROR, make('INTERNAL', 'Something went wrong. Please try again.')];
  }
}
