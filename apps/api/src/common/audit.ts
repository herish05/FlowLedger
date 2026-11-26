import { Injectable } from '@nestjs/common';
import { auditLogs, domainEvents, type TenantTx } from '@flowledger/database';

export interface AuditEntry {
  orgId: string;
  actorType: 'user' | 'customer' | 'system' | 'support';
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  ipHash?: string | null;
}

/**
 * Audit records are written in the SAME transaction as the change they describe,
 * so a financial mutation can never commit without its audit trail.
 */
@Injectable()
export class AuditService {
  async record(tx: TenantTx, entry: AuditEntry): Promise<void> {
    await tx.insert(auditLogs).values({
      orgId: entry.orgId,
      actorType: entry.actorType,
      actorUserId: entry.actorUserId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      summary: entry.summary,
      metadata: entry.metadata ?? null,
      ipHash: entry.ipHash ?? null,
    });
  }

  /** Transactional outbox event for downstream consumers (notifications, analytics). */
  async event(
    tx: TenantTx,
    orgId: string,
    type: string,
    aggregateType: string,
    aggregateId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(domainEvents).values({ orgId, type, aggregateType, aggregateId, payload });
  }
}
