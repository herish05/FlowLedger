import { addDays, compareLocalDates, isLocalDate, type LocalDate } from './dates';

export type Frequency = 'weekly' | 'monthly';

export interface RecurrenceRule {
  frequency: Frequency;
  /** First occurrence (inclusive). For monthly rules its day-of-month (1–28) is kept for every month. */
  startDate: LocalDate;
  endDate: LocalDate | null;
}

function addMonths(d: LocalDate, months: number): LocalDate {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function validateRecurrence(rule: RecurrenceRule): void {
  if (!isLocalDate(rule.startDate)) throw new Error('Invalid start date');
  if (rule.frequency === 'monthly' && Number(rule.startDate.slice(8, 10)) > 28) {
    throw new Error('Monthly schedules must start on day 1–28 so every month has that date');
  }
  if (rule.endDate && compareLocalDates(rule.endDate, rule.startDate) < 0) throw new Error('End date is before start date');
}

/** The n-th occurrence (0-based). */
export function occurrenceAt(rule: RecurrenceRule, n: number): LocalDate {
  return rule.frequency === 'weekly' ? addDays(rule.startDate, 7 * n) : addMonths(rule.startDate, n);
}

/** All occurrences within [from, to] inclusive, respecting the end date. */
export function occurrencesBetween(rule: RecurrenceRule, from: LocalDate, to: LocalDate, limit = 500): LocalDate[] {
  validateRecurrence(rule);
  const out: LocalDate[] = [];
  for (let n = 0; n < 10_000 && out.length < limit; n++) {
    const d = occurrenceAt(rule, n);
    if (compareLocalDates(d, to) > 0) break;
    if (rule.endDate && compareLocalDates(d, rule.endDate) > 0) break;
    if (compareLocalDates(d, from) >= 0) out.push(d);
  }
  return out;
}

/** Period key for an occurrence, used to make "record this occurrence" idempotent. */
export function periodKey(rule: RecurrenceRule, occurrence: LocalDate): string {
  return rule.frequency === 'monthly' ? occurrence.slice(0, 7) : occurrence;
}
