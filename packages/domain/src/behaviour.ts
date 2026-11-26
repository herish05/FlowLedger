import { diffDays, type LocalDate } from './dates';

/** Minimum number of settled entries with due dates before an average delay is shown. */
export const MIN_SAMPLES_FOR_AVERAGE = 3;

export interface SettledItem {
  dueDate: LocalDate | null;
  /** Date on which the entry became fully paid. */
  settledDate: LocalDate;
}

export interface BehaviourInput {
  settled: readonly SettledItem[];
  acknowledgedCount: number;
  disputedCount: number;
  promisesFulfilled: number;
  promisesMissed: number;
  promisesPartial: number;
}

export interface BehaviourIndicators {
  averageDelayDays: number | null;
  onTimeSettlements: number;
  lateSettlements: number;
  sampleSize: number;
  acknowledgedCount: number;
  disputedCount: number;
  promisesFulfilled: number;
  promisesMissed: number;
  promisesPartial: number;
  /** Plain-language facts. These are descriptive indicators, never a credit score. */
  explanations: string[];
}

/** Transparent, explainable payment-behaviour indicators, private to one business. */
export function computeBehaviour(input: BehaviourInput): BehaviourIndicators {
  const withDue = input.settled.filter((s): s is SettledItem & { dueDate: LocalDate } => s.dueDate !== null);
  const delays = withDue.map((s) => Math.max(0, diffDays(s.dueDate, s.settledDate)));
  const late = delays.filter((d) => d > 0).length;
  const onTime = delays.length - late;
  const averageDelayDays =
    delays.length >= MIN_SAMPLES_FOR_AVERAGE
      ? Math.round((delays.reduce((a, b) => a + b, 0) / delays.length) * 10) / 10
      : null;

  const explanations: string[] = [];
  if (averageDelayDays === null) {
    explanations.push(
      `Not enough settled entries with due dates yet (${delays.length} of ${MIN_SAMPLES_FOR_AVERAGE} needed) to show an average delay.`,
    );
  } else {
    explanations.push(
      `Settled ${delays.length} entries with due dates: ${onTime} on time, ${late} late; average delay ${averageDelayDays} days.`,
    );
  }
  const promiseTotal = input.promisesFulfilled + input.promisesMissed + input.promisesPartial;
  if (promiseTotal > 0) {
    explanations.push(
      `Payment promises: ${input.promisesFulfilled} kept, ${input.promisesPartial} partly kept, ${input.promisesMissed} missed.`,
    );
  }
  if (input.disputedCount > 0) {
    explanations.push(`${input.disputedCount} entries were disputed by the customer.`);
  }

  return {
    averageDelayDays,
    onTimeSettlements: onTime,
    lateSettlements: late,
    sampleSize: delays.length,
    acknowledgedCount: input.acknowledgedCount,
    disputedCount: input.disputedCount,
    promisesFulfilled: input.promisesFulfilled,
    promisesMissed: input.promisesMissed,
    promisesPartial: input.promisesPartial,
    explanations,
  };
}
