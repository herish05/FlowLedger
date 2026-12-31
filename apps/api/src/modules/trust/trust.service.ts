import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { SharedTrustSummaryDto, TrustEntryEvidenceDto, TrustProfileDto, TrustShareDto } from '@flowledger/contracts';
import {
  customerDisputes,
  customers,
  disputeMessages,
  organizations,
  portalUsers,
  trustMethodologyVersions,
  trustProfileAccessLogs,
  trustProfileShares,
  trustScoreSnapshots,
  type TenantTx,
} from '@flowledger/database';
import {
  computeTrustProfile,
  explainFactors,
  localDateInZone,
  TRUST_BAND_LABELS,
  TRUST_DISCLAIMER,
  TRUST_METHODOLOGY_VERSION,
  type LocalDate,
  type TrustEntry,
  type TrustProfile,
} from '@flowledger/domain';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AuditService } from '../../common/audit';
import { hashIp, maskPhone, randomToken, sha256 } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import type { PortalClient, PortalUser } from '../portal/portal.service';

type Lang = 'en' | 'hi' | 'pa';

export const SHARE_CONSENT_TEXT =
  'I agree to share my FlowLedger TrustScore summary: my score and band, the five factors behind it, on-time payment %, average delay, ' +
  'number of completed and confirmed entries, totals of credit taken and repaid, current outstanding and overdue totals, length of history ' +
  'and number of disputes. Shop names, individual transactions, my phone number and address are NOT shared. ' +
  'I can revoke this at any time. This is not a CIBIL or credit bureau score.';

interface LoadedEntry extends TrustEntry {
  reference: string;
}

@Injectable()
export class TrustService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------------ inputs (the ledger is the only source)

  private async loadEntries(tx: TenantTx, orgId: string, customerId: string, graceDays: number): Promise<LoadedEntry[]> {
    const rows = await tx.execute<Record<string, unknown>>(sql`
      select ct.id, ct.reference, ct.amount_paise, ct.transaction_date::text as date, ct.due_date::text as due, ct.ack_status, ct.status,
        (select d.status from customer_disputes d where d.credit_transaction_id = ct.id order by d.created_at desc limit 1) as dispute,
        coalesce((select json_agg(json_build_object('date', p.payment_date::text, 'amount', pa.amount_paise, 'kind', case when p.method in ('credit_note', 'waiver') then 'credit_note' else 'payment' end))
                  from payment_allocations pa join payments p on p.id = pa.payment_id
                  where pa.credit_transaction_id = ct.id and pa.voided_at is null and p.verification_status = 'verified'), '[]') as settlements
      from credit_transactions ct
      where ct.org_id = ${orgId} and ct.customer_id = ${customerId} and ct.kind in ('udhaar', 'opening_balance')`);
    return rows.rows.map((r) => {
      const d = r.dispute as string | null;
      return {
        id: String(r.id),
        reference: String(r.reference),
        amount: Number(r.amount_paise),
        date: String(r.date),
        dueDate: (r.due as string | null) ?? null,
        ackStatus: String(r.ack_status),
        status: r.status as 'posted' | 'reversed',
        dispute: d === 'open' || d === 'under_review' ? 'open' : d === 'resolved_corrected' ? 'corrected' : d === 'resolved_upheld' ? 'upheld' : 'none',
        settlements: (r.settlements as { date: string; amount: number; kind: 'payment' | 'credit_note' }[]).map((s) => ({ ...s, amount: Number(s.amount) })),
        graceDays,
      };
    });
  }

  private async loadPromises(tx: TenantTx, orgId: string, customerId: string) {
    const [r] = (
      await tx.execute<{ f: string; m: string }>(sql`
        select count(*) filter (where status = 'fulfilled') as f, count(*) filter (where status = 'missed') as m
        from payment_promises where org_id = ${orgId} and customer_id = ${customerId}`)
    ).rows;
    return { fulfilled: Number(r?.f ?? 0), missed: Number(r?.m ?? 0) };
  }

  private async orgInfo(tx: TenantTx, orgId: string) {
    const [o] = await tx.select({ name: organizations.name, tz: organizations.timezone, grace: organizations.trustGraceDays }).from(organizations).where(eq(organizations.id, orgId));
    if (!o) throw notFound('Business');
    return { ...o, today: localDateInZone(new Date(), o.tz) as LocalDate };
  }

  private async methodologyText(): Promise<string> {
    const [m] = await this.db.db.select({ d: trustMethodologyVersions.description }).from(trustMethodologyVersions).where(eq(trustMethodologyVersions.version, TRUST_METHODOLOGY_VERSION));
    return m?.d ?? '';
  }

  private toDto(p: TrustProfile, lang: Lang, calculatedAt: Date, methodology: string): TrustProfileDto {
    return {
      methodologyVersion: p.methodologyVersion,
      methodology,
      score: p.score,
      band: p.band,
      bandLabel: p.band ? TRUST_BAND_LABELS[p.band][lang] : null,
      insufficientReason: p.insufficientReason,
      factors: explainFactors(p.factors, lang),
      metrics: p.metrics,
      calculatedAt: calculatedAt.toISOString(),
      disclaimer: TRUST_DISCLAIMER,
    };
  }

  /** Store a snapshot only when the outcome changed, so "last calculated" reflects the latest real change. */
  private async snapshot(tx: TenantTx, orgId: string, customerId: string, p: TrustProfile): Promise<Date> {
    const { monthly: _monthly, historyDays: _h, ...stable } = p.metrics;
    const hash = sha256(JSON.stringify({ v: p.methodologyVersion, s: p.score, b: p.band, r: p.insufficientReason, f: p.factors, m: stable }));
    const [last] = await tx
      .select({ hash: trustScoreSnapshots.inputHash, at: trustScoreSnapshots.computedAt })
      .from(trustScoreSnapshots)
      .where(and(eq(trustScoreSnapshots.orgId, orgId), eq(trustScoreSnapshots.customerId, customerId)))
      .orderBy(desc(trustScoreSnapshots.computedAt))
      .limit(1);
    if (last?.hash === hash) return last.at;
    const [row] = await tx
      .insert(trustScoreSnapshots)
      .values({
        orgId,
        customerId,
        methodologyVersion: p.methodologyVersion,
        score: p.score,
        band: p.band,
        insufficientReason: p.insufficientReason,
        metrics: p.metrics,
        factors: p.factors,
        inputHash: hash,
      })
      .returning({ at: trustScoreSnapshots.computedAt });
    return row!.at;
  }

  // ------------------------------------------------------------------ shop side

  /** This shop's own records for one customer, with per-entry evidence, plus any profile the customer shared with this shop. */
  async customerProfile(ctx: OrgContext, customerId: string, lang: Lang) {
    const methodology = await this.methodologyText();
    const result = await this.db.tx(ctx, async (tx) => {
      const [c] = await tx.select({ id: customers.id, phone: customers.phone }).from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, customerId)));
      if (!c) throw notFound('Customer');
      const org = await this.orgInfo(tx, ctx.orgId);
      const entries = await this.loadEntries(tx, ctx.orgId, customerId, org.grace);
      const p = computeTrustProfile({ entries, promises: await this.loadPromises(tx, ctx.orgId, customerId), today: org.today, graceDays: org.grace });
      const at = await this.snapshot(tx, ctx.orgId, customerId, p);
      const byId = new Map(entries.map((e) => [e.id, e]));
      const evidence: TrustEntryEvidenceDto[] = p.entries.map((a) => {
        const e = byId.get(a.id)!;
        return { id: a.id, reference: e.reference, date: e.date, dueDate: e.dueDate, amountPaise: e.amount, evidence: a.evidence, outcome: a.outcome, delayDays: a.delayDays, counted: a.counted, weight: a.weight, note: a.note };
      });
      evidence.sort((x, y) => y.date.localeCompare(x.date));
      return { profile: this.toDto(p, lang, at, methodology), entries: evidence, phone: c.phone, graceDays: org.grace };
    });
    // Profiles this customer chose to share with this shop (matched by their verified portal phone).
    const shared = result.phone ? await this.activeSharesFor(ctx.orgId, result.phone) : [];
    return {
      profile: result.profile,
      entries: result.entries,
      graceDays: result.graceDays,
      scope: 'This shop only',
      sharedWithYou: shared.map((s) => ({ shareId: s.id, sharedAt: s.consentedAt.toISOString(), expiresAt: s.expiresAt.toISOString() })),
      notice: 'An informational tool to support your own decision. It does not approve credit or guarantee repayment.',
    };
  }

  private async activeSharesFor(orgId: string, phone: string) {
    return this.db.db
      .select({ id: trustProfileShares.id, consentedAt: trustProfileShares.consentedAt, expiresAt: trustProfileShares.expiresAt })
      .from(trustProfileShares)
      .innerJoin(portalUsers, eq(portalUsers.id, trustProfileShares.portalUserId))
      .where(and(eq(trustProfileShares.recipientOrgId, orgId), eq(portalUsers.phone, phone), isNull(trustProfileShares.revokedAt), gt(trustProfileShares.expiresAt, new Date())));
  }

  /** Band distribution across this shop's active customers (its own records only). */
  async overview(ctx: OrgContext) {
    const ids = await this.db.tx(ctx, async (tx) =>
      (await tx.execute<{ id: string; name: string }>(sql`select id, name from customers where org_id = ${ctx.orgId} and archived_at is null order by name limit 500`)).rows,
    );
    const bands = { excellent: 0, good: 0, fair: 0, needs_attention: 0, not_enough_history: 0 };
    const rows: { customerId: string; customerName: string; score: number | null; band: string | null; outstandingPaise: number; overduePaise: number; onTimePct: number | null }[] = [];
    for (const c of ids) {
      const r = await this.customerProfile(ctx, c.id, 'en');
      const p = r.profile;
      if (p.band) bands[p.band]++;
      else bands.not_enough_history++;
      rows.push({ customerId: c.id, customerName: c.name, score: p.score, band: p.band, outstandingPaise: p.metrics.outstandingPaise, overduePaise: p.metrics.overduePaise, onTimePct: p.metrics.onTimePct });
    }
    rows.sort((a, b) => b.overduePaise - a.overduePaise || b.outstandingPaise - a.outstandingPaise);
    return { bands, customers: rows, disclaimer: TRUST_DISCLAIMER };
  }

  /** Shares received by this business (active only). */
  async sharesReceived(ctx: OrgContext) {
    const rows = await this.db.db
      .select({ s: trustProfileShares, phone: portalUsers.phone })
      .from(trustProfileShares)
      .innerJoin(portalUsers, eq(portalUsers.id, trustProfileShares.portalUserId))
      .where(and(eq(trustProfileShares.recipientOrgId, ctx.orgId), isNull(trustProfileShares.revokedAt), gt(trustProfileShares.expiresAt, new Date())))
      .orderBy(desc(trustProfileShares.consentedAt));
    return rows.map(({ s, phone }) => ({ shareId: s.id, phone: maskPhone(phone), sharedAt: s.consentedAt.toISOString(), expiresAt: s.expiresAt.toISOString() }));
  }

  async viewSharedAsBusiness(ctx: OrgContext, shareId: string, lang: Lang): Promise<SharedTrustSummaryDto> {
    const [share] = await this.db.db
      .select()
      .from(trustProfileShares)
      .where(and(eq(trustProfileShares.id, shareId), eq(trustProfileShares.recipientOrgId, ctx.orgId), isNull(trustProfileShares.revokedAt), gt(trustProfileShares.expiresAt, new Date())));
    if (!share) throw notFound('Shared profile');
    await this.db.db.insert(trustProfileAccessLogs).values({ shareId: share.id, via: 'business', accessorOrgId: ctx.orgId, accessorUserId: ctx.userId, ipHash: ctx.ipHash });
    await this.db.tx(ctx, (tx) =>
      this.audit.record(tx, { orgId: ctx.orgId, actorType: 'user', actorUserId: ctx.userId, action: 'trust.shared_profile_viewed', entityType: 'trust_share', entityId: share.id, summary: 'Viewed a TrustScore summary a customer shared with this business', ipHash: ctx.ipHash }),
    );
    return this.summaryForShare(share, lang);
  }

  async viewSharedByLink(token: string, ipHash: string | null, lang: Lang): Promise<SharedTrustSummaryDto> {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw notFound('Shared profile');
    const [share] = await this.db.db.select().from(trustProfileShares).where(eq(trustProfileShares.tokenHash, sha256(token)));
    if (!share) throw notFound('Shared profile');
    if (share.revokedAt) throw new AppError('LINK_EXPIRED', 410, 'The customer has stopped sharing this profile');
    if (share.expiresAt <= new Date()) throw new AppError('LINK_EXPIRED', 410, 'This shared profile link has expired');
    await this.db.db.insert(trustProfileAccessLogs).values({ shareId: share.id, via: 'link', ipHash });
    return this.summaryForShare(share, lang);
  }

  private async summaryForShare(share: typeof trustProfileShares.$inferSelect, lang: Lang): Promise<SharedTrustSummaryDto> {
    const [u] = await this.db.db.select().from(portalUsers).where(eq(portalUsers.id, share.portalUserId));
    if (!u || u.status !== 'active') throw notFound('Shared profile');
    const combined = await this.combined(u.phone, lang);
    return {
      shareId: share.id,
      sharedAt: share.consentedAt.toISOString(),
      expiresAt: share.expiresAt.toISOString(),
      customerName: combined.customerName,
      // Totals and factors only: no shop names, transactions or contact details.
      profile: combined.profile,
      shopsCounted: combined.accounts.length,
    };
  }

  /** Organisation names are RLS-protected: read each one inside its own tenant context. */
  private async orgNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const id of new Set(ids.filter((x): x is string => Boolean(x)))) {
      const [o] = await this.db.orgTx(id, (tx) => tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, id)));
      if (o) out.set(id, o.name);
    }
    return out;
  }

  // ------------------------------------------------------------------ customer side (portal)

  private async accounts(phone: string) {
    const r = await this.db.db.execute<{ org_id: string; customer_id: string }>(sql`select * from portal_accounts(${phone})`);
    return r.rows.map((x) => ({ orgId: x.org_id, customerId: x.customer_id }));
  }

  /** One profile across every shop that has this verified number (each shop's grace period applies to its own entries). */
  async combined(phone: string, lang: Lang) {
    const methodology = await this.methodologyText();
    const all: (LoadedEntry & { shopName: string })[] = [];
    const promises = { fulfilled: 0, missed: 0 };
    const accounts: { customerId: string; shopName: string; profile: TrustProfileDto }[] = [];
    let customerName = '';
    let today: LocalDate = localDateInZone(new Date(), 'Asia/Kolkata');
    for (const a of await this.accounts(phone)) {
      await this.db.orgTx(a.orgId, async (tx) => {
        const org = await this.orgInfo(tx, a.orgId);
        today = org.today;
        const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, a.customerId));
        customerName ||= c?.name ?? '';
        const entries = await this.loadEntries(tx, a.orgId, a.customerId, org.grace);
        const pr = await this.loadPromises(tx, a.orgId, a.customerId);
        promises.fulfilled += pr.fulfilled;
        promises.missed += pr.missed;
        const p = computeTrustProfile({ entries, promises: pr, today: org.today, graceDays: org.grace });
        const at = await this.snapshot(tx, a.orgId, a.customerId, p);
        accounts.push({ customerId: a.customerId, shopName: org.name, profile: this.toDto(p, lang, at, methodology) });
        all.push(...entries.map((e) => ({ ...e, shopName: org.name })));
      });
    }
    const p = computeTrustProfile({ entries: all, promises, today, graceDays: 3 });
    const latest = accounts.map((a) => a.profile.calculatedAt).sort().at(-1);
    const byId = new Map(all.map((e) => [e.id, e]));
    const entries: TrustEntryEvidenceDto[] = p.entries
      .map((a) => {
        const e = byId.get(a.id)!;
        return { id: a.id, shopName: e.shopName, reference: e.reference, date: e.date, dueDate: e.dueDate, amountPaise: e.amount, evidence: a.evidence, outcome: a.outcome, delayDays: a.delayDays, counted: a.counted, weight: a.weight, note: a.note };
      })
      .sort((x, y) => y.date.localeCompare(x.date));
    return { customerName, profile: this.toDto(p, lang, latest ? new Date(latest) : new Date(), methodology), accounts, entries };
  }

  async portalProfile(user: PortalUser, lang: Lang) {
    const c = await this.combined(user.phone, lang);
    return {
      ...c,
      howItWorks: [
        'Only entries you confirmed, or that you paid, can count. Entries a shop recorded that you have not confirmed are shown but never counted against you.',
        'Anything you dispute stops counting until the shop resolves it.',
        `"Late" means paid after the agreed due date plus the shop's grace period.`,
        'Recent months matter most; delays older than one year no longer count.',
        'A missed payment promise is never treated as proof that you owe money.',
      ],
    };
  }

  /** Confirm whom a share code belongs to before the customer agrees. */
  async preview(code: string) {
    const r = await this.db.db.execute<{ org_id: string; name: string; city: string | null }>(sql`select * from org_by_trust_code(${code})`);
    const org = r.rows[0];
    if (!org) throw notFound('Business');
    return { businessName: org.name, city: org.city, willShare: SHARE_CONSENT_TEXT, consentText: SHARE_CONSENT_TEXT };
  }

  async createShare(user: PortalUser, input: { target: { type: 'business'; code: string } | { type: 'link' }; expiresInDays: number }): Promise<TrustShareDto> {
    let recipientOrgId: string | null = null;
    let token: string | null = null;
    if (input.target.type === 'business') {
      const r = await this.db.db.execute<{ org_id: string }>(sql`select org_id from org_by_trust_code(${input.target.code})`);
      recipientOrgId = r.rows[0]?.org_id ?? null;
      if (!recipientOrgId) throw notFound('Business');
    } else {
      token = randomToken();
    }
    const now = new Date();
    const [s] = await this.db.db
      .insert(trustProfileShares)
      .values({
        portalUserId: user.id,
        recipientOrgId,
        tokenHash: token ? sha256(token) : null,
        consentText: SHARE_CONSENT_TEXT,
        consentedAt: now,
        expiresAt: new Date(now.getTime() + input.expiresInDays * 86400_000),
      })
      .returning();
    const [dto] = await this.sharesOf(user, s!.id);
    return { ...dto!, url: token ? `${this.config.PUBLIC_APP_URL}/t/${token}` : null };
  }

  async sharesOf(user: PortalUser, onlyId?: string): Promise<TrustShareDto[]> {
    const rows = await this.db.db
      .select({
        s: trustProfileShares,
        n: sql<number>`(select count(*)::int from trust_profile_access_logs l where l.share_id = "trust_profile_shares"."id")`,
      })
      .from(trustProfileShares)
      .where(and(eq(trustProfileShares.portalUserId, user.id), onlyId ? eq(trustProfileShares.id, onlyId) : undefined))
      .orderBy(desc(trustProfileShares.createdAt));
    const names = await this.orgNames(rows.map((r) => r.s.recipientOrgId));
    const now = new Date();
    return rows.map(({ s, n }) => ({
      id: s.id,
      target: s.recipientOrgId ? 'business' : 'link',
      recipientName: s.recipientOrgId ? (names.get(s.recipientOrgId) ?? null) : null,
      url: null,
      scope: s.scope,
      consentText: s.consentText,
      consentedAt: s.consentedAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      revokedAt: s.revokedAt?.toISOString() ?? null,
      status: s.revokedAt ? 'revoked' : s.expiresAt <= now ? 'expired' : 'active',
      accessCount: n,
    }));
  }

  async revokeShare(user: PortalUser, shareId: string) {
    const [s] = await this.db.db
      .update(trustProfileShares)
      .set({ revokedAt: new Date() })
      .where(and(eq(trustProfileShares.id, shareId), eq(trustProfileShares.portalUserId, user.id), isNull(trustProfileShares.revokedAt)))
      .returning({ id: trustProfileShares.id });
    if (!s) throw notFound('Share');
    return { ok: true };
  }

  async accessHistory(user: PortalUser) {
    const rows = await this.db.db
      .select({ at: trustProfileAccessLogs.accessedAt, via: trustProfileAccessLogs.via, orgId: trustProfileAccessLogs.accessorOrgId, shareId: trustProfileAccessLogs.shareId })
      .from(trustProfileAccessLogs)
      .innerJoin(trustProfileShares, eq(trustProfileShares.id, trustProfileAccessLogs.shareId))
      .where(eq(trustProfileShares.portalUserId, user.id))
      .orderBy(desc(trustProfileAccessLogs.accessedAt))
      .limit(100);
    const names = await this.orgNames(rows.map((r) => r.orgId));
    return rows.map((r) => ({
      shareId: r.shareId,
      accessedAt: r.at.toISOString(),
      via: r.via,
      viewer: r.via === 'business' ? (names.get(r.orgId ?? '') ?? 'A business') : 'Someone with your link',
    }));
  }

  /**
   * Trust Profile disputes. Entry-level reasons go through the normal dispute flow (the entry stops counting
   * immediately); "wrong_customer" challenges the whole account. Nothing is ever erased: corrections are reversals.
   */
  async dispute(user: PortalUser, customerId: string, input: { reason: string; entryId?: string; message: string; evidenceReference?: string }, client: PortalClient) {
    const acct = (await this.accounts(user.phone)).find((a) => a.customerId === customerId);
    if (!acct) throw notFound('Account');
    if (!input.entryId && input.reason !== 'wrong_customer') throw new AppError('VALIDATION_FAILED', 400, 'Choose the entry you are disputing');
    const message = input.evidenceReference ? `${input.message}\n\nEvidence reference: ${input.evidenceReference}` : input.message;
    return this.db.orgTx(acct.orgId, async (tx) => {
      if (input.entryId) {
        const [e] = await tx.execute<{ id: string; status: string; ack_status: string; reference: string }>(sql`
          select id, status, ack_status, reference from credit_transactions where org_id = ${acct.orgId} and customer_id = ${customerId} and id = ${input.entryId} and kind in ('udhaar', 'opening_balance') for update`).then((r) => r.rows);
        if (!e) throw notFound('Entry');
        if (e.status !== 'posted') throw invalidState('This entry was already corrected by the shop');
        const open = await tx.select({ id: customerDisputes.id }).from(customerDisputes).where(and(eq(customerDisputes.creditTransactionId, e.id), inArray(customerDisputes.status, ['open', 'under_review'])));
        if (open.length) throw new AppError('CONFLICT', 409, 'A dispute about this entry is already open');
      } else {
        const open = await tx.select({ id: customerDisputes.id }).from(customerDisputes).where(and(eq(customerDisputes.customerId, customerId), eq(customerDisputes.reason, 'wrong_customer'), inArray(customerDisputes.status, ['open', 'under_review'])));
        if (open.length) throw new AppError('CONFLICT', 409, 'You have already told this shop that this account is not yours');
      }
      const [d] = await tx
        .insert(customerDisputes)
        .values({ orgId: acct.orgId, customerId, creditTransactionId: input.entryId ?? null, reason: input.reason as (typeof customerDisputes.$inferInsert)['reason'], raisedBy: 'customer' })
        .returning({ id: customerDisputes.id });
      await tx.insert(disputeMessages).values({ orgId: acct.orgId, disputeId: d!.id, authorType: 'customer', message });
      if (input.entryId) await tx.execute(sql`update credit_transactions set ack_status = 'disputed' where id = ${input.entryId}`);
      await this.audit.event(tx, acct.orgId, 'dispute.raised', 'dispute', d!.id, { creditTransactionId: input.entryId ?? null, via: 'trust_profile' });
      await this.audit.record(tx, {
        orgId: acct.orgId,
        actorType: 'customer',
        action: 'trust.dispute_raised',
        entityType: input.entryId ? 'credit_transaction' : 'customer',
        entityId: input.entryId ?? customerId,
        summary: `Customer disputed ${input.entryId ? 'an entry' : 'the whole account (not me)'} from their Trust Profile (${input.reason.replace(/_/g, ' ')})`,
        ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
      });
      return { disputeId: d!.id, status: 'open', message: 'Sent to the shop. This entry no longer counts in your profile until it is resolved.' };
    });
  }

  /** Every dispute and its outcome, across the customer's shops (correction history). */
  async corrections(user: PortalUser) {
    const out: { shopName: string; disputeId: string; reason: string; status: string; entryReference: string | null; createdAt: string; resolvedAt: string | null; messages: { from: string; message: string; at: string }[] }[] = [];
    for (const a of await this.accounts(user.phone)) {
      await this.db.orgTx(a.orgId, async (tx) => {
        const org = await this.orgInfo(tx, a.orgId);
        const ds = await tx.execute<Record<string, unknown>>(sql`
          select d.id, d.reason, d.status, d.created_at, d.resolved_at, ct.reference from customer_disputes d
          left join credit_transactions ct on ct.id = d.credit_transaction_id
          where d.org_id = ${a.orgId} and d.customer_id = ${a.customerId} order by d.created_at desc`);
        for (const d of ds.rows) {
          const msgs = await tx.select().from(disputeMessages).where(eq(disputeMessages.disputeId, String(d.id))).orderBy(disputeMessages.createdAt);
          out.push({
            shopName: org.name,
            disputeId: String(d.id),
            reason: String(d.reason),
            status: String(d.status),
            entryReference: (d.reference as string | null) ?? null,
            createdAt: new Date(d.created_at as string).toISOString(),
            resolvedAt: d.resolved_at ? new Date(d.resolved_at as string).toISOString() : null,
            messages: msgs.map((m) => ({ from: m.authorType === 'customer' ? 'You' : 'Shop', message: m.message, at: m.createdAt.toISOString() })),
          });
        }
      });
    }
    return out.sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  }
}
