/**
 * Background jobs. Every job is safe to run more than once:
 *  - Promise evaluation is a pure status transition computed from payments.
 *  - Reminder scans claim a unique dedupe key per customer/rule/day before enqueuing.
 *  - Reminder sends lock their log row, skip if already sent, and re-check the LIVE balance.
 */
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  auditLogs,
  customers,
  customersNeedingStatement,
  domainEvents,
  generateStatement,
  notificationLogs,
  organizations,
  paymentPromises,
  reevaluatePromises,
  reminderContext,
  templateBody,
  type DbHandle,
} from '@flowledger/database';
import {
  decideReminder,
  formatINR,
  formatLocalDate,
  isWithinQuietHours,
  localDateInZone,
  localMinutesInZone,
  previousMonth,
  renderTemplate,
  type ReminderRule,
} from '@flowledger/domain';
import type { MessagingProvider } from '@flowledger/messaging';

export interface ActiveOrg {
  orgId: string;
  timezone: string;
}

export async function activeOrgs(db: DbHandle): Promise<ActiveOrg[]> {
  const res = await db.db.execute<{ org_id: string; timezone: string }>(sql`select org_id, timezone from worker_active_orgs()`);
  return res.rows.map((r) => ({ orgId: r.org_id, timezone: r.timezone }));
}

// ------------------------------------------------------------------ Promises

export interface PromiseRunResult {
  orgId: string;
  changed: { id: string; customerId: string; status: string }[];
}

/** Move past-due promises to missed / partially fulfilled and record an alert for the shop. */
export async function evaluatePromises(db: DbHandle, now: Date): Promise<PromiseRunResult[]> {
  const out: PromiseRunResult[] = [];
  for (const org of await activeOrgs(db)) {
    const today = localDateInZone(now, org.timezone);
    const changed = await db.tenant({ orgId: org.orgId }, async (tx) => {
      const changes = await reevaluatePromises(tx, org.orgId, null, today);
      const missed = changes.filter((c) => c.status === 'missed' || c.status === 'partially_fulfilled');
      for (const c of missed) {
        // Only alert once per promise, even if this job runs twice.
        const [claimed] = await tx
          .update(paymentPromises)
          .set({ missedNotifiedAt: now })
          .where(and(eq(paymentPromises.id, c.id), isNull(paymentPromises.missedNotifiedAt)))
          .returning({ id: paymentPromises.id, amount: paymentPromises.promisedAmountPaise, date: paymentPromises.promisedDate });
        if (!claimed) continue;
        await tx.insert(auditLogs).values({
          orgId: org.orgId,
          actorType: 'system',
          action: `promise.${c.status}`,
          entityType: 'payment_promise',
          entityId: c.id,
          // Operational fact only. A missed promise is not evidence of bad intent.
          summary: `Payment promise of ${formatINR(claimed.amount)} due ${formatLocalDate(claimed.date)} was ${c.status === 'missed' ? 'not paid' : 'partly paid'}`,
        });
        await tx.insert(domainEvents).values({
          orgId: org.orgId,
          type: `promise.${c.status}`,
          aggregateType: 'payment_promise',
          aggregateId: c.id,
          payload: { customerId: c.customerId },
        });
      }
      return changes;
    });
    out.push({ orgId: org.orgId, changed });
  }
  return out;
}

// ------------------------------------------------------------------ Reminders

export interface ReminderJobData {
  orgId: string;
  logId: string;
}

export type Enqueue = (job: ReminderJobData, jobId: string) => Promise<void>;

function templateKeyFor(rule: ReminderRule): 'reminder.before_due' | 'reminder.on_due' | 'reminder.overdue' {
  return rule.offsetDays < 0 ? 'reminder.before_due' : rule.offsetDays === 0 ? 'reminder.on_due' : 'reminder.overdue';
}

function maskRecipient(r: string): string {
  if (r.includes('@')) {
    const [user, domain] = r.split('@') as [string, string];
    return `${user.slice(0, 2)}***@${domain}`;
  }
  return `${r.slice(0, 3)}******${r.slice(-4)}`;
}

const SKIP_REASONS: Record<string, string> = {
  disabled: 'Reminders are switched off',
  paused: 'Reminders are paused for this customer',
  no_consent: 'Customer has not agreed to reminders',
  no_contact: 'No contact details for the chosen channel',
  no_balance: 'Balance already settled',
  opted_out: 'Customer opted out of reminders',
  too_soon: 'A reminder was sent recently',
  no_matching_rule: 'Nothing due on a reminder day',
};

/**
 * Find customers who should get a reminder now and enqueue one send per customer per day.
 * Respects business and customer schedules, quiet hours, consent, opt-out, pause, minimum gap
 * and the live balance.
 */
export async function scanReminders(db: DbHandle, now: Date, enqueue: Enqueue): Promise<{ queued: number; skippedQuietHours: number }> {
  let queued = 0;
  let skippedQuietHours = 0;
  for (const active of await activeOrgs(db)) {
    const jobs = await db.tenant({ orgId: active.orgId }, async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, active.orgId));
      if (!org?.remindersEnabled) return [];
      if (isWithinQuietHours(localMinutesInZone(now, org.timezone), org.quietHoursStart, org.quietHoursEnd)) {
        skippedQuietHours += 1;
        return [];
      }
      const today = localDateInZone(now, org.timezone);
      const candidates = await tx
        .select()
        .from(customers)
        .where(
          and(
            eq(customers.orgId, org.id),
            isNull(customers.archivedAt),
            isNull(customers.remindersOptedOutAt),
            eq(customers.remindersEnabled, true),
            eq(customers.contactConsent, true),
          ),
        );
      const created: { job: ReminderJobData; jobId: string }[] = [];
      for (const c of candidates) {
        const { ctx, settings } = await reminderContext(tx, org, c, today);
        const decision = decideReminder(ctx, settings.rules);
        if (!decision.send || !settings.recipient) continue;
        const dedupeKey = `reminder:${c.id}:${today}`;
        // Claim the dedupe key. A second scan on the same day inserts nothing.
        const [log] = await tx
          .insert(notificationLogs)
          .values({
            orgId: org.id,
            customerId: c.id,
            channel: settings.channel,
            templateKey: templateKeyFor(decision.rule),
            ruleKey: decision.rule.key,
            dedupeKey,
            recipientMasked: maskRecipient(settings.recipient),
            body: '(rendered at send time)',
          })
          .onConflictDoNothing()
          .returning({ id: notificationLogs.id });
        if (log) created.push({ job: { orgId: org.id, logId: log.id }, jobId: dedupeKey.replace(/:/g, '_') });
      }
      return created;
    });
    for (const j of jobs) {
      await enqueue(j.job, j.jobId);
      queued += 1;
    }
  }
  return { queued, skippedQuietHours };
}

export class RetryableSendError extends Error {}

export type SendOutcome = 'sent' | 'already_sent' | 'cancelled_paid' | 'cancelled' | 'failed';

/**
 * Send one queued reminder. Re-validates everything at send time, so a customer who paid, opted out
 * or was paused after the scan is never reminded (the log is marked cancelled with the reason).
 * Throws RetryableSendError for transient failures so the queue retries with backoff.
 */
export async function sendReminder(db: DbHandle, provider: MessagingProvider, data: ReminderJobData, now: Date): Promise<SendOutcome> {
  const prepared = await db.tenant({ orgId: data.orgId }, async (tx) => {
    const [log] = await tx
      .select()
      .from(notificationLogs)
      .where(and(eq(notificationLogs.orgId, data.orgId), eq(notificationLogs.id, data.logId)))
      .for('update');
    if (!log) return { outcome: 'cancelled' as const };
    if (log.status === 'sent' || log.status === 'delivered') return { outcome: 'already_sent' as const };
    if (log.status === 'cancelled' || log.status === 'skipped') return { outcome: 'cancelled' as const };

    const [org] = await tx.select().from(organizations).where(eq(organizations.id, data.orgId));
    const [c] = await tx.select().from(customers).where(eq(customers.id, log.customerId!));
    if (!org || !c) return { outcome: 'cancelled' as const };
    if (isWithinQuietHours(localMinutesInZone(now, org.timezone), org.quietHoursStart, org.quietHoursEnd)) {
      throw new RetryableSendError('Quiet hours: will retry later');
    }
    const today = localDateInZone(now, org.timezone);
    const { ctx, settings } = await reminderContext(tx, org, c, today);
    const decision = decideReminder(ctx, settings.rules);
    if (!decision.send || !settings.recipient) {
      const reason = decision.send ? 'no_contact' : decision.reason;
      await tx
        .update(notificationLogs)
        .set({ status: 'cancelled', error: SKIP_REASONS[reason] ?? reason })
        .where(eq(notificationLogs.id, log.id));
      return { outcome: reason === 'no_balance' ? ('cancelled_paid' as const) : ('cancelled' as const) };
    }
    const due = ctx.items.filter((i) => i.dueDate).sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1))[0];
    const body = renderTemplate(templateBody(templateKeyFor(decision.rule), c.preferredLanguage), {
      customer: c.name,
      shop: org.name,
      amount: formatINR(decision.dueAmount),
      dueDate: due?.dueDate ? formatLocalDate(due.dueDate) : '',
      balance: formatINR(ctx.balance),
    });
    await tx
      .update(notificationLogs)
      .set({ body, attempts: log.attempts + 1, provider: provider.name, channel: settings.channel, ruleKey: decision.rule.key })
      .where(eq(notificationLogs.id, log.id));
    return { outcome: 'send' as const, to: settings.recipient, channel: settings.channel, body, dedupeKey: log.dedupeKey, templateKey: log.templateKey };
  });

  if (prepared.outcome !== 'send') return prepared.outcome;

  const result = await provider.send({
    channel: prepared.channel,
    to: prepared.to,
    body: prepared.body,
    templateKey: prepared.templateKey,
    idempotencyKey: prepared.dedupeKey,
  });
  await db.tenant({ orgId: data.orgId }, (tx) =>
    tx
      .update(notificationLogs)
      .set(
        result.ok
          ? { status: 'sent', sentAt: now, providerMessageId: result.providerMessageId, error: null }
          : { status: 'failed', error: result.error },
      )
      .where(eq(notificationLogs.id, data.logId)),
  );
  if (!result.ok) {
    if (result.retryable) throw new RetryableSendError(result.error);
    return 'failed';
  }
  return 'sent';
}

/** Re-enqueue reminders left 'failed' or 'queued' today (after a provider outage, a crash or a staff retry). */
export async function requeueStale(db: DbHandle, now: Date, enqueue: Enqueue): Promise<number> {
  let n = 0;
  for (const org of await activeOrgs(db)) {
    const rows = await db.tenant({ orgId: org.orgId }, (tx) =>
      tx
        .select({ id: notificationLogs.id, dedupeKey: notificationLogs.dedupeKey })
        .from(notificationLogs)
        .where(
          and(
            eq(notificationLogs.orgId, org.orgId),
            inArray(notificationLogs.status, ['queued', 'failed']),
            sql`${notificationLogs.dedupeKey} like 'reminder:%'`,
            gt(notificationLogs.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)),
            sql`${notificationLogs.attempts} < 5`,
          ),
        ),
    );
    for (const r of rows) {
      await enqueue({ orgId: org.orgId, logId: r.id }, `${r.dedupeKey.replace(/:/g, '_')}_retry_${now.getTime()}`);
      n += 1;
    }
  }
  return n;
}

// ------------------------------------------------------------------ Monthly statements

/**
 * In the first days of each month, generate last month's statement for every customer with activity
 * or a balance. Unique per customer per month, so re-running (or a crash mid-way) never duplicates.
 * Statements are only generated, never sent automatically.
 */
export async function generateMonthlyStatements(db: DbHandle, now: Date): Promise<{ orgId: string; created: number }[]> {
  const out: { orgId: string; created: number }[] = [];
  for (const active of await activeOrgs(db)) {
    const today = localDateInZone(now, active.timezone);
    if (Number(today.slice(8, 10)) > 7) continue; // catch-up window: days 1–7
    const { start, end } = previousMonth(today);
    const created = await db.tenant({ orgId: active.orgId }, async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, active.orgId));
      if (!org?.monthlyStatementsEnabled) return 0;
      let n = 0;
      for (const customerId of await customersNeedingStatement(tx, org.id, start, end)) {
        const r = await generateStatement(tx, { orgId: org.id, customerId, periodStart: start, periodEnd: end, type: 'monthly', userId: null, today });
        if (r.created) n += 1;
      }
      return n;
    });
    out.push({ orgId: active.orgId, created });
  }
  return out;
}
