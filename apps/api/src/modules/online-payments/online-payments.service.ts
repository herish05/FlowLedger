import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { PERMISSIONS, type Permission } from '@flowledger/contracts';
import { customerBalance, organizations, paymentIntents, SYSTEM_USER_ID } from '@flowledger/database';
import { formatINR } from '@flowledger/domain';
import { AuditService } from '../../common/audit';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { DbService } from '../../common/db';
import { AppError, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { PaymentsService } from '../payments/payments.service';
import type { PortalUser } from '../portal/portal.service';
import { PAYMENT_GATEWAY, type GatewayEvent, type PaymentGateway } from './gateway';

const INTENT_TTL_MS = 30 * 60 * 1000;

@Injectable()
export class OnlinePaymentsService {
  private readonly log = new Logger(OnlinePaymentsService.name);

  constructor(
    private readonly db: DbService,
    private readonly payments: PaymentsService,
    private readonly audit: AuditService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway | null,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private async account(user: PortalUser, customerId: string) {
    const r = await this.db.db.execute<{ org_id: string; customer_id: string }>(sql`select * from portal_accounts(${user.phone})`);
    const a = r.rows.find((x) => x.customer_id === customerId);
    if (!a) throw notFound('Account');
    return a.org_id;
  }

  /** Start an online payment. Nothing is recorded as paid here — only the provider's signed confirmation does that. */
  async createIntent(user: PortalUser, customerId: string, amountPaise: number) {
    if (!this.gateway) throw new AppError('NOT_CONFIGURED', 501, 'Online payment is not available yet. Please pay the shop directly.');
    const orgId = await this.account(user, customerId);
    return this.db.orgTx(orgId, async (tx) => {
      const balance = await customerBalance(tx, orgId, customerId);
      if (balance <= 0) throw new AppError('INVALID_STATE', 409, 'Nothing is due on this account');
      if (amountPaise > balance) throw new AppError('VALIDATION_FAILED', 422, `You can pay at most ${formatINR(balance)}, the amount due`);
      const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
      const intentId = crypto.randomUUID();
      const order = await this.gateway!.createOrder({ intentId, amountPaise, description: `Payment to ${org?.name ?? 'shop'}` });
      await tx.insert(paymentIntents).values({
        id: intentId,
        orgId,
        customerId,
        amountPaise,
        provider: this.gateway!.name,
        providerOrderId: order.orderId,
        portalUserId: user.id,
        expiresAt: new Date(Date.now() + INTENT_TTL_MS),
      });
      await this.audit.record(tx, {
        orgId,
        actorType: 'customer',
        action: 'online_payment.started',
        entityType: 'customer',
        entityId: customerId,
        summary: `Customer started an online payment of ${formatINR(amountPaise)} (not paid until confirmed)`,
        metadata: { intentId, provider: this.gateway!.name },
      });
      return {
        intentId,
        amountPaise,
        checkoutUrl: order.checkoutUrl,
        note: 'Your balance goes down only after the payment provider confirms the payment. Never share your UPI PIN with anyone.',
      };
    });
  }

  async history(user: PortalUser, customerId: string) {
    const orgId = await this.account(user, customerId);
    return this.db.orgTx(orgId, (tx) =>
      tx
        .select({ id: paymentIntents.id, amountPaise: paymentIntents.amountPaise, status: paymentIntents.status, createdAt: paymentIntents.createdAt, paidAt: paymentIntents.paidAt, failureReason: paymentIntents.failureReason, paymentId: paymentIntents.paymentId })
        .from(paymentIntents)
        .where(and(eq(paymentIntents.orgId, orgId), eq(paymentIntents.customerId, customerId)))
        .orderBy(desc(paymentIntents.createdAt))
        .limit(50),
    );
  }

  /** Provider order id for the customer's own intent (used by the development mock checkout only). */
  async orderIdFor(user: PortalUser, intentId: string): Promise<string> {
    const r = await this.db.db.execute<{ org_id: string; customer_id: string }>(sql`select * from portal_accounts(${user.phone})`);
    for (const a of r.rows) {
      const [i] = await this.db.orgTx(a.org_id, (tx) => tx.select({ o: paymentIntents.providerOrderId }).from(paymentIntents).where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.customerId, a.customer_id))));
      if (i) return i.o;
    }
    throw notFound('Payment');
  }

  async intentStatus(user: PortalUser, intentId: string) {
    const r = await this.db.db.execute<{ org_id: string; customer_id: string }>(sql`select * from portal_accounts(${user.phone})`);
    for (const a of r.rows) {
      const found = await this.db.orgTx(a.org_id, (tx) =>
        tx.select().from(paymentIntents).where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.customerId, a.customer_id))),
      );
      if (found[0]) return { intentId, status: found[0].status, amountPaise: found[0].amountPaise, failureReason: found[0].failureReason };
    }
    throw notFound('Payment');
  }

  /**
   * Provider webhook. Authentic + fresh only. Idempotent: a settled intent is never changed again. The
   * amount must match exactly; anything else is refused and audited, never "partially trusted".
   */
  async handleWebhook(provider: string, rawBody: Buffer | undefined, headers: { signature?: string; timestamp?: string }) {
    if (!this.gateway || provider !== this.gateway.name || !rawBody) throw new AppError('NOT_FOUND', 404, 'Not found');
    let event: GatewayEvent;
    try {
      event = this.gateway.verifyWebhook(rawBody, headers);
    } catch (e) {
      this.log.warn(`Rejected ${provider} webhook: ${(e as Error).message}`);
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid webhook');
    }
    const r = await this.db.db.execute<{ org_id: string; intent_id: string }>(sql`select * from payment_intent_lookup(${provider}, ${event.orderId})`);
    const ref = r.rows[0];
    if (!ref) throw new AppError('NOT_FOUND', 404, 'Unknown order');
    return this.db.orgTx(ref.org_id, async (tx) => {
      const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, ref.intent_id)).for('update');
      if (!intent) throw new AppError('NOT_FOUND', 404, 'Unknown order');
      // A customer may fail once and succeed on a retry of the same order, so 'failed' can still become 'paid'.
      if (intent.status === 'paid' || intent.status === 'expired' || (intent.status === 'failed' && event.status === 'failed')) {
        return { ok: true, status: intent.status, duplicate: true };
      }
      const audit = (action: string, summary: string, metadata?: Record<string, unknown>) =>
        this.audit.record(tx, { orgId: intent.orgId, actorType: 'system', action, entityType: 'customer', entityId: intent.customerId, summary, metadata: { intentId: intent.id, ...metadata } });

      if (event.status === 'failed') {
        await tx.update(paymentIntents).set({ status: 'failed', failureReason: event.failureReason ?? 'Payment failed' }).where(eq(paymentIntents.id, intent.id));
        await audit('online_payment.failed', `Online payment of ${formatINR(intent.amountPaise)} failed`);
        return { ok: true, status: 'failed' };
      }
      if (event.amountPaise !== intent.amountPaise) {
        if (intent.status === 'created') {
          await tx.update(paymentIntents).set({ status: 'failed', failureReason: 'Amount mismatch reported by provider' }).where(eq(paymentIntents.id, intent.id));
        }
        await audit('online_payment.amount_mismatch', 'Provider reported a different amount; payment NOT recorded. Check with the provider.', { expected: intent.amountPaise, reported: event.amountPaise });
        return { ok: true, status: 'failed' };
      }
      const ctx: OrgContext = {
        orgId: intent.orgId,
        userId: SYSTEM_USER_ID,
        role: 'owner',
        permissions: new Set<Permission>(PERMISSIONS),
        timezone: 'Asia/Kolkata',
        ipHash: null,
        userAgent: null,
      };
      const res = await this.payments.recordVerifiedInTx(tx, ctx, {
        customerId: intent.customerId,
        amountPaise: intent.amountPaise,
        method: 'upi',
        externalReference: event.providerPaymentId ?? event.orderId,
        notes: `Paid online via ${provider} (confirmed by the provider)`,
      } as never);
      await tx
        .update(paymentIntents)
        .set({ status: 'paid', failureReason: null, paymentId: res.payment.id, providerPaymentId: event.providerPaymentId, paidAt: new Date() })
        .where(eq(paymentIntents.id, intent.id));
      await audit('online_payment.confirmed', `Online payment of ${formatINR(intent.amountPaise)} confirmed by ${provider} and recorded as ${res.payment.reference}`, { paymentId: res.payment.id });
      return { ok: true, status: 'paid', paymentReference: res.payment.reference };
    });
  }
}
