import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { addDays, formatINR, formatLocalDate, localDateInZone, MoneyError, parseRupees } from '@flowledger/domain';
import { l, t, tx } from '@/lib/i18n/translate';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export const inr = (paise: number, opts?: { compactWhole?: boolean }) => formatINR(paise, opts);
const MONTHS = [l('Jan'), l('Feb'), l('Mar'), l('Apr'), l('May'), l('Jun'), l('Jul'), l('Aug'), l('Sep'), l('Oct'), l('Nov'), l('Dec')];
const MONTH_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b/;
/** Show the month name in the chosen UI language ("07 Dec 2026" → "07 दिसंबर 2026"). */
const localMonth = (s: string) => s.replace(MONTH_RE, (m) => tx(MONTHS.find((x) => x === m.slice(0, 3))));

export const date = (d: string | null | undefined) => (d ? localMonth(formatLocalDate(d)) : '—');

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso)).replace(MONTH_RE, (m) => tx(MONTHS.find((x) => x === m.slice(0, 3))));
}

export function todayLocal(tz = 'Asia/Kolkata'): string {
  return localDateInZone(new Date(), tz);
}

export { addDays };

/** Parse a rupee string typed by the user into paise; returns null when invalid. No floats. */
export function rupeesToPaise(value: string): number | null {
  try {
    const p = parseRupees(value);
    return p;
  } catch (e) {
    if (e instanceof MoneyError) return null;
    throw e;
  }
}

/** Paise → editable rupee string ("850" or "850.50"). */
export function paiseToInput(paise: number): string {
  const r = Math.trunc(paise / 100);
  const p = paise % 100;
  return p === 0 ? String(r) : `${r}.${String(p).padStart(2, '0')}`;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Opens WhatsApp with the text ready to send. wa.me needs the number with country code and no "+". */
export function whatsAppLink(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

export const METHOD_LABELS: Record<string, string> = {
  cash: l('Cash'),
  upi: l('UPI'),
  bank_transfer: l('Bank transfer'),
  card: l('Card'),
  cheque: l('Cheque'),
  other: l('Other'),
  waiver: l('Discount'),
  credit_note: l('Goods returned'),
};

export const DISPUTE_REASON_LABELS: Record<string, string> = {
  incorrect_amount: l('Incorrect amount'),
  wrong_transaction: l('Not my transaction'),
  duplicate: l('Duplicate entry'),
  goods_returned: l('Goods returned'),
  already_paid: l('Already paid'),
  incorrect_date: l('Incorrect date'),
  clarification_requested: l('Question / clarification'),
  incorrect_overdue: l('Wrongly marked overdue'),
  wrong_customer: l('Not my account'),
  other: l('Other'),
};

export const EXPENSE_CATEGORY_LABELS: Record<string, string> = {
  rent: l('Rent'),
  salaries: l('Salaries & wages'),
  utilities: l('Utilities'),
  transport: l('Transport'),
  supplies: l('Shop supplies'),
  maintenance: l('Maintenance'),
  marketing: l('Marketing'),
  taxes_fees: l('Taxes & fees'),
  bank_charges: l('Bank charges'),
  other: l('Other'),
};

/** Query keys touched by any money-out mutation. */
export const MONEY_OUT_KEYS = [['suppliers'], ['supplier'], ['payables'], ['expenses'], ['cashflow'], ['dashboard']] as const;

/** What a dispute is about: one entry ("UDH-… · ₹850") or a whole statement ("Statement STM-…"). */
export function disputeSubject(d: { creditReference: string | null; amountPaise: number | null; statementNumber: string | null }): string {
  if (d.creditReference) return d.amountPaise !== null ? `${d.creditReference} · ${formatINR(d.amountPaise)}` : d.creditReference;
  if (d.statementNumber) return t('Statement {n}', { n: d.statementNumber });
  return t('General query');
}

export const REMINDER_CHANNEL_LABELS: Record<string, string> = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email' };

/** -3 → "3 days before due", 0 → "On the due date", 7 → "7 days after due". */
export function offsetLabel(n: number): string {
  if (n === 0) return t('On the due date');
  const d = Math.abs(n);
  if (n < 0) return d === 1 ? t('1 day before due') : t('{d} days before due', { d });
  return d === 1 ? t('1 day after due') : t('{d} days after due', { d });
}

/** Parse "-3, 0, 3, 7" into sorted unique integers; null when invalid. */
export function parseOffsets(s: string): number[] | null {
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^[+-]?\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < -30 || n > 90) return null;
    out.push(n);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

export const SALE_MODE_LABELS: Record<string, string> = {
  cash: l('Cash'),
  upi: l('UPI'),
  bank_transfer: l('Bank transfer'),
  card: l('Card'),
  credit: l('On credit (udhaar)'),
};

export const SETTLEMENT_LABELS: Record<string, string> = {
  adjust_balance: l('Reduce customer balance'),
  cash: l('Refund in cash'),
  upi: l('Refund by UPI'),
  bank_transfer: l('Refund by bank transfer'),
  card: l('Refund to card'),
};

/** GST rates in basis points (1800 = 18%). */
export const GST_RATE_OPTIONS = [0, 25, 300, 500, 1200, 1800, 2800, 4000] as const;
export const gstRateLabel = (bp: number) => `${bp / 100}%`;

/** "1.5" → 1500 thousandths; null when invalid (max 3 decimals, positive). */
export function qtyToMilli(value: string): number | null {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!m) return null;
  const milli = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  return milli > 0 ? milli : null;
}

/** 1500 → "1.5" */
export function milliToQty(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const frac = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** First day of the month for a YYYY-MM-DD date. */
export const monthStartOf = (d: string) => `${d.slice(0, 7)}-01`;
