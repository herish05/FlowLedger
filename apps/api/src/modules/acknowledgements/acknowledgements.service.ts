import { Inject, Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { AckAttemptDto, AckLinkResponse, PublicAckActionInput, PublicAckView, UdhaarDto } from '@flowledger/contracts';
import {
  creditAcknowledgements,
  creditTransactionItems,
  creditTransactions,
  customerDisputes,
  customers,
  DEFAULT_TEMPLATES,
  disputeMessages,
  notificationLogs,
  organizations,
  payments,
  type TenantTx,
} from '@flowledger/database';
import { buildStatement, formatINR, renderTemplate, type LedgerEntry } from '@flowledger/domain';
import type { MessagingProvider } from '@flowledger/messaging';
import { AuditService } from '../../common/audit';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { hmacHex, maskPhone, randomOtp, randomToken, safeEqualHex, sha256 } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { loadUdhaarDtos } from '../udhaar/udhaar.queries';
import { MESSAGING_PROVIDER } from '../messaging/messaging.module';

const LINK_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** Statuses in which the customer's explicit response is still awaited. */
const AWAITING = new Set(['pending', 'clarification_requested']);
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_HOUR = 3;

type CreditTx = typeof creditTransactions.$inferSelect;

function template(key: string): string {
  return DEFAULT_TEMPLATES.find((t) => t.key === key && t.language === 'en')?.body ?? '';
}

@Injectable()
export class AcknowledgementsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
  ) {}

  private async loadAckable(tx: TenantTx, orgId: string, id: string): Promise<CreditTx> {
    const [entry] = await tx
      .select()
      .from(creditTransactions)
      .where(and(eq(creditTransactions.orgId, orgId), eq(creditTransactions.id, id)))
      .for('update');
    if (!entry) throw notFound('Entry');
    if (entry.kind === 'reversal' || entry.status !== 'posted') {
      throw invalidState('Only active udhaar entries can be acknowledged');
    }
    return entry;
  }

  private async revokeActiveLinks(tx: TenantTx, entryId: string): Promise<void> {
    await tx
      .update(creditAcknowledgements)
      .set({ status: 'revoked' })
      .where(and(eq(creditAcknowledgements.creditTransactionId, entryId), eq(creditAcknowledgements.status, 'active')));
  }

  private async dto(tx: TenantTx, orgId: string, id: string): Promise<UdhaarDto> {
    const [d] = await loadUdhaarDtos(tx, orgId, eq(creditTransactions.id, id));
    return d!;
  }

  /** Create a secure, expiring acknowledgement link. Any previous link for this entry stops working. */
  async createLink(ctx: OrgContext, entryId: string): Promise<AckLinkResponse> {
    return this.db.tx(ctx, async (tx) => {
      const entry = await this.loadAckable(tx, ctx.orgId, entryId);
      if (entry.ackStatus === 'acknowledged') throw invalidState('This entry is already acknowledged');
      await this.revokeActiveLinks(tx, entry.id);
      const token = randomToken();
      const expiresAt = new Date(Date.now() + LINK_TTL_MS);
      await tx.insert(creditAcknowledgements).values({
        orgId: ctx.orgId,
        creditTransactionId: entry.id,
        method: 'link',
        tokenHash: sha256(token),
        expiresAt,
        createdBy: ctx.userId,
      });
      const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, ctx.orgId));
      const url = `${this.config.PUBLIC_APP_URL}/ack/${token}`;
      const qrSvg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'ack.link_created',
        entityType: 'credit_transaction',
        entityId: entry.id,
        summary: `Created acknowledgement link for ${entry.reference}`,
        metadata: { expiresAt: expiresAt.toISOString() },
        ipHash: ctx.ipHash,
      });
      return {
        url,
        expiresAt: expiresAt.toISOString(),
        shareText: renderTemplate(template('ack.link'), {
          shop: org?.name ?? 'Your shop',
          amount: formatINR(entry.amountPaise),
          reference: entry.reference,
          link: url,
        }),
        qrSvgDataUrl: `data:image/svg+xml;base64,${Buffer.from(qrSvg).toString('base64')}`,
      };
    });
  }

  /**
   * Staff-assisted acknowledgement: the customer confirmed in person. Recorded with the
   * staff member's note and clearly labelled as staff-assisted (weaker than link/OTP).
   */
  async staffRecord(ctx: OrgContext, entryId: string, note: string): Promise<UdhaarDto> {
    return this.db.tx(ctx, async (tx) => {
      const entry = await this.loadAckable(tx, ctx.orgId, entryId);
      if (!AWAITING.has(entry.ackStatus)) throw invalidState(`Entry is ${entry.ackStatus.replace(/_/g, ' ')}, not pending`);
      await this.revokeActiveLinks(tx, entry.id);
      await tx.insert(creditAcknowledgements).values({
        orgId: ctx.orgId,
        creditTransactionId: entry.id,
        method: 'staff_assisted',
        status: 'used',
        action: 'confirm',
        actedAt: new Date(),
        note,
        createdBy: ctx.userId,
      });
      await tx
        .update(creditTransactions)
        .set({ ackStatus: 'acknowledged', ackMethod: 'staff_assisted', acknowledgedAt: new Date() })
        .where(eq(creditTransactions.id, entry.id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'ack.staff_assisted',
        entityType: 'credit_transaction',
        entityId: entry.id,
        summary: `Staff recorded customer acknowledgement for ${entry.reference}`,
        metadata: { note },
        ipHash: ctx.ipHash,
      });
      return this.dto(tx, ctx.orgId, entry.id);
    });
  }

  /** Send a one-time code to the customer's phone. The customer reads it back at the counter. */
  async sendOtp(ctx: OrgContext, entryId: string): Promise<{ ackId: string; sentTo: string; expiresAt: string }> {
    const prepared = await this.db.tx(ctx, async (tx) => {
      const entry = await this.loadAckable(tx, ctx.orgId, entryId);
      if (!AWAITING.has(entry.ackStatus)) throw invalidState(`Entry is ${entry.ackStatus.replace(/_/g, ' ')}, not pending`);
      const [customer] = await tx.select().from(customers).where(eq(customers.id, entry.customerId));
      if (!customer?.phone) throw invalidState('Add a mobile number for this customer to use OTP confirmation');
      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(creditAcknowledgements)
        .where(
          and(
            eq(creditAcknowledgements.creditTransactionId, entry.id),
            eq(creditAcknowledgements.method, 'otp'),
            gt(creditAcknowledgements.createdAt, new Date(Date.now() - 60 * 60 * 1000)),
          ),
        );
      if ((recent?.n ?? 0) >= OTP_MAX_PER_HOUR) {
        throw new AppError('RATE_LIMITED', 429, 'Too many codes sent for this entry. Try again later.');
      }
      // Expire earlier OTPs for this entry.
      await tx
        .update(creditAcknowledgements)
        .set({ status: 'expired' })
        .where(
          and(
            eq(creditAcknowledgements.creditTransactionId, entry.id),
            eq(creditAcknowledgements.method, 'otp'),
            eq(creditAcknowledgements.status, 'active'),
          ),
        );
      const code = randomOtp();
      const expiresAt = new Date(Date.now() + OTP_TTL_MS);
      const [ack] = await tx
        .insert(creditAcknowledgements)
        .values({
          orgId: ctx.orgId,
          creditTransactionId: entry.id,
          method: 'otp',
          otpExpiresAt: expiresAt,
          createdBy: ctx.userId,
        })
        .returning({ id: creditAcknowledgements.id });
      await tx
        .update(creditAcknowledgements)
        .set({ otpHash: hmacHex(`${ack!.id}:${code}`, this.config.JWT_ACCESS_SECRET) })
        .where(eq(creditAcknowledgements.id, ack!.id));
      const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, ctx.orgId));
      const body = renderTemplate(template('ack.otp'), { reference: entry.reference, shop: org?.name ?? '', code });
      const [log] = await tx
        .insert(notificationLogs)
        .values({
          orgId: ctx.orgId,
          customerId: customer.id,
          channel: 'sms',
          templateKey: 'ack.otp',
          dedupeKey: `otp:${ack!.id}`,
          recipientMasked: maskPhone(customer.phone),
          // Never persist the code itself.
          body: body.replace(code, '******'),
          provider: this.messaging.name,
        })
        .returning({ id: notificationLogs.id });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'ack.otp_sent',
        entityType: 'credit_transaction',
        entityId: entry.id,
        summary: `Sent confirmation code for ${entry.reference} to ${maskPhone(customer.phone)}`,
        ipHash: ctx.ipHash,
      });
      return { ackId: ack!.id, logId: log!.id, phone: customer.phone, body, expiresAt };
    });

    // Send after commit, so a code is never delivered for a record that rolled back.
    const result = await this.messaging.send({
      channel: 'sms',
      to: prepared.phone,
      body: prepared.body,
      templateKey: 'ack.otp',
      idempotencyKey: `otp:${prepared.ackId}`,
    });
    await this.db.tx(ctx, (tx) =>
      tx
        .update(notificationLogs)
        .set(
          result.ok
            ? { status: 'sent', sentAt: new Date(), providerMessageId: result.providerMessageId, attempts: 1 }
            : { status: 'failed', error: result.error, attempts: 1 },
        )
        .where(eq(notificationLogs.id, prepared.logId)),
    );
    if (!result.ok) {
      throw new AppError('INTERNAL', 503, 'The SMS service is unavailable right now. Use another confirmation method or try again later.');
    }
    return { ackId: prepared.ackId, sentTo: maskPhone(prepared.phone)!, expiresAt: prepared.expiresAt.toISOString() };
  }

  async verifyOtp(ctx: OrgContext, entryId: string, ackId: string, code: string): Promise<UdhaarDto> {
    const outcome = await this.db.tx(ctx, async (tx) => {
      const entry = await this.loadAckable(tx, ctx.orgId, entryId);
      const [ack] = await tx
        .select()
        .from(creditAcknowledgements)
        .where(
          and(
            eq(creditAcknowledgements.id, ackId),
            eq(creditAcknowledgements.creditTransactionId, entry.id),
            eq(creditAcknowledgements.method, 'otp'),
          ),
        )
        .for('update');
      if (!ack || ack.status !== 'active' || !ack.otpHash || !ack.otpExpiresAt || ack.otpExpiresAt < new Date()) {
        throw new AppError('LINK_EXPIRED', 410, 'This code has expired. Send a new one.');
      }
      if (ack.otpAttempts >= OTP_MAX_ATTEMPTS) {
        await tx.update(creditAcknowledgements).set({ status: 'expired' }).where(eq(creditAcknowledgements.id, ack.id));
        return 'locked' as const;
      }
      const ok = safeEqualHex(ack.otpHash, hmacHex(`${ack.id}:${code}`, this.config.JWT_ACCESS_SECRET));
      if (!ok) {
        // Persist the failed attempt even though we reject the request.
        await tx
          .update(creditAcknowledgements)
          .set({ otpAttempts: ack.otpAttempts + 1 })
          .where(eq(creditAcknowledgements.id, ack.id));
        return 'wrong' as const;
      }
      await tx
        .update(creditAcknowledgements)
        .set({ status: 'used', action: 'confirm', actedAt: new Date(), otpAttempts: ack.otpAttempts + 1 })
        .where(eq(creditAcknowledgements.id, ack.id));
      await tx
        .update(creditTransactions)
        .set({ ackStatus: 'acknowledged', ackMethod: 'otp', acknowledgedAt: new Date() })
        .where(eq(creditTransactions.id, entry.id));
      // Proves control of the phone number only — not legal identity.
      await tx
        .update(customers)
        .set({
          phoneVerifiedAt: new Date(),
          verificationLevel: sql`case when ${customers.verificationLevel} = 'unverified' then 'contact_verified' else ${customers.verificationLevel} end`,
        })
        .where(eq(customers.id, entry.customerId));
      await this.revokeActiveLinks(tx, entry.id);
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'ack.otp_verified',
        entityType: 'credit_transaction',
        entityId: entry.id,
        summary: `Customer confirmed ${entry.reference} with a one-time code`,
        ipHash: ctx.ipHash,
      });
      return this.dto(tx, ctx.orgId, entry.id);
    });
    if (outcome === 'locked') throw new AppError('RATE_LIMITED', 429, 'Too many wrong attempts. Send a new code.');
    if (outcome === 'wrong') throw new AppError('VALIDATION_FAILED', 400, 'That code is not correct');
    return outcome;
  }

  /** Revoke every active link for an entry (e.g. it was shown to the wrong person). */
  history(ctx: OrgContext, entryId: string): Promise<AckAttemptDto[]> {
    return this.db.tx(ctx, async (tx) => {
      const [entry] = await tx
        .select({ id: creditTransactions.id })
        .from(creditTransactions)
        .where(and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.id, entryId)));
      if (!entry) throw notFound('Entry');
      const rows = await tx
        .select()
        .from(creditAcknowledgements)
        .where(and(eq(creditAcknowledgements.orgId, ctx.orgId), eq(creditAcknowledgements.creditTransactionId, entry.id)))
        .orderBy(desc(creditAcknowledgements.createdAt));
      const now = new Date();
      return rows.map((r) => ({
        id: r.id,
        method: r.method,
        status: r.status === 'active' && r.expiresAt && r.expiresAt < now ? 'expired' : r.status,
        action: r.action,
        expiresAt: r.expiresAt?.toISOString() ?? null,
        actedAt: r.actedAt?.toISOString() ?? null,
        note: r.note,
        createdBy: r.createdBy,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  revokeLinks(ctx: OrgContext, entryId: string): Promise<{ revoked: number }> {
    return this.db.tx(ctx, async (tx) => {
      const [entry] = await tx
        .select()
        .from(creditTransactions)
        .where(and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.id, entryId)));
      if (!entry) throw notFound('Entry');
      const rows = await tx
        .update(creditAcknowledgements)
        .set({ status: 'revoked' })
        .where(and(eq(creditAcknowledgements.creditTransactionId, entry.id), eq(creditAcknowledgements.status, 'active')))
        .returning({ id: creditAcknowledgements.id });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'ack.links_revoked',
        entityType: 'credit_transaction',
        entityId: entry.id,
        summary: `Revoked ${rows.length} acknowledgement link(s) for ${entry.reference}`,
        ipHash: ctx.ipHash,
      });
      return { revoked: rows.length };
    });
  }

  // ------------------------------------------------------------------ Public (customer) side

  private async resolveToken(token: string): Promise<{ orgId: string; ackId: string }> {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw notFound('Link');
    const res = await this.db.db.execute<{ org_id: string; ack_id: string }>(
      sql`select org_id, ack_id from ack_token_lookup(${sha256(token)})`,
    );
    const row = res.rows[0];
    if (!row) throw notFound('Link');
    return { orgId: row.org_id, ackId: row.ack_id };
  }

  private async loadForToken(tx: TenantTx, ackId: string) {
    const [ack] = await tx.select().from(creditAcknowledgements).where(eq(creditAcknowledgements.id, ackId)).for('update');
    if (!ack || ack.method !== 'link') throw notFound('Link');
    if (ack.status === 'revoked') throw new AppError('LINK_EXPIRED', 410, 'This link has been replaced by a newer one from the shop');
    if (ack.status === 'expired' || (ack.expiresAt && ack.expiresAt < new Date())) {
      throw new AppError('LINK_EXPIRED', 410, 'This link has expired. Ask the shop for a new one.');
    }
    const [entry] = await tx.select().from(creditTransactions).where(eq(creditTransactions.id, ack.creditTransactionId));
    if (!entry) throw notFound('Link');
    return { ack, entry };
  }

  async publicView(token: string, ipHash: string | null): Promise<PublicAckView> {
    const { orgId, ackId } = await this.resolveToken(token);
    return this.db.orgTx(orgId, async (tx) => {
      const { ack, entry } = await this.loadForToken(tx, ackId);
      const [org] = await tx
        .select({ name: organizations.name, phone: organizations.phone })
        .from(organizations)
        .where(eq(organizations.id, orgId));
      const [customer] = await tx
        .select({ name: customers.name, terms: customers.paymentTermsDays })
        .from(customers)
        .where(eq(customers.id, entry.customerId));
      const items = await tx
        .select()
        .from(creditTransactionItems)
        .where(eq(creditTransactionItems.creditTransactionId, entry.id))
        .orderBy(creditTransactionItems.lineNo);

      // Previous balance = running balance just before this entry; current = latest balance.
      const txs = await tx.select().from(creditTransactions).where(eq(creditTransactions.customerId, entry.customerId));
      const pays = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.customerId, entry.customerId), eq(payments.verificationStatus, 'verified')));
      const ledger: LedgerEntry[] = [
        ...txs.map((t) => ({
          id: t.id,
          kind: t.kind,
          date: t.transactionDate,
          createdAt: t.createdAt.toISOString(),
          reference: t.reference,
          description: '',
          amount: t.amountPaise,
        })),
        ...pays.map((p) => ({
          id: p.id,
          // Sales credit notes reduce the balance as adjustments, not as money received.
          kind: p.method === 'credit_note' ? ('reversal' as const) : ('payment' as const),
          date: p.paymentDate,
          createdAt: p.createdAt.toISOString(),
          reference: p.reference,
          description: '',
          amount: p.amountPaise,
        })),
      ];
      const { rows, totals } = buildStatement(ledger);
      const row = rows.find((r) => r.id === entry.id);
      const previous = row ? row.balance - row.debit : 0;

      if (ipHash) {
        await this.audit.record(tx, {
          orgId,
          actorType: 'customer',
          action: 'ack.link_viewed',
          entityType: 'credit_transaction',
          entityId: entry.id,
          summary: `Customer opened the acknowledgement link for ${entry.reference}`,
          ipHash,
        });
      }

      return {
        shopName: org?.name ?? '',
        customerName: customer?.name ?? '',
        reference: entry.reference,
        transactionDate: entry.transactionDate,
        dueDate: entry.dueDate,
        description: entry.description,
        items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, amountPaise: i.amountPaise })),
        amountPaise: entry.amountPaise,
        previousBalancePaise: previous,
        currentBalancePaise: totals.closingBalance,
        ackStatus: entry.ackStatus,
        entryStatus: entry.status,
        actionAvailable: ack.status === 'active' && entry.status === 'posted' && AWAITING.has(entry.ackStatus),
        expiresAt: ack.expiresAt!.toISOString(),
        recordedAt: entry.createdAt.toISOString(),
        paymentTermsDays: customer?.terms ?? null,
        shopPhone: org?.phone ?? null,
      };
    });
  }

  async publicAct(
    token: string,
    input: PublicAckActionInput,
    client: { ipHash: string | null; userAgent: string | null },
  ): Promise<{ ackStatus: string; message: string }> {
    const { orgId, ackId } = await this.resolveToken(token);
    return this.db.orgTx(orgId, async (tx) => {
      const { ack, entry } = await this.loadForToken(tx, ackId);
      if (ack.status === 'used') throw new AppError('LINK_USED', 410, 'A response has already been recorded for this link');
      if (entry.status !== 'posted' || !AWAITING.has(entry.ackStatus)) {
        throw new AppError('LINK_USED', 410, 'This entry no longer needs a response');
      }
      const audit = (action: string, summary: string, metadata?: Record<string, unknown>) =>
        this.audit.record(tx, {
          orgId,
          actorType: 'customer',
          action,
          entityType: 'credit_transaction',
          entityId: entry.id,
          summary,
          metadata,
          ipHash: client.ipHash,
        });

      if (input.action === 'confirm') {
        await tx
          .update(creditAcknowledgements)
          .set({ status: 'used', action: 'confirm', actedAt: new Date(), ipHash: client.ipHash, userAgent: client.userAgent })
          .where(eq(creditAcknowledgements.id, ack.id));
        await tx
          .update(creditTransactions)
          .set({ ackStatus: 'acknowledged', ackMethod: 'link', acknowledgedAt: new Date() })
          .where(eq(creditTransactions.id, entry.id));
        await audit('ack.confirmed', `Customer confirmed ${entry.reference} via secure link`);
        return { ackStatus: 'acknowledged', message: 'Thank you. You have confirmed this entry.' };
      }

      const existing = await tx
        .select({ id: customerDisputes.id })
        .from(customerDisputes)
        .where(
          and(eq(customerDisputes.creditTransactionId, entry.id), inArray(customerDisputes.status, ['open', 'under_review'])),
        );
      if (existing.length) throw new AppError('LINK_USED', 409, 'A query about this entry is already open with the shop');

      const reason = input.action === 'dispute' ? input.reason : 'clarification_requested';
      const [dispute] = await tx
        .insert(customerDisputes)
        .values({ orgId, customerId: entry.customerId, creditTransactionId: entry.id, reason, raisedBy: 'customer' })
        .returning({ id: customerDisputes.id });
      await tx.insert(disputeMessages).values({ orgId, disputeId: dispute!.id, authorType: 'customer', message: input.message });
      await this.audit.event(tx, orgId, input.action === 'dispute' ? 'dispute.raised' : 'clarification.requested', 'dispute', dispute!.id, {
        creditTransactionId: entry.id,
      });

      if (input.action === 'dispute') {
        await tx
          .update(creditAcknowledgements)
          .set({ status: 'used', action: 'dispute', actedAt: new Date(), ipHash: client.ipHash, userAgent: client.userAgent })
          .where(eq(creditAcknowledgements.id, ack.id));
        await tx.update(creditTransactions).set({ ackStatus: 'disputed' }).where(eq(creditTransactions.id, entry.id));
        await audit('ack.disputed', `Customer disputed ${entry.reference} (${reason.replace(/_/g, ' ')})`, { disputeId: dispute!.id });
        return { ackStatus: 'disputed', message: 'Your dispute has been sent to the shop. The entry is marked as disputed.' };
      }

      // Clarification keeps the link usable so the customer can still confirm later. The entry is
      // visibly "clarification requested", never treated as acknowledged.
      await tx
        .update(creditAcknowledgements)
        .set({ action: 'clarify', note: input.message.slice(0, 1000), actedAt: new Date() })
        .where(eq(creditAcknowledgements.id, ack.id));
      await tx.update(creditTransactions).set({ ackStatus: 'clarification_requested' }).where(eq(creditTransactions.id, entry.id));
      await audit('ack.clarification_requested', `Customer asked for clarification on ${entry.reference}`, { disputeId: dispute!.id });
      return { ackStatus: 'clarification_requested', message: 'Your question has been sent to the shop.' };
    });
  }
}
