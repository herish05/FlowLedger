import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import {
  createStatementSchema,
  listStatementsQuery,
  publicStatementQuerySchema,
  shareStatementSchema,
  type Paginated,
  type PublicStatementView,
  type StatementDto,
  type StatementRowSnapshot,
  type StatementShareResponse,
  type StatementSummaryDto,
} from '@flowledger/contracts';
import {
  computePeriodStatement,
  creditTransactions,
  customerDisputes,
  customers,
  customerStatements,
  disputeMessages,
  generateStatement,
  notificationLogs,
  organizations,
  statementAccessTokens,
  templateBody,
  users,
  type TenantTx,
} from '@flowledger/database';
import { formatINR, formatLocalDate, localDateInZone, renderTemplate } from '@flowledger/domain';
import type { MessagingProvider } from '@flowledger/messaging';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { maskPhone, randomToken, sha256 } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { MESSAGING_PROVIDER } from '../messaging/messaging.module';
import { renderStatementPdf } from './statement-pdf';

type StatementRow = typeof customerStatements.$inferSelect;

@Injectable()
export class StatementsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
  ) {}

  private async toDto(tx: TenantTx, s: StatementRow): Promise<StatementDto> {
    const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, s.customerId));
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, s.orgId));
    const [by] = s.generatedBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, s.generatedBy)) : [];
    // Reproducibility check: recompute from today's ledger and compare fingerprints.
    const { hash } = await computePeriodStatement(tx, s.orgId, s.customerId, s.periodStart, s.periodEnd);
    return {
      id: s.id,
      statementNumber: s.statementNumber,
      customerId: s.customerId,
      customerName: c?.name ?? '',
      periodStart: s.periodStart,
      periodEnd: s.periodEnd,
      generationType: s.generationType,
      openingPaise: s.openingPaise,
      udhaarPaise: s.udhaarPaise,
      paymentsPaise: s.paymentsPaise,
      adjustmentsPaise: s.adjustmentsPaise,
      closingPaise: s.closingPaise,
      rows: s.rows as StatementRowSnapshot[],
      contentHash: s.contentHash,
      generatedAt: s.createdAt.toISOString(),
      generatedByName: by?.name ?? (s.generatedBy ? null : 'FlowLedger (monthly)'),
      matchesCurrentLedger: hash === s.contentHash,
      business: { name: org?.name ?? '', address: org?.address ?? null, phone: org?.phone ?? null, gstin: org?.gstin ?? null },
    };
  }

  private summary(s: StatementRow, customerName: string): StatementSummaryDto {
    return {
      id: s.id,
      statementNumber: s.statementNumber,
      customerId: s.customerId,
      customerName,
      periodStart: s.periodStart,
      periodEnd: s.periodEnd,
      generationType: s.generationType,
      openingPaise: s.openingPaise,
      closingPaise: s.closingPaise,
      generatedAt: s.createdAt.toISOString(),
    };
  }

  private async load(tx: TenantTx, orgId: string, id: string): Promise<StatementRow> {
    const [s] = await tx.select().from(customerStatements).where(and(eq(customerStatements.orgId, orgId), eq(customerStatements.id, id)));
    if (!s) throw notFound('Statement');
    return s;
  }

  create(ctx: OrgContext, customerId: string, input: z.output<typeof createStatementSchema>): Promise<StatementDto> {
    return this.db.tx(ctx, async (tx) => {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, customerId)));
      if (!c) throw notFound('Customer');
      const today = localDateInZone(new Date(), ctx.timezone);
      if (input.periodEnd > today) throw new AppError('VALIDATION_FAILED', 400, 'A statement cannot end in the future');
      const { statement } = await generateStatement(tx, {
        orgId: ctx.orgId,
        customerId,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        type: 'manual',
        userId: ctx.userId,
        today,
      });
      return this.toDto(tx, statement);
    });
  }

  list(ctx: OrgContext, q: z.output<typeof listStatementsQuery>): Promise<Paginated<StatementSummaryDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where: SQL | undefined = and(eq(customerStatements.orgId, ctx.orgId), q.customerId ? eq(customerStatements.customerId, q.customerId) : undefined);
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(customerStatements).where(where);
      const rows = await tx
        .select({ s: customerStatements, name: customers.name })
        .from(customerStatements)
        .innerJoin(customers, eq(customers.id, customerStatements.customerId))
        .where(where)
        .orderBy(desc(customerStatements.periodEnd), desc(customerStatements.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      return { items: rows.map((r) => this.summary(r.s, r.name)), page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  get(ctx: OrgContext, id: string): Promise<StatementDto> {
    return this.db.tx(ctx, async (tx) => this.toDto(tx, await this.load(tx, ctx.orgId, id)));
  }

  async pdf(ctx: OrgContext, id: string): Promise<{ filename: string; data: Buffer }> {
    const dto = await this.get(ctx, id);
    return { filename: `${dto.statementNumber}.pdf`, data: await renderStatementPdf(dto) };
  }

  /** Create an expiring link for the customer and optionally send it through a messaging channel. */
  async share(ctx: OrgContext, id: string, input: z.output<typeof shareStatementSchema>): Promise<StatementShareResponse> {
    if (input.channel !== 'link' && !this.messaging.supports(input.channel)) {
      throw invalidState('This cannot be sent automatically yet. Create a link and share it yourself.');
    }
    const prepared = await this.db.tx(ctx, async (tx) => {
      const s = await this.load(tx, ctx.orgId, id);
      const [c] = await tx.select().from(customers).where(eq(customers.id, s.customerId));
      const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, ctx.orgId));
      const recipient = input.channel === 'email' ? c?.email : input.channel === 'link' ? null : c?.phone;
      if (input.channel !== 'link' && !recipient) {
        throw new AppError('VALIDATION_FAILED', 400, input.channel === 'email' ? 'This customer has no email address' : 'This customer has no mobile number');
      }
      if (input.channel !== 'link' && !c?.contactConsent) {
        throw new AppError('VALIDATION_FAILED', 400, 'The customer has not agreed to be contacted. Share the link in person instead.');
      }
      const token = randomToken();
      const expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);
      const [t] = await tx
        .insert(statementAccessTokens)
        .values({ orgId: ctx.orgId, statementId: s.id, tokenHash: sha256(token), expiresAt, createdBy: ctx.userId })
        .returning({ id: statementAccessTokens.id });
      const url = `${this.config.PUBLIC_APP_URL}/s/${token}`;
      let logId: string | null = null;
      let body = '';
      if (input.channel !== 'link') {
        body = renderTemplate(templateBody('statement.share', c!.preferredLanguage), {
          customer: c!.name,
          shop: org?.name ?? '',
          period: `${formatLocalDate(s.periodStart)} – ${formatLocalDate(s.periodEnd)}`,
          balance: formatINR(s.closingPaise),
          link: url,
        });
        const [log] = await tx
          .insert(notificationLogs)
          .values({
            orgId: ctx.orgId,
            customerId: c!.id,
            channel: input.channel,
            templateKey: 'statement.share',
            dedupeKey: `statement:${t!.id}`,
            recipientMasked: input.channel === 'email' ? recipient!.replace(/^(.{2}).*@/, '$1***@') : maskPhone(recipient!),
            // The link is a credential; never keep it in the log.
            body: body.replace(url, '[statement link]'),
            provider: this.messaging.name,
          })
          .returning({ id: notificationLogs.id });
        logId = log!.id;
      }
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'statement.shared',
        entityType: 'customer_statement',
        entityId: s.id,
        summary: `Shared statement ${s.statementNumber} (${input.channel}, valid ${input.expiresInDays} days)`,
        ipHash: ctx.ipHash,
      });
      return { url, expiresAt, logId, recipient, body, tokenId: t!.id };
    });

    let sent: StatementShareResponse['sent'] = null;
    if (prepared.logId && input.channel !== 'link') {
      // Sent after commit; the log records the real outcome.
      const r = await this.messaging.send({
        channel: input.channel,
        to: prepared.recipient!,
        body: prepared.body,
        templateKey: 'statement.share',
        idempotencyKey: `statement:${prepared.tokenId}`,
      });
      await this.db.tx(ctx, (tx) =>
        tx
          .update(notificationLogs)
          .set(r.ok ? { status: 'sent', sentAt: new Date(), providerMessageId: r.providerMessageId, attempts: 1 } : { status: 'failed', error: r.error, attempts: 1 })
          .where(eq(notificationLogs.id, prepared.logId!)),
      );
      sent = { channel: input.channel, status: r.ok ? 'sent' : 'failed', error: r.ok ? null : r.error };
    }
    return { url: prepared.url, expiresAt: prepared.expiresAt.toISOString(), sent };
  }

  revokeLinks(ctx: OrgContext, id: string): Promise<{ revoked: number }> {
    return this.db.tx(ctx, async (tx) => {
      const s = await this.load(tx, ctx.orgId, id);
      const rows = await tx
        .update(statementAccessTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(statementAccessTokens.statementId, s.id), isNull(statementAccessTokens.revokedAt), gt(statementAccessTokens.expiresAt, new Date())))
        .returning({ id: statementAccessTokens.id });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'statement.links_revoked',
        entityType: 'customer_statement',
        entityId: s.id,
        summary: `Revoked ${rows.length} link(s) to statement ${s.statementNumber}`,
        ipHash: ctx.ipHash,
      });
      return { revoked: rows.length };
    });
  }

  // ------------------------------------------------------------------ Customer (public) side

  /** A token opens exactly one statement. Unknown, revoked and expired tokens are indistinguishable from outside. */
  private async resolve(token: string): Promise<{ orgId: string; tokenId: string }> {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw notFound('Statement');
    const res = await this.db.db.execute<{ org_id: string; token_id: string }>(sql`select org_id, token_id from statement_token_lookup(${sha256(token)})`);
    const row = res.rows[0];
    if (!row) throw notFound('Statement');
    return { orgId: row.org_id, tokenId: row.token_id };
  }

  private async openToken(tx: TenantTx, tokenId: string, countView: boolean) {
    const [t] = await tx.select().from(statementAccessTokens).where(eq(statementAccessTokens.id, tokenId)).for('update');
    if (!t) throw notFound('Statement');
    if (t.revokedAt) throw new AppError('LINK_EXPIRED', 410, 'This link has been withdrawn by the shop');
    if (t.expiresAt < new Date()) throw new AppError('LINK_EXPIRED', 410, 'This link has expired. Ask the shop for a new one.');
    if (countView) {
      await tx.update(statementAccessTokens).set({ viewCount: t.viewCount + 1, lastViewedAt: new Date() }).where(eq(statementAccessTokens.id, t.id));
    }
    const [s] = await tx.select().from(customerStatements).where(eq(customerStatements.id, t.statementId));
    if (!s) throw notFound('Statement');
    return { token: t, statement: s };
  }

  async publicView(token: string): Promise<PublicStatementView> {
    const { orgId, tokenId } = await this.resolve(token);
    return this.db.orgTx(orgId, async (tx) => {
      const { token: t, statement: s } = await this.openToken(tx, tokenId, true);
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
      const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, s.customerId));
      const open = await tx
        .select({ entryId: customerDisputes.creditTransactionId, statementId: customerDisputes.statementId })
        .from(customerDisputes)
        .where(and(eq(customerDisputes.customerId, s.customerId), inArray(customerDisputes.status, ['open', 'under_review'])));
      const entryIds = new Set((s.rows as StatementRowSnapshot[]).map((r) => r.id));
      return {
        openQueryEntryIds: open.map((d) => d.entryId).filter((id): id is string => Boolean(id && entryIds.has(id))),
        generalQueryOpen: open.some((d) => d.statementId === s.id && !d.entryId),
        shopName: org?.name ?? '',
        shopPhone: org?.phone ?? null,
        shopAddress: org?.address ?? null,
        customerName: c?.name ?? '',
        statementNumber: s.statementNumber,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        generatedAt: s.createdAt.toISOString(),
        openingPaise: s.openingPaise,
        udhaarPaise: s.udhaarPaise,
        paymentsPaise: s.paymentsPaise,
        adjustmentsPaise: s.adjustmentsPaise,
        closingPaise: s.closingPaise,
        rows: s.rows as StatementRowSnapshot[],
        expiresAt: t.expiresAt.toISOString(),
      };
    });
  }

  async publicPdf(token: string): Promise<{ filename: string; data: Buffer }> {
    const { orgId, tokenId } = await this.resolve(token);
    const dto = await this.db.orgTx(orgId, async (tx) => this.toDto(tx, (await this.openToken(tx, tokenId, false)).statement));
    return { filename: `${dto.statementNumber}.pdf`, data: await renderStatementPdf(dto) };
  }

  /** The customer disputes an entry on the statement, or asks about the statement as a whole. */
  async publicQuery(token: string, input: z.output<typeof publicStatementQuerySchema>, ipHash: string | null): Promise<{ message: string }> {
    const { orgId, tokenId } = await this.resolve(token);
    return this.db.orgTx(orgId, async (tx) => {
      const { statement: s } = await this.openToken(tx, tokenId, false);
      let creditTransactionId: string | null = null;
      if (input.kind === 'dispute') {
        const rows = s.rows as StatementRowSnapshot[];
        const row = rows.find((r) => r.id === input.creditTransactionId);
        if (!row || (row.kind !== 'udhaar' && row.kind !== 'opening_balance')) {
          throw new AppError('VALIDATION_FAILED', 400, 'Choose an udhaar entry from this statement');
        }
        const [entry] = await tx.select().from(creditTransactions).where(eq(creditTransactions.id, row.id)).for('update');
        if (!entry || entry.status !== 'posted') throw invalidState('This entry has already been corrected by the shop');
        const open = await tx
          .select({ id: customerDisputes.id })
          .from(customerDisputes)
          .where(and(eq(customerDisputes.creditTransactionId, entry.id), inArray(customerDisputes.status, ['open', 'under_review'])));
        if (open.length) throw new AppError('CONFLICT', 409, 'A query about this entry is already open with the shop');
        creditTransactionId = entry.id;
        await tx.update(creditTransactions).set({ ackStatus: 'disputed' }).where(eq(creditTransactions.id, entry.id));
      }
      const [d] = await tx
        .insert(customerDisputes)
        .values({
          orgId,
          customerId: s.customerId,
          creditTransactionId,
          statementId: s.id,
          reason: input.kind === 'dispute' ? input.reason : 'clarification_requested',
          raisedBy: 'customer',
        })
        .returning({ id: customerDisputes.id });
      await tx.insert(disputeMessages).values({ orgId, disputeId: d!.id, authorType: 'customer', message: input.message });
      await this.audit.record(tx, {
        orgId,
        actorType: 'customer',
        action: input.kind === 'dispute' ? 'statement.entry_disputed' : 'statement.clarification_requested',
        entityType: 'customer_statement',
        entityId: s.id,
        summary: input.kind === 'dispute' ? `Customer disputed an entry on statement ${s.statementNumber}` : `Customer asked about statement ${s.statementNumber}`,
        metadata: { disputeId: d!.id, creditTransactionId },
        ipHash,
      });
      await this.audit.event(tx, orgId, input.kind === 'dispute' ? 'dispute.raised' : 'clarification.requested', 'dispute', d!.id, { statementId: s.id });
      return { message: 'Your message has been sent to the shop.' };
    });
  }
}
