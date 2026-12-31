import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { idempotencyRecords, type TenantTx } from '@flowledger/database';
import { canonicalJson, sha256 } from './crypto';
import { AppError } from './errors';

/** Long enough that a phone which was offline for weeks can still safely resend. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const KEY_RE = /^[A-Za-z0-9_\-:.]{8,128}$/;

export function requireIdempotencyKey(header: string | undefined): string {
  if (!header) {
    throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 400, 'An Idempotency-Key header is required for this request');
  }
  if (!KEY_RE.test(header)) throw new AppError('VALIDATION_FAILED', 400, 'Idempotency-Key must be 8–128 URL-safe characters');
  return header;
}

/** A replayed request answers 200 with `Idempotent-Replayed: true` instead of 201. */
export function markReplay<T extends { replayed: boolean }>(
  res: { status(code: number): { setHeader(name: string, value: string): unknown } },
  { replayed, ...result }: T,
): Omit<T, 'replayed'> {
  if (replayed) res.status(200).setHeader('Idempotent-Replayed', 'true');
  return result;
}

/**
 * Exactly-once semantics for a mutation within one tenant transaction:
 *  - The key is claimed with INSERT … ON CONFLICT DO NOTHING. A concurrent duplicate blocks on the
 *    unique index until the first transaction finishes, then sees the committed record.
 *  - Same key + same body => the stored response is replayed (no second payment).
 *  - Same key + different body => 409.
 *  - If the first attempt fails, its transaction rolls back and the key is free again.
 */
@Injectable()
export class IdempotencyService {
  async run<T>(
    tx: TenantTx,
    orgId: string,
    scope: string,
    key: string,
    requestBody: unknown,
    fn: () => Promise<T>,
  ): Promise<{ body: T; replayed: boolean }> {
    const requestHash = sha256(canonicalJson(requestBody));
    const claimed = await tx
      .insert(idempotencyRecords)
      .values({
        orgId,
        scope,
        key,
        requestHash,
        responseStatus: 0,
        responseBody: {},
        expiresAt: new Date(Date.now() + TTL_MS),
      })
      .onConflictDoNothing()
      .returning({ id: idempotencyRecords.id });

    if (claimed[0]) {
      const body = await fn();
      await tx
        .update(idempotencyRecords)
        .set({ responseStatus: 201, responseBody: body as object })
        .where(eq(idempotencyRecords.id, claimed[0].id));
      return { body, replayed: false };
    }

    const [existing] = await tx
      .select()
      .from(idempotencyRecords)
      .where(and(eq(idempotencyRecords.orgId, orgId), eq(idempotencyRecords.scope, scope), eq(idempotencyRecords.key, key)));
    if (!existing || existing.responseStatus === 0) {
      throw new AppError('CONFLICT', 409, 'This request is already being processed. Please retry shortly.');
    }
    if (existing.requestHash !== requestHash) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED', 409, 'This Idempotency-Key was already used for a different request');
    }
    return { body: existing.responseBody as T, replayed: true };
  }
}
