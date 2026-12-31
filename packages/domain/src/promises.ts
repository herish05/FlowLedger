import { compareLocalDates, type LocalDate } from './dates';
import { type Paise } from './money';

export type PromiseStatus =
  | 'upcoming'
  | 'fulfilled'
  | 'partially_fulfilled'
  | 'missed'
  | 'rescheduled'
  | 'cancelled';

export const TERMINAL_PROMISE_STATUSES: ReadonlySet<PromiseStatus> = new Set([
  'fulfilled',
  'partially_fulfilled',
  'missed',
  'rescheduled',
  'cancelled',
]);

export interface PromiseInput {
  status: PromiseStatus;
  promisedAmount: Paise;
  promisedDate: LocalDate;
}

/**
 * Determine a promise's status from the amount paid by the customer since the
 * promise was made (payments dated from promise creation to the promised date).
 * A missed promise is an operational event only; it says nothing about intent.
 *
 * `nothingDue`: the customer no longer owes anything (paid less because of a discount or a return, or the entry was
 * corrected away). Such a promise can never be "missed": it is kept if they paid towards it, otherwise closed.
 */
export function evaluatePromise(promise: PromiseInput, paidTowards: Paise, today: LocalDate, nothingDue = false): PromiseStatus {
  if (TERMINAL_PROMISE_STATUSES.has(promise.status)) return promise.status;
  if (paidTowards >= promise.promisedAmount) return 'fulfilled';
  if (nothingDue) return paidTowards > 0 ? 'fulfilled' : 'cancelled';
  const isPast = compareLocalDates(today, promise.promisedDate) > 0;
  if (!isPast) return 'upcoming';
  return paidTowards > 0 ? 'partially_fulfilled' : 'missed';
}
