import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  listRemindersQuery,
  messagingWebhookSchema,
  type NotificationLogDto,
  type Paginated,
  type UpcomingReminderDto,
} from '@flowledger/contracts';
import { customers, notificationLogs, organizations, reminderContext } from '@flowledger/database';
import { addDays, localDateInZone, projectUpcomingReminders } from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { hmacHex, safeEqualHex } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import { toNotificationDto } from '../../common/notifications';
import type { OrgContext } from '../../common/request-context';

const IS_REMINDER = sql`${notificationLogs.dedupeKey} like 'reminder:%'`;
const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

@Injectable()
export class RemindersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  list(ctx: OrgContext, q: z.output<typeof listRemindersQuery>): Promise<Paginated<NotificationLogDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(
        eq(notificationLogs.orgId, ctx.orgId),
        IS_REMINDER,
        q.status ? eq(notificationLogs.status, q.status) : undefined,
        q.customerId ? eq(notificationLogs.customerId, q.customerId) : undefined,
      );
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(notificationLogs).where(where);
      const rows = await tx
        .select({ n: notificationLogs, name: customers.name })
        .from(notificationLogs)
        .leftJoin(customers, eq(customers.id, notificationLogs.customerId))
        .where(where)
        .orderBy(desc(notificationLogs.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      return { items: rows.map((r) => toNotificationDto(r.n, r.name)), page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  /**
   * Reminders that would go out in the next `days` days if nothing is paid, using exactly the rules
   * the worker applies. A projection only: the worker re-checks the live balance before sending.
   */
  upcoming(ctx: OrgContext, days: number): Promise<{ remindersEnabled: boolean; items: UpcomingReminderDto[] }> {
    return this.db.tx(ctx, async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      if (!org) throw notFound('Business');
      if (!org.remindersEnabled) return { remindersEnabled: false, items: [] };
      const today = localDateInZone(new Date(), org.timezone);
      const end = addDays(today, days - 1);
      const list = await tx
        .select()
        .from(customers)
        .where(
          and(
            eq(customers.orgId, ctx.orgId),
            isNull(customers.archivedAt),
            isNull(customers.remindersOptedOutAt),
            eq(customers.remindersEnabled, true),
            eq(customers.contactConsent, true),
          ),
        );
      const todays = await tx
        .select({ customerId: notificationLogs.customerId })
        .from(notificationLogs)
        .where(and(eq(notificationLogs.orgId, ctx.orgId), sql`${notificationLogs.dedupeKey} like ${`reminder:%:${today}`}`));
      const handledToday = new Set(todays.map((t) => t.customerId));
      const items: UpcomingReminderDto[] = [];
      for (const c of list) {
        const { ctx: rctx, settings } = await reminderContext(tx, org, c, today);
        if (!settings.recipient || rctx.balance <= 0) continue;
        const from = handledToday.has(c.id) ? addDays(today, 1) : today;
        for (const u of projectUpcomingReminders({ ...rctx, lastReminderDate: rctx.lastReminderDate ?? null }, settings.rules, from, end)) {
          items.push({ customerId: c.id, customerName: c.name, date: u.date, ruleKey: u.ruleKey, channel: settings.channel, dueAmountPaise: u.dueAmount });
        }
      }
      items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.customerName.localeCompare(b.customerName)));
      return { remindersEnabled: true, items };
    });
  }

  private async lockLog(ctx: OrgContext, tx: Parameters<Parameters<DbService['tx']>[1]>[0], id: string) {
    const [log] = await tx
      .select()
      .from(notificationLogs)
      .where(and(eq(notificationLogs.orgId, ctx.orgId), eq(notificationLogs.id, id), IS_REMINDER))
      .for('update');
    if (!log) throw notFound('Reminder');
    return log;
  }

  cancel(ctx: OrgContext, id: string): Promise<NotificationLogDto> {
    return this.db.tx(ctx, async (tx) => {
      const log = await this.lockLog(ctx, tx, id);
      if (!['queued', 'failed'].includes(log.status)) throw invalidState(`A ${log.status} reminder cannot be cancelled`);
      const [row] = await tx
        .update(notificationLogs)
        .set({ status: 'cancelled', error: 'Cancelled by staff' })
        .where(eq(notificationLogs.id, id))
        .returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'reminder.cancelled',
        entityType: 'notification',
        entityId: id,
        summary: 'Cancelled a reminder before it was sent',
        ipHash: ctx.ipHash,
      });
      return toNotificationDto(row!, null);
    });
  }

  /** Put a failed reminder back in the queue; the worker re-validates everything before sending. */
  retry(ctx: OrgContext, id: string): Promise<NotificationLogDto> {
    return this.db.tx(ctx, async (tx) => {
      const log = await this.lockLog(ctx, tx, id);
      if (log.status !== 'failed') throw invalidState('Only failed reminders can be retried');
      if (log.attempts >= 5) throw invalidState('This reminder has already been tried 5 times');
      const [row] = await tx.update(notificationLogs).set({ status: 'queued', error: null }).where(eq(notificationLogs.id, id)).returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'reminder.retry_requested',
        entityType: 'notification',
        entityId: id,
        summary: 'Asked to retry a failed reminder',
        ipHash: ctx.ipHash,
      });
      return toNotificationDto(row!, null);
    });
  }

  /** Pause or resume all reminders for the business. Pausing cancels anything not yet sent. */
  setPaused(ctx: OrgContext, paused: boolean): Promise<{ remindersEnabled: boolean; cancelled: number }> {
    return this.db.tx(ctx, async (tx) => {
      await tx.update(organizations).set({ remindersEnabled: !paused, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
      let cancelled = 0;
      if (paused) {
        const rows = await tx
          .update(notificationLogs)
          .set({ status: 'cancelled', error: 'Reminders paused by the business' })
          .where(and(eq(notificationLogs.orgId, ctx.orgId), IS_REMINDER, inArray(notificationLogs.status, ['queued', 'failed'])))
          .returning({ id: notificationLogs.id });
        cancelled = rows.length;
      }
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: paused ? 'reminders.paused' : 'reminders.resumed',
        entityType: 'organization',
        entityId: ctx.orgId,
        summary: paused ? `Paused all reminders (${cancelled} pending cancelled)` : 'Resumed reminders',
        ipHash: ctx.ipHash,
      });
      return { remindersEnabled: !paused, cancelled };
    });
  }

  /**
   * Delivery status webhook. Authenticated by HMAC-SHA256 over "<timestamp>.<raw body>" with a shared
   * secret, rejected outside a 5-minute window (replay protection). Status only moves forward.
   * Real providers sign differently; each gets a small adapter that verifies its own scheme and
   * then calls this with the normalised payload.
   */
  async webhook(provider: string, headers: { timestamp?: string; signature?: string }, rawBody: Buffer | undefined, body: unknown): Promise<{ ok: true; updated: boolean }> {
    const secret = this.config.MESSAGING_WEBHOOK_SECRET;
    if (!secret) throw new AppError('INTERNAL', 503, 'Delivery webhooks are not configured');
    const ts = Number(headers.timestamp);
    if (!rawBody || !headers.signature || !Number.isFinite(ts) || Math.abs(Date.now() - ts * 1000) > WEBHOOK_TOLERANCE_MS) {
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid webhook signature');
    }
    const expected = hmacHex(`${headers.timestamp}.${rawBody.toString('utf8')}`, secret);
    if (!/^[0-9a-f]{64}$/.test(headers.signature) || !safeEqualHex(expected, headers.signature)) {
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid webhook signature');
    }
    const input = messagingWebhookSchema.parse(body);
    const res = await this.db.db.execute<{ org_id: string; log_id: string }>(
      sql`select org_id, log_id from notification_lookup_by_provider_message(${provider}, ${input.providerMessageId})`,
    );
    const found = res.rows[0];
    if (!found) return { ok: true, updated: false }; // unknown id: acknowledge so the provider stops retrying
    const updated = await this.db.orgTx(found.org_id, async (tx) => {
      const [log] = await tx.select().from(notificationLogs).where(eq(notificationLogs.id, found.log_id)).for('update');
      if (!log) return false;
      const allowed = input.status === 'delivered' ? ['sent', 'failed'] : ['sent', 'queued'];
      if (!allowed.includes(log.status)) return false;
      await tx
        .update(notificationLogs)
        .set(input.status === 'delivered' ? { status: 'delivered', deliveredAt: new Date(), error: null } : { status: 'failed', error: input.error ?? 'Delivery failed (provider report)' })
        .where(eq(notificationLogs.id, log.id));
      return true;
    });
    return { ok: true, updated };
  }
}
