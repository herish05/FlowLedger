import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import type { PortalAccountSummary, PortalLedgerDto, PortalSessionDto } from '@flowledger/contracts';
import {
  creditAcknowledgements,
  creditTransactions,
  customerDisputes,
  customers,
  disputeMessages,
  organizations,
  payments,
  abuseReports,
  portalOtps,
  portalSessions,
  portalUsers,
  type TenantTx,
} from '@flowledger/database';
import type { MessagingProvider } from '@flowledger/messaging';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AuditService } from '../../common/audit';
import { hashIp, maskPhone, randomOtp, randomToken, sha256, hmacHex } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError, notFound, invalidState } from '../../common/errors';
import { customerStatementInTx } from '../customers/customers.service';
import { MESSAGING_PROVIDER } from '../messaging/messaging.module';
import { renderReceiptPdf, type ReceiptData } from '../payments/receipt-pdf';
import { localDateInZone } from '@flowledger/domain';

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTPS_PER_HOUR = 5;
const MAX_OTP_ATTEMPTS = 5;
export const PORTAL_SESSION_TTL_S = 7 * 24 * 3600;
const AWAITING = new Set(['pending', 'clarification_requested']);

export interface PortalClient {
  ip?: string;
  userAgent?: string;
}
export interface PortalUser {
  id: string;
  phone: string;
}

const unauthorized = () => new AppError('UNAUTHENTICATED', 401, 'Please sign in with your phone number');

@Injectable()
export class PortalService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------------ sign in with OTP

  /**
   * Same answer whether or not any shop knows this number (no enumeration). An OTP is sent only when at
   * least one shop has the number on a customer record and the portal on; at most 5 per hour per number.
   */
  async requestOtp(phone: string, client: PortalClient): Promise<{ ok: true; expiresInSeconds: number }> {
    if (!this.messaging.supports('sms')) {
      throw new AppError('INVALID_STATE', 409, 'Sign-in by SMS code is not available yet. Ask your shop for your account link.');
    }
    const linked = await this.accountIds(phone);
    const [recent] = await this.db.db
      .select({ n: sql<number>`count(*)::int` })
      .from(portalOtps)
      .where(and(eq(portalOtps.phone, phone), gt(portalOtps.createdAt, new Date(Date.now() - 3600_000))));
    if (linked.length && (recent?.n ?? 0) < MAX_OTPS_PER_HOUR) {
      const code = randomOtp();
      const [row] = await this.db.db
        .insert(portalOtps)
        .values({ phone, codeHash: this.otpHash(phone, code), expiresAt: new Date(Date.now() + OTP_TTL_MS), ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET) })
        .returning({ id: portalOtps.id });
      await this.messaging.send({
        channel: 'sms',
        to: phone,
        templateKey: 'portal.otp',
        idempotencyKey: `portal-otp:${row!.id}`,
        body: `${code} is your FlowLedger code to view your shop accounts. Valid for 10 minutes. Do not share it. FlowLedger never asks for your UPI PIN.`,
      });
    }
    return { ok: true, expiresInSeconds: OTP_TTL_MS / 1000 };
  }

  async verifyOtp(phone: string, code: string, client: PortalClient): Promise<{ token: string; session: PortalSessionDto }> {
    // Count the attempt on the newest live code first (committed even when the code is wrong).
    const [otp] = await this.db.db.execute<{ id: string; code_hash: string; attempts: number }>(sql`
      update portal_otps set attempts = attempts + 1
      where id = (select id from portal_otps where phone = ${phone} and used_at is null and expires_at > now()
                  order by created_at desc limit 1)
        and attempts < ${MAX_OTP_ATTEMPTS}
      returning id, code_hash, attempts`).then((r) => r.rows);
    if (!otp || otp.code_hash !== this.otpHash(phone, code)) {
      const left = otp ? MAX_OTP_ATTEMPTS - otp.attempts : 0;
      throw new AppError('UNAUTHENTICATED', 401, left > 0 ? `That code is not right. ${left} attempt${left === 1 ? '' : 's'} left.` : 'The code has expired. Ask for a new one.');
    }
    const [used] = await this.db.db
      .update(portalOtps)
      .set({ usedAt: new Date() })
      .where(and(eq(portalOtps.id, otp.id), isNull(portalOtps.usedAt)))
      .returning({ id: portalOtps.id });
    if (!used) throw new AppError('UNAUTHENTICATED', 401, 'The code was already used. Ask for a new one.');

    const [user] = await this.db.db
      .insert(portalUsers)
      .values({ phone, lastLoginAt: new Date() })
      .onConflictDoUpdate({ target: portalUsers.phone, set: { lastLoginAt: new Date() } })
      .returning();
    if (user!.status !== 'active') throw new AppError('FORBIDDEN', 403, 'This number cannot use the portal. Please contact the shop.');
    const token = randomToken();
    await this.db.db.insert(portalSessions).values({
      portalUserId: user!.id,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + PORTAL_SESSION_TTL_S * 1000),
      userAgent: client.userAgent?.slice(0, 300) ?? null,
    });
    return { token, session: await this.session({ id: user!.id, phone }) };
  }

  async authenticate(token: string | undefined): Promise<PortalUser> {
    if (!token || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw unauthorized();
    const [row] = await this.db.db
      .select({ id: portalUsers.id, phone: portalUsers.phone, status: portalUsers.status })
      .from(portalSessions)
      .innerJoin(portalUsers, eq(portalUsers.id, portalSessions.portalUserId))
      .where(and(eq(portalSessions.tokenHash, sha256(token)), isNull(portalSessions.revokedAt), gt(portalSessions.expiresAt, new Date())));
    if (!row || row.status !== 'active') throw unauthorized();
    return { id: row.id, phone: row.phone };
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.db.db.update(portalSessions).set({ revokedAt: new Date() }).where(eq(portalSessions.tokenHash, sha256(token)));
  }

  // ------------------------------------------------------------------ accounts

  async session(user: PortalUser): Promise<PortalSessionDto> {
    const ids = await this.accountIds(user.phone);
    const accounts: PortalAccountSummary[] = [];
    for (const a of ids) accounts.push(await this.db.orgTx(a.orgId, (tx) => this.summary(tx, a.orgId, a.customerId)));
    accounts.sort((x, y) => y.balancePaise - x.balancePaise || x.shopName.localeCompare(y.shopName));
    return { phone: maskPhone(user.phone)!, accounts };
  }

  async ledger(user: PortalUser, customerId: string): Promise<PortalLedgerDto> {
    const { orgId } = await this.own(user, customerId);
    return this.db.orgTx(orgId, async (tx) => {
      const account = await this.summary(tx, orgId, customerId);
      const statement = await customerStatementInTx(tx, orgId, customerId);
      const entries = await tx.execute<Record<string, string | null>>(sql`
        select ct.id, ct.reference, ct.transaction_date::text as date, ct.due_date::text as due, ct.description, ct.invoice_number,
               ct.amount_paise, ct.status, ct.ack_status,
               ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                 where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0) as open,
               exists (select 1 from customer_disputes d where d.credit_transaction_id = ct.id and d.status in ('open', 'under_review')) as open_query
        from credit_transactions ct
        where ct.org_id = ${orgId} and ct.customer_id = ${customerId} and ct.kind in ('udhaar', 'opening_balance')
        order by ct.transaction_date desc, ct.created_at desc`);
      const pays = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.orgId, orgId), eq(payments.customerId, customerId), eq(payments.verificationStatus, 'verified')));
      const [c] = await tx.select({ email: customers.email, address: customers.address }).from(customers).where(eq(customers.id, customerId));
      const [org] = await tx.select({ name: organizations.name, upi: organizations.upiVpa }).from(organizations).where(eq(organizations.id, orgId));

      let payOptions: PortalLedgerDto['payOptions'] = null;
      if (org?.upi && account.balancePaise > 0) {
        const amount = (account.balancePaise / 100).toFixed(2);
        const params = new URLSearchParams({ pa: org.upi, pn: org.name, am: amount, cu: 'INR', tn: `Payment to ${org.name}`.slice(0, 50) });
        const upiLink = `upi://pay?${params.toString()}`;
        const svg = await QRCode.toString(upiLink, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
        payOptions = {
          upiLink,
          qrSvgDataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
          amountPaise: account.balancePaise,
          note: 'Pay in any UPI app. Your balance goes down once the shop confirms it received the money. Never share your UPI PIN with anyone.',
        };
      }

      return {
        account,
        rows: statement.rows,
        entries: entries.rows.map((e) => ({
          id: e.id!,
          reference: e.reference!,
          date: e.date!,
          dueDate: e.due ?? null,
          description: e.description!,
          invoiceNumber: e.invoice_number ?? null,
          amountPaise: Number(e.amount_paise),
          openPaise: e.status === 'posted' ? Math.max(0, Number(e.open)) : 0,
          status: e.status as 'posted' | 'reversed',
          ackStatus: e.ack_status!,
          canAcknowledge: e.status === 'posted' && AWAITING.has(e.ack_status!),
          canQuery: e.status === 'posted' && !(e.open_query as unknown as boolean),
        })),
        payments: pays
          .filter((p) => p.method !== 'credit_note' && p.method !== 'waiver')
          .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))
          .map((p) => ({ id: p.id, reference: p.reference, date: p.paymentDate, method: p.method, amountPaise: p.amountPaise, reversed: p.reversedAt !== null })),
        contact: { email: c?.email ?? null, address: c?.address ?? null },
        payOptions,
      };
    });
  }

  // ------------------------------------------------------------------ customer actions

  async acknowledge(user: PortalUser, customerId: string, entryId: string, client: PortalClient): Promise<{ ackStatus: string }> {
    const { orgId } = await this.own(user, customerId);
    return this.db.orgTx(orgId, async (tx) => {
      const entry = await this.entryForUpdate(tx, orgId, customerId, entryId);
      if (entry.status !== 'posted' || !AWAITING.has(entry.ackStatus)) throw new AppError('INVALID_STATE', 409, 'This entry does not need confirming');
      // Any outstanding links/QRs for this entry are superseded by the portal confirmation.
      await tx
        .update(creditAcknowledgements)
        .set({ status: 'revoked' })
        .where(and(eq(creditAcknowledgements.creditTransactionId, entry.id), eq(creditAcknowledgements.status, 'active')));
      await tx.insert(creditAcknowledgements).values({
        orgId,
        creditTransactionId: entry.id,
        method: 'portal',
        status: 'used',
        action: 'confirm',
        actedAt: new Date(),
        ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
        userAgent: client.userAgent?.slice(0, 300) ?? null,
      });
      await tx.update(creditTransactions).set({ ackStatus: 'acknowledged', ackMethod: 'portal', acknowledgedAt: new Date() }).where(eq(creditTransactions.id, entry.id));
      await this.customerAudit(tx, orgId, client, 'ack.confirmed', entry.id, `Customer confirmed ${entry.reference} in the customer portal`);
      return { ackStatus: 'acknowledged' };
    });
  }

  /** Dispute an entry, or ask for a correction / clarification (reason "clarification_requested"). */
  async query(
    user: PortalUser,
    customerId: string,
    entryId: string,
    input: { reason: string; message: string },
    client: PortalClient,
  ): Promise<{ ackStatus: string; disputeId: string }> {
    const { orgId } = await this.own(user, customerId);
    return this.db.orgTx(orgId, async (tx) => {
      const entry = await this.entryForUpdate(tx, orgId, customerId, entryId);
      if (entry.status !== 'posted') throw new AppError('INVALID_STATE', 409, 'This entry has already been corrected by the shop');
      const open = await tx
        .select({ id: customerDisputes.id })
        .from(customerDisputes)
        .where(and(eq(customerDisputes.creditTransactionId, entry.id), inArray(customerDisputes.status, ['open', 'under_review'])));
      if (open.length) throw new AppError('CONFLICT', 409, 'A query about this entry is already open with the shop');
      const reason = input.reason as (typeof customerDisputes.$inferInsert)['reason'];
      const [d] = await tx
        .insert(customerDisputes)
        .values({ orgId, customerId, creditTransactionId: entry.id, reason, raisedBy: 'customer' })
        .returning({ id: customerDisputes.id });
      await tx.insert(disputeMessages).values({ orgId, disputeId: d!.id, authorType: 'customer', message: input.message });
      const clarify = input.reason === 'clarification_requested';
      // A question never counts as acknowledgement; an acknowledged entry keeps its acknowledgement history.
      const nextAck = clarify ? (AWAITING.has(entry.ackStatus) ? 'clarification_requested' : entry.ackStatus) : 'disputed';
      await tx.update(creditTransactions).set({ ackStatus: nextAck as typeof entry.ackStatus }).where(eq(creditTransactions.id, entry.id));
      await this.audit.event(tx, orgId, clarify ? 'clarification.requested' : 'dispute.raised', 'dispute', d!.id, { creditTransactionId: entry.id, via: 'portal' });
      await this.customerAudit(
        tx,
        orgId,
        client,
        clarify ? 'ack.clarification_requested' : 'ack.disputed',
        entry.id,
        `Customer ${clarify ? 'asked for a correction/clarification on' : 'disputed'} ${entry.reference} in the customer portal`,
      );
      return { ackStatus: nextAck, disputeId: d!.id };
    });
  }

  /** Customers may update how the shop reaches them. Phone is their identity and is changed only by the shop. */
  async updateContact(user: PortalUser, customerId: string, input: { email?: string | null; address?: string | null }, client: PortalClient) {
    const { orgId } = await this.own(user, customerId);
    return this.db.orgTx(orgId, async (tx) => {
      const [before] = await tx.select({ email: customers.email, address: customers.address }).from(customers).where(eq(customers.id, customerId));
      const patch: { email?: string | null; address?: string | null; updatedAt: Date } = { updatedAt: new Date() };
      if (input.email !== undefined) patch.email = input.email;
      if (input.address !== undefined) patch.address = input.address;
      await tx.update(customers).set(patch).where(and(eq(customers.orgId, orgId), eq(customers.id, customerId)));
      await this.audit.record(tx, {
        orgId,
        actorType: 'customer',
        action: 'customer.contact_updated_by_customer',
        entityType: 'customer',
        entityId: customerId,
        summary: 'Customer updated their contact details in the portal',
        metadata: { before, after: { email: patch.email, address: patch.address } },
        ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
      });
      return { email: patch.email ?? before?.email ?? null, address: patch.address ?? before?.address ?? null };
    });
  }

  async receipt(user: PortalUser, customerId: string, paymentId: string): Promise<{ filename: string; data: Buffer }> {
    const { orgId } = await this.own(user, customerId);
    const data = await this.db.orgTx(orgId, (tx) => loadReceiptData(tx, orgId, paymentId, customerId));
    return { filename: `receipt-${data.reference}.pdf`, data: await renderReceiptPdf(data) };
  }

  async reportAbuse(user: PortalUser, input: { customerId?: string; category: (typeof abuseReports.$inferInsert)['category']; description: string }) {
    const orgId = input.customerId ? (await this.own(user, input.customerId)).orgId : null;
    await this.db.db.insert(abuseReports).values({ orgId, reporterType: 'customer', reporterRef: user.id, category: input.category, description: input.description });
    return { ok: true, message: 'Thank you. FlowLedger will review your report. The shop is not told who reported it.' };
  }

  // ------------------------------------------------------------------ helpers

  private otpHash(phone: string, code: string) {
    return hmacHex(`${phone}:${code}`, this.config.JWT_ACCESS_SECRET);
  }

  private async accountIds(phone: string): Promise<{ orgId: string; customerId: string }[]> {
    const r = await this.db.db.execute<{ org_id: string; customer_id: string }>(sql`select * from portal_accounts(${phone})`);
    return r.rows.map((x) => ({ orgId: x.org_id, customerId: x.customer_id }));
  }

  /** The customer record must belong to this verified phone; anything else is "not found". */
  private async own(user: PortalUser, customerId: string): Promise<{ orgId: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(customerId)) throw notFound('Account');
    const match = (await this.accountIds(user.phone)).find((a) => a.customerId === customerId);
    if (!match) throw notFound('Account');
    return { orgId: match.orgId };
  }

  private async entryForUpdate(tx: TenantTx, orgId: string, customerId: string, entryId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(entryId)) throw notFound('Entry');
    const [entry] = await tx
      .select()
      .from(creditTransactions)
      .where(and(eq(creditTransactions.orgId, orgId), eq(creditTransactions.customerId, customerId), eq(creditTransactions.id, entryId)))
      .for('update');
    if (!entry || (entry.kind !== 'udhaar' && entry.kind !== 'opening_balance')) throw notFound('Entry');
    return entry;
  }

  private customerAudit(tx: TenantTx, orgId: string, client: PortalClient, action: string, entryId: string, summary: string) {
    return this.audit.record(tx, {
      orgId,
      actorType: 'customer',
      action,
      entityType: 'credit_transaction',
      entityId: entryId,
      summary,
      metadata: { via: 'portal' },
      ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
    });
  }

  private async summary(tx: TenantTx, orgId: string, customerId: string): Promise<PortalAccountSummary> {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    const today = localDateInZone(new Date(), org?.timezone ?? 'Asia/Kolkata');
    const [r] = (
      await tx.execute<Record<string, string | null>>(sql`
        select c.name,
          coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
          - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0) as balance,
          coalesce((select sum(ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
              where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0))
            from credit_transactions ct where ct.customer_id = c.id and ct.status = 'posted' and ct.kind in ('udhaar', 'opening_balance')
              and ct.due_date < ${today}), 0) as overdue,
          (select min(ct.due_date)::text from credit_transactions ct where ct.customer_id = c.id and ct.status = 'posted'
              and ct.kind in ('udhaar', 'opening_balance') and ct.due_date >= ${today}
              and ct.amount_paise > coalesce((select sum(pa.amount_paise) from payment_allocations pa
                where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0)) as next_due,
          (select count(*) from credit_transactions ct where ct.customer_id = c.id and ct.status = 'posted'
              and ct.kind = 'udhaar' and ct.ack_status in ('pending', 'clarification_requested')) as pending
        from customers c where c.id = ${customerId}`)
    ).rows;
    return {
      customerId,
      shopName: org?.name ?? '',
      shopPhone: org?.phone ?? null,
      customerName: r?.name ?? '',
      balancePaise: Number(r?.balance ?? 0),
      overduePaise: Number(r?.overdue ?? 0),
      nextDueDate: r?.next_due ?? null,
      pendingAcknowledgements: Number(r?.pending ?? 0),
    };
  }
}

/** Receipt data for a verified payment (shared by the staff app and the portal). */
export async function loadReceiptData(tx: TenantTx, orgId: string, paymentId: string, customerId?: string): Promise<ReceiptData> {
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) throw notFound('Payment');
  const [p] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.orgId, orgId), eq(payments.id, paymentId), eq(payments.verificationStatus, 'verified')));
  if (!p || p.method === 'credit_note' || p.method === 'waiver' || (customerId && p.customerId !== customerId)) throw notFound('Payment');
  if (p.reversedAt) throw invalidState('This payment was undone, so it has no receipt');
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, p.customerId));
  const applied = await tx.execute<{ reference: string; amount: string }>(sql`
    select ct.reference, pa.amount_paise as amount from payment_allocations pa join credit_transactions ct on ct.id = pa.credit_transaction_id
    where pa.payment_id = ${p.id} and pa.voided_at is null order by pa.created_at`);
  // Balance right after this payment, in recording order. The time stays inside SQL: a JS Date would drop the
  // microseconds, and the payment itself would then look later than its own timestamp.
  const [after] = (
    await tx.execute<{ balance: string }>(sql`
      select coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions
                       where customer_id = ${p.customerId} and created_at <= (select created_at from payments where id = ${p.id})), 0)
           - coalesce((select sum(amount_paise) from payments where customer_id = ${p.customerId} and verification_status = 'verified'
                       and created_at <= (select created_at from payments where id = ${p.id})), 0) as balance`)
  ).rows;
  return {
    shopName: org?.name ?? '',
    shopAddress: org?.address ?? null,
    shopPhone: org?.phone ?? null,
    customerName: c?.name ?? '',
    reference: p.reference,
    paymentDate: p.paymentDate,
    method: p.method,
    externalReference: p.externalReference,
    amountPaise: p.amountPaise,
    appliedTo: applied.rows.map((a) => ({ reference: a.reference, amountPaise: Number(a.amount) })),
    advancePaise: p.unappliedPaise,
    balanceAfterPaise: Number(after?.balance ?? 0),
  };
}
