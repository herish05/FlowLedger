/** Reminder eligibility shared by the worker (sending) and the API (upcoming view), so both agree. */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { formatINR, formatLocalDate, localDateInZone, renderTemplate, rulesFromOffsets, type LocalDate, type ReminderContext, type ReminderRule } from '@flowledger/domain';
import type { TenantTx } from './client';
import { customerExposure } from './ledger-queries';
import { templateBody } from './reference-data';
import { customers, notificationLogs, organizations } from './schema';

type Org = typeof organizations.$inferSelect;
type Customer = typeof customers.$inferSelect;

export interface EffectiveReminderSettings {
  rules: ReminderRule[];
  channel: 'sms' | 'whatsapp' | 'email';
  /** Phone for SMS/WhatsApp, email for email. Null = cannot be contacted on this channel. */
  recipient: string | null;
}

/** Customer-level settings override the business defaults. */
export function effectiveReminderSettings(org: Org, customer: Customer): EffectiveReminderSettings {
  const channel = customer.reminderChannel ?? org.reminderChannel;
  return {
    rules: rulesFromOffsets(customer.reminderOffsets ?? org.reminderOffsets),
    channel,
    recipient: channel === 'email' ? customer.email : customer.phone,
  };
}

/** Business-local date of the last reminder that actually went out to this customer. */
export async function lastReminderDate(tx: TenantTx, orgId: string, customerId: string, timezone: string): Promise<LocalDate | null> {
  const [row] = await tx
    .select({ at: sql<Date | null>`max(${notificationLogs.sentAt})` })
    .from(notificationLogs)
    .where(
      and(
        eq(notificationLogs.orgId, orgId),
        eq(notificationLogs.customerId, customerId),
        inArray(notificationLogs.status, ['sent', 'delivered']),
        sql`${notificationLogs.dedupeKey} like 'reminder:%'`,
      ),
    );
  return row?.at ? localDateInZone(new Date(row.at), timezone) : null;
}

export async function reminderContext(
  tx: TenantTx,
  org: Org,
  customer: Customer,
  today: LocalDate,
): Promise<{ ctx: ReminderContext; settings: EffectiveReminderSettings; balance: number }> {
  const settings = effectiveReminderSettings(org, customer);
  const exposure = await customerExposure(tx, org.id, customer.id, today);
  return {
    settings,
    balance: exposure.balance,
    ctx: {
      balance: exposure.balance,
      items: exposure.openItems,
      today,
      remindersEnabled: org.remindersEnabled && customer.remindersEnabled,
      pausedUntil: customer.remindersPausedUntil,
      hasContactConsent: customer.contactConsent,
      hasPhone: Boolean(settings.recipient),
      optedOut: customer.remindersOptedOutAt !== null,
      lastReminderDate: await lastReminderDate(tx, org.id, customer.id, org.timezone),
      minGapDays: org.reminderMinGapDays,
    },
  };
}

export type ReminderTemplateKey = 'reminder.before_due' | 'reminder.on_due' | 'reminder.overdue';

export function reminderTemplateKey(rule: ReminderRule): ReminderTemplateKey {
  return rule.offsetDays < 0 ? 'reminder.before_due' : rule.offsetDays === 0 ? 'reminder.on_due' : 'reminder.overdue';
}

/** The words of a reminder: the same whether FlowLedger sends it or the shopkeeper does. */
export function reminderText(templateKey: ReminderTemplateKey, org: Org, customer: Customer, ctx: ReminderContext, dueAmount: number): string {
  const due = ctx.items.filter((i) => i.dueDate).sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1))[0];
  return renderTemplate(templateBody(templateKey, customer.preferredLanguage), {
    customer: customer.name,
    shop: org.name,
    amount: formatINR(dueAmount),
    dueDate: due?.dueDate ? formatLocalDate(due.dueDate) : '',
    balance: formatINR(ctx.balance),
  });
}

/**
 * Cancel reminders that have not gone out yet. Called when a balance is settled, when the customer
 * opts out or reminders are paused, and by staff from the reminders page.
 */
export async function cancelQueuedReminders(tx: TenantTx, orgId: string, customerId: string, reason: string): Promise<number> {
  const rows = await tx
    .update(notificationLogs)
    .set({ status: 'cancelled', error: reason })
    .where(
      and(
        eq(notificationLogs.orgId, orgId),
        eq(notificationLogs.customerId, customerId),
        inArray(notificationLogs.status, ['queued', 'failed']),
        sql`${notificationLogs.dedupeKey} like 'reminder:%'`,
      ),
    )
    .returning({ id: notificationLogs.id });
  return rows.length;
}
