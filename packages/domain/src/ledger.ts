import { add, assertPaise, sub, type Paise } from './money';
import { addDays, compareLocalDates, diffDays, type LocalDate } from './dates';

/**
 * Sign convention (business perspective, see PRD A2):
 *   debit  = customer owes more
 *   credit = customer owes less
 * Positive balance => customer owes the business. Negative => customer advance.
 *
 * Undoing something never edits it: the undo is its own dated line, and it takes back exactly the total the
 * original line added to. That is why an undone payment lowers "payments received" instead of raising "udhaar given".
 */
export type LedgerEntryKind =
  | 'opening_balance'
  | 'udhaar'
  /** A correction of an udhaar entry, or goods returned (credit note). */
  | 'reversal'
  | 'payment'
  /** A payment undone (wrong customer, wrong amount, bounced cheque): the money is owed again. */
  | 'payment_reversal'
  /** Advance money given back to the customer. */
  | 'refund'
  | 'refund_reversal'
  /** Part of the balance given up: settlement discount or bad debt. */
  | 'discount'
  | 'discount_reversal';

interface KindRule {
  side: 'debit' | 'credit';
  /** The statement total this line belongs to, and whether it adds to it or takes back from it. */
  total: 'opening' | 'udhaar' | 'payments' | 'adjustments';
  sign: 1 | -1;
}

const KIND_RULES: Record<LedgerEntryKind, KindRule> = {
  opening_balance: { side: 'debit', total: 'opening', sign: 1 },
  udhaar: { side: 'debit', total: 'udhaar', sign: 1 },
  reversal: { side: 'credit', total: 'adjustments', sign: 1 },
  payment: { side: 'credit', total: 'payments', sign: 1 },
  payment_reversal: { side: 'debit', total: 'payments', sign: -1 },
  refund: { side: 'debit', total: 'payments', sign: -1 },
  refund_reversal: { side: 'credit', total: 'payments', sign: 1 },
  discount: { side: 'credit', total: 'adjustments', sign: 1 },
  discount_reversal: { side: 'debit', total: 'adjustments', sign: -1 },
};

export interface LedgerEntry {
  id: string;
  kind: LedgerEntryKind;
  date: LocalDate;
  /** Tie-breaker for entries on the same date (ISO timestamp). */
  createdAt: string;
  reference: string;
  description: string;
  /** Always positive; direction is given by `kind`. */
  amount: Paise;
  /** True when this debit entry has been reversed (still shown for audit). */
  reversed?: boolean;
}

export interface StatementRow extends LedgerEntry {
  debit: Paise;
  credit: Paise;
  balance: Paise;
}

export interface StatementTotals {
  totalDebits: Paise;
  totalCredits: Paise;
  totalUdhaar: Paise;
  /** Payments received, less payments undone and advances returned. */
  totalPayments: Paise;
  /** Corrections, returns and discounts, less discounts undone. */
  totalReversals: Paise;
  openingBalance: Paise;
  closingBalance: Paise;
}

export function isDebit(kind: LedgerEntryKind): boolean {
  return KIND_RULES[kind].side === 'debit';
}

function compareEntries(a: LedgerEntry, b: LedgerEntry): number {
  return compareLocalDates(a.date, b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/** Build a chronological statement with a running balance. Pure and exact. */
export function buildStatement(entries: readonly LedgerEntry[]): { rows: StatementRow[]; totals: StatementTotals } {
  const sorted = [...entries].sort(compareEntries);
  let balance: Paise = 0;
  const totals: StatementTotals = {
    totalDebits: 0,
    totalCredits: 0,
    totalUdhaar: 0,
    totalPayments: 0,
    totalReversals: 0,
    openingBalance: 0,
    closingBalance: 0,
  };
  const rows = sorted.map((e): StatementRow => {
    assertPaise(e.amount);
    if (e.amount <= 0) throw new Error(`Ledger entry ${e.id} must have a positive amount`);
    const debit = isDebit(e.kind) ? e.amount : 0;
    const credit = isDebit(e.kind) ? 0 : e.amount;
    balance = sub(add(balance, debit), credit);
    totals.totalDebits = add(totals.totalDebits, debit);
    totals.totalCredits = add(totals.totalCredits, credit);
    const { total, sign } = KIND_RULES[e.kind];
    const signed = sign * e.amount;
    if (total === 'opening') totals.openingBalance = add(totals.openingBalance, signed);
    else if (total === 'udhaar') totals.totalUdhaar = add(totals.totalUdhaar, signed);
    else if (total === 'payments') totals.totalPayments = add(totals.totalPayments, signed);
    else totals.totalReversals = add(totals.totalReversals, signed);
    return { ...e, debit, credit, balance };
  });
  totals.closingBalance = balance;
  return { rows, totals };
}

/** An open (not fully settled, not reversed) debit item. */
export interface OpenItem {
  id: string;
  date: LocalDate;
  dueDate: LocalDate | null;
  createdAt: string;
  amount: Paise;
  allocated: Paise;
}

export function openAmount(item: Pick<OpenItem, 'amount' | 'allocated'>): Paise {
  return sub(item.amount, item.allocated);
}

/** FIFO order: earliest due date first (no due date last), then transaction date, then creation. */
export function compareForAllocation(a: OpenItem, b: OpenItem): number {
  if (a.dueDate && b.dueDate) {
    const c = compareLocalDates(a.dueDate, b.dueDate);
    if (c !== 0) return c;
  } else if (a.dueDate && !b.dueDate) {
    return -1;
  } else if (!a.dueDate && b.dueDate) {
    return 1;
  }
  return compareLocalDates(a.date, b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

export interface Overdue {
  overdueAmount: Paise;
  overdueCount: number;
  /** Days past due of the oldest overdue item, 0 if none. */
  oldestOverdueDays: number;
}

/** Overdue = open amount of items whose due date is strictly before `today`. */
export function computeOverdue(items: readonly OpenItem[], today: LocalDate): Overdue {
  let overdueAmount: Paise = 0;
  let overdueCount = 0;
  let oldestOverdueDays = 0;
  for (const item of items) {
    const open = openAmount(item);
    if (open <= 0 || !item.dueDate) continue;
    const days = diffDays(item.dueDate, today);
    if (days > 0) {
      overdueAmount = add(overdueAmount, open);
      overdueCount += 1;
      if (days > oldestOverdueDays) oldestOverdueDays = days;
    }
  }
  return { overdueAmount, overdueCount, oldestOverdueDays };
}

export type AgingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';

/** Receivables aging by days past due. Items without a due date are "current". */
export function ageItems(items: readonly OpenItem[], today: LocalDate): Record<AgingBucket, Paise> {
  const buckets: Record<AgingBucket, Paise> = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  for (const item of items) {
    const open = openAmount(item);
    if (open <= 0) continue;
    const days = item.dueDate ? diffDays(item.dueDate, today) : 0;
    const bucket: AgingBucket =
      days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90_plus';
    buckets[bucket] = add(buckets[bucket], open);
  }
  return buckets;
}

export interface PeriodStatement {
  periodStart: LocalDate;
  periodEnd: LocalDate;
  /** Balance carried in from everything dated before periodStart. */
  openingBalance: Paise;
  /** Debits in the period: udhaar given (and any opening balance recorded in the period). */
  totalDebits: Paise;
  /** Payments received in the period, less payments undone and advances returned in it (so it can be negative). */
  totalPayments: Paise;
  /** Corrections, returns and discounts in the period, less discounts undone. */
  totalAdjustments: Paise;
  closingBalance: Paise;
  /** Entries dated within the period, with running balances starting from the opening balance. */
  rows: StatementRow[];
}

/**
 * Statement for a date range, from the same ledger entries as the full account statement.
 * Entries are placed by their business date (not when they were typed in), so a statement for a
 * closed period is reproducible unless something is later back-dated into it.
 */
export function buildPeriodStatement(entries: readonly LedgerEntry[], periodStart: LocalDate, periodEnd: LocalDate): PeriodStatement {
  if (compareLocalDates(periodStart, periodEnd) > 0) throw new Error('Statement period start is after its end');
  const { rows } = buildStatement(entries.filter((e) => compareLocalDates(e.date, periodEnd) <= 0));
  const before = rows.filter((r) => compareLocalDates(r.date, periodStart) < 0);
  const within = rows.filter((r) => compareLocalDates(r.date, periodStart) >= 0);
  const openingBalance = before.length ? before[before.length - 1]!.balance : 0;
  let totalDebits: Paise = 0;
  let totalPayments: Paise = 0;
  let totalAdjustments: Paise = 0;
  for (const r of within) {
    const { total, sign } = KIND_RULES[r.kind];
    const signed = sign * r.amount;
    if (total === 'payments') totalPayments = add(totalPayments, signed);
    else if (total === 'adjustments') totalAdjustments = add(totalAdjustments, signed);
    else totalDebits = add(totalDebits, signed);
  }
  const closingBalance = sub(sub(add(openingBalance, totalDebits), totalPayments), totalAdjustments);
  const last = within[within.length - 1];
  if (last && last.balance !== closingBalance) throw new Error('Statement does not reconcile');
  return { periodStart, periodEnd, openingBalance, totalDebits, totalPayments, totalAdjustments, closingBalance, rows: within };
}

/** First and last day of the calendar month before the one containing `date`. */
export function previousMonth(date: LocalDate): { start: LocalDate; end: LocalDate } {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const start = `${py}-${String(pm).padStart(2, '0')}-01`;
  const end = addDays(`${y}-${String(m).padStart(2, '0')}-01`, -1);
  return { start, end };
}
