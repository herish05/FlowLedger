import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Permission } from '@flowledger/contracts';
import { attachments, ATTACHMENT_ENTITY_TYPES, type TenantTx } from '@flowledger/database';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, forbidden, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { BILL_EXTRACTOR, BillExtractorHolder, type ExtractedBill } from './extract';
import { MAX_ATTACHMENT_BYTES, safeFileName, sha256Hex, sniffType, type FileStore, type MalwareScanner } from './files';

export type EntityType = (typeof ATTACHMENT_ENTITY_TYPES)[number];
export const FILE_STORE = Symbol('FILE_STORE');
export const MALWARE_SCANNER = Symbol('MALWARE_SCANNER');

const RULES: Record<EntityType, { table: string; read: Permission; write: Permission; label: string }> = {
  sale: { table: 'sales', read: 'sales.read', write: 'sales.create', label: 'invoice' },
  purchase: { table: 'purchases', read: 'payables.read', write: 'payables.create', label: 'supplier bill' },
  expense: { table: 'expenses', read: 'expenses.read', write: 'expenses.create', label: 'expense' },
  credit_transaction: { table: 'credit_transactions', read: 'udhaar.read', write: 'udhaar.create', label: 'udhaar entry' },
  payment: { table: 'payments', read: 'payments.read', write: 'payments.create', label: 'payment' },
};

export interface AttachmentDto {
  id: string;
  entityType: EntityType;
  entityId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  scanStatus: 'not_scanned' | 'clean' | 'infected' | 'error';
  downloadable: boolean;
  uploadedBy: string;
  createdAt: string;
}

const toDto = (a: typeof attachments.$inferSelect): AttachmentDto => ({
  id: a.id,
  entityType: a.entityType,
  entityId: a.entityId,
  fileName: a.fileName,
  contentType: a.contentType,
  sizeBytes: a.sizeBytes,
  scanStatus: a.scanStatus,
  downloadable: a.scanStatus === 'clean' || a.scanStatus === 'not_scanned',
  uploadedBy: a.uploadedBy,
  createdAt: a.createdAt.toISOString(),
});

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(FILE_STORE) private readonly store: FileStore,
    @Inject(MALWARE_SCANNER) private readonly scanner: MalwareScanner,
    @Inject(BILL_EXTRACTOR) private readonly extractor: BillExtractorHolder,
  ) {}

  /**
   * Read a supplier bill into a DRAFT for review. Nothing is recorded: the shopkeeper checks the draft
   * and creates the bill themselves. Amounts are converted to paise and cross-checked; problems are listed.
   */
  async extract(ctx: OrgContext, id: string) {
    if (!ctx.permissions.has('payables.create')) throw forbidden('Your role cannot record supplier bills');
    const extractor = this.extractor.current;
    if (!extractor) throw new AppError('NOT_CONFIGURED', 501, 'Reading bills automatically is not set up for this installation. Please enter the bill by hand.');
    const { meta, data } = await this.download(ctx, id);
    let raw: ExtractedBill;
    try {
      raw = await extractor.extract(data, meta.contentType as 'application/pdf');
    } catch (e) {
      throw new AppError('INVALID_STATE', 422, `The bill could not be read: ${(e as Error).message}`);
    }
    const toPaise = (r: number | null) => (r == null || !Number.isFinite(r) || r < 0 ? null : Math.round(r * 100));
    const isDate = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null);
    const warnings: string[] = [...raw.unreadableParts.map((p) => `Could not read: ${p}`)];
    const lines = raw.lines.map((l) => ({ description: l.description.slice(0, 200), hsnCode: l.hsnCode, quantity: l.quantity, unit: l.unit, amountPaise: toPaise(l.amountRupees) }));
    const totalPaise = toPaise(raw.totalRupees);
    const lineSum = lines.reduce((s, l) => s + (l.amountPaise ?? 0), 0);
    if (totalPaise !== null && lines.length && Math.abs(lineSum - totalPaise) > 100) {
      warnings.push(`Line amounts add up to ₹${(lineSum / 100).toFixed(2)} but the total reads ₹${(totalPaise / 100).toFixed(2)}. Check the bill.`);
    }
    const gstin = raw.supplierGstin?.toUpperCase().replace(/\s/g, '') ?? null;
    const gstinValid = gstin ? /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin) : false;
    if (gstin && !gstinValid) warnings.push('The GSTIN on the bill does not look valid.');
    if (raw.billDate && !isDate(raw.billDate)) warnings.push('The bill date could not be read as a date.');
    const supplier = await this.db.tx(ctx, async (tx) => {
      const r = await tx.execute<{ id: string; name: string }>(sql`
        select id, name from suppliers where org_id = ${ctx.orgId} and archived_at is null
          and (${gstinValid ? gstin : null}::text is not null and gstin = ${gstinValid ? gstin : null}
               or lower(name) = lower(${raw.supplierName ?? ''})) limit 1`);
      await this.audit.record(tx, {
        orgId: ctx.orgId, actorType: 'user', actorUserId: ctx.userId, action: 'attachment.extracted', entityType: meta.entityType, entityId: meta.entityId,
        summary: `Read ${meta.fileName} with ${extractor.name} (draft only)`, metadata: { attachmentId: id, confidence: raw.confidence, warnings: warnings.length }, ipHash: ctx.ipHash,
      });
      return r.rows[0] ?? null;
    });
    return {
      requiresReview: true as const,
      provider: extractor.name,
      confidence: raw.confidence,
      draft: {
        supplierId: supplier?.id ?? null,
        supplierName: supplier?.name ?? raw.supplierName,
        supplierGstin: gstinValid ? gstin : null,
        billNumber: raw.billNumber?.slice(0, 60) ?? null,
        billDate: isDate(raw.billDate),
        dueDate: isDate(raw.dueDate),
        totalPaise,
        taxPaise: toPaise(raw.taxRupees),
        lines,
      },
      warnings,
    };
  }

  private rule(ctx: OrgContext, type: EntityType, mode: 'read' | 'write') {
    const r = RULES[type];
    if (!ctx.permissions.has(r[mode])) throw forbidden('Your role cannot do this for this record');
    return r;
  }

  private async assertEntity(tx: TenantTx, orgId: string, type: EntityType, id: string) {
    const r = await tx.execute(sql`select 1 from ${sql.identifier(RULES[type].table)} where org_id = ${orgId} and id = ${id}`);
    if (!r.rows.length) throw notFound('Record');
  }

  list(ctx: OrgContext, type: EntityType, entityId: string): Promise<AttachmentDto[]> {
    this.rule(ctx, type, 'read');
    return this.db.tx(ctx, async (tx) => {
      await this.assertEntity(tx, ctx.orgId, type, entityId);
      const rows = await tx
        .select()
        .from(attachments)
        .where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, type), eq(attachments.entityId, entityId), isNull(attachments.removedAt)))
        .orderBy(desc(attachments.createdAt));
      return rows.map(toDto);
    });
  }

  /**
   * Validate (real type from the bytes, size), scan, then store outside the database. An infected file is
   * rejected and never stored. Without a scanner the file is kept as "not scanned" and always served as a
   * download, never rendered inline.
   */
  async upload(ctx: OrgContext, type: EntityType, entityId: string, data: Buffer | undefined, rawName: string | undefined): Promise<AttachmentDto> {
    const rule = this.rule(ctx, type, 'write');
    if (!data?.length) throw new AppError('VALIDATION_FAILED', 400, 'Send the file as the request body');
    if (data.length > MAX_ATTACHMENT_BYTES) throw new AppError('VALIDATION_FAILED', 413, 'Files can be at most 5 MB');
    const contentType = sniffType(data);
    if (!contentType) throw new AppError('VALIDATION_FAILED', 415, 'Only PDF, JPEG, PNG or WebP files can be attached');
    const scan = await this.scanner.scan(data);
    if (scan.status === 'infected') {
      await this.db.tx(ctx, (tx) =>
        this.audit.record(tx, {
          orgId: ctx.orgId,
          actorType: 'user',
          actorUserId: ctx.userId,
          action: 'attachment.rejected_malware',
          entityType: type,
          entityId,
          summary: `Blocked an infected file on a ${rule.label}`,
          metadata: { detail: scan.detail, sha256: sha256Hex(data) },
          ipHash: ctx.ipHash,
        }),
      );
      throw new AppError('VALIDATION_FAILED', 422, 'This file looks unsafe and was not saved');
    }
    const id = randomUUID();
    const storageKey = `${ctx.orgId}/${id}`;
    return this.db.tx(ctx, async (tx) => {
      await this.assertEntity(tx, ctx.orgId, type, entityId);
      await this.store.put(storageKey, data);
      const [row] = await tx
        .insert(attachments)
        .values({
          id,
          orgId: ctx.orgId,
          entityType: type,
          entityId,
          fileName: safeFileName(rawName, contentType),
          contentType,
          sizeBytes: data.length,
          sha256: sha256Hex(data),
          storageKey,
          scanStatus: scan.status,
          scanDetail: scan.detail,
          uploadedBy: ctx.userId,
        })
        .returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'attachment.added',
        entityType: type,
        entityId,
        summary: `Attached ${row!.fileName} to a ${rule.label}`,
        metadata: { attachmentId: id, sizeBytes: data.length, scanStatus: scan.status },
        ipHash: ctx.ipHash,
      });
      return toDto(row!);
    });
  }

  async download(ctx: OrgContext, id: string): Promise<{ meta: AttachmentDto; data: Buffer }> {
    const row = await this.db.tx(ctx, async (tx) => {
      const [a] = await tx.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.id, id), isNull(attachments.removedAt)));
      return a;
    });
    if (!row) throw notFound('Attachment');
    this.rule(ctx, row.entityType, 'read');
    const meta = toDto(row);
    if (!meta.downloadable) throw new AppError('FORBIDDEN', 403, 'This file failed the safety check and cannot be downloaded');
    return { meta, data: await this.store.get(row.storageKey) };
  }

  /** Detach (kept for the audit trail, hidden from lists). */
  async remove(ctx: OrgContext, id: string): Promise<{ ok: true }> {
    await this.db.tx(ctx, async (tx) => {
      const [a] = await tx.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.id, id), isNull(attachments.removedAt)));
      if (!a) throw notFound('Attachment');
      this.rule(ctx, a.entityType, 'write');
      await tx.update(attachments).set({ removedAt: new Date(), removedBy: ctx.userId }).where(eq(attachments.id, a.id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'attachment.removed',
        entityType: a.entityType,
        entityId: a.entityId,
        summary: `Removed attachment ${a.fileName}`,
        metadata: { attachmentId: a.id },
        ipHash: ctx.ipHash,
      });
    });
    return { ok: true };
  }
}
