import { addDays, diffDays, type LocalDate } from './dates';
import { openAmount, type OpenItem } from './ledger';
import { add, type Paise } from './money';

export interface ReminderRule {
  key: string;
  /** Days relative to due date: -3 = three days before due, 0 = on due date, 7 = seven days overdue. */
  offsetDays: number;
  enabled: boolean;
}

/** Build rules from day offsets relative to the due date, e.g. [-3, 0, 3, 7]. Keys are stable per offset. */
export function rulesFromOffsets(offsets: readonly number[]): ReminderRule[] {
  return [...new Set(offsets)]
    .sort((a, b) => a - b)
    .map((o) => ({ key: o < 0 ? `before_due_${-o}` : o === 0 ? 'on_due' : `overdue_${o}`, offsetDays: o, enabled: true }));
}

export const DEFAULT_REMINDER_OFFSETS = [-3, 0, 3, 7] as const;

export const DEFAULT_REMINDER_RULES: readonly ReminderRule[] = [
  { key: 'before_due_3', offsetDays: -3, enabled: true },
  { key: 'on_due', offsetDays: 0, enabled: true },
  { key: 'overdue_3', offsetDays: 3, enabled: true },
  { key: 'overdue_7', offsetDays: 7, enabled: true },
];

export interface ReminderContext {
  balance: Paise;
  items: readonly OpenItem[];
  today: LocalDate;
  remindersEnabled: boolean;
  /** ISO local date until which reminders are paused, inclusive. */
  pausedUntil: LocalDate | null;
  hasContactConsent: boolean;
  hasPhone: boolean;
  /** Customer asked not to be contacted. */
  optedOut?: boolean;
  /** Business-local date of the last reminder actually sent to this customer. */
  lastReminderDate?: LocalDate | null;
  /** Minimum days between two reminders to the same customer. */
  minGapDays?: number;
}

export type ReminderSkipReason =
  | 'disabled'
  | 'paused'
  | 'no_consent'
  | 'no_contact'
  | 'no_balance'
  | 'opted_out'
  | 'too_soon'
  | 'no_matching_rule';

export type ReminderDecision =
  | { send: true; rule: ReminderRule; dueAmount: Paise }
  | { send: false; reason: ReminderSkipReason };

/**
 * Decide whether a customer should get a reminder today. At most one reminder per
 * customer per day: if several rules match, the most overdue rule wins.
 * Always evaluated against the LIVE balance at send time, so paid customers are skipped.
 */
export function decideReminder(ctx: ReminderContext, rules: readonly ReminderRule[]): ReminderDecision {
  if (ctx.optedOut) return { send: false, reason: 'opted_out' };
  if (!ctx.remindersEnabled) return { send: false, reason: 'disabled' };
  if (ctx.pausedUntil && ctx.today <= ctx.pausedUntil) return { send: false, reason: 'paused' };
  if (!ctx.hasPhone) return { send: false, reason: 'no_contact' };
  if (!ctx.hasContactConsent) return { send: false, reason: 'no_consent' };
  if (ctx.balance <= 0) return { send: false, reason: 'no_balance' };
  if (ctx.lastReminderDate && ctx.minGapDays && diffDays(ctx.lastReminderDate, ctx.today) < ctx.minGapDays) {
    return { send: false, reason: 'too_soon' };
  }

  let best: { rule: ReminderRule; dueAmount: Paise } | null = null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let dueAmount: Paise = 0;
    for (const item of ctx.items) {
      if (!item.dueDate || openAmount(item) <= 0) continue;
      if (diffDays(item.dueDate, ctx.today) === rule.offsetDays) dueAmount = add(dueAmount, openAmount(item));
    }
    if (dueAmount > 0 && (!best || rule.offsetDays > best.rule.offsetDays)) best = { rule, dueAmount };
  }
  if (!best) return { send: false, reason: 'no_matching_rule' };
  // Never ask for more than the customer actually owes now.
  return { send: true, rule: best.rule, dueAmount: Math.min(best.dueAmount, ctx.balance) };
}

/** Quiet hours in minutes from local midnight. Supports windows wrapping midnight (e.g. 21:00–09:00). */
export function isWithinQuietHours(minutesNow: number, quietStart: number, quietEnd: number): boolean {
  if (quietStart === quietEnd) return false;
  return quietStart < quietEnd
    ? minutesNow >= quietStart && minutesNow < quietEnd
    : minutesNow >= quietStart || minutesNow < quietEnd;
}

/** Render a template with {{placeholders}}. Unknown placeholders are left visible so mistakes are caught in preview. */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => vars[key] ?? match);
}

export interface UpcomingReminder {
  date: LocalDate;
  ruleKey: string;
  /** Amount that would be mentioned if nothing is paid before then. */
  dueAmount: Paise;
}

/**
 * Project the reminders a customer would receive in [from, to] if nothing is paid, applying the same
 * one-per-day and minimum-gap rules as the sender. Used for the "upcoming reminders" view only;
 * the actual send always re-checks the live balance.
 */
export function projectUpcomingReminders(
  ctx: Omit<ReminderContext, 'today' | 'lastReminderDate'> & { lastReminderDate: LocalDate | null },
  rules: readonly ReminderRule[],
  from: LocalDate,
  to: LocalDate,
): UpcomingReminder[] {
  const out: UpcomingReminder[] = [];
  let last = ctx.lastReminderDate;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const decision = decideReminder({ ...ctx, today: d, lastReminderDate: last }, rules);
    if (decision.send) {
      out.push({ date: d, ruleKey: decision.rule.key, dueAmount: decision.dueAmount });
      last = d;
    }
  }
  return out;
}
