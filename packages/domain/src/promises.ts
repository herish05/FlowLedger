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
 */
export function evaluatePromise(promise: PromiseInput, paidTowards: Paise, today: LocalDate): PromiseStatus {
  if (TERMINAL_PROMISE_STATUSES.has(promise.status)) return promise.status;
  if (paidTowards >= promise.promisedAmount) return 'fulfilled';
  const isPast = compareLocalDates(today, promise.promisedDate) > 0;
  if (!isPast) return 'upcoming';
  return paidTowards > 0 ? 'partially_fulfilled' : 'missed';
}
