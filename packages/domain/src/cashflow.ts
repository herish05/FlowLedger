import { addDays, compareLocalDates, diffDays, type LocalDate } from './dates';
import { add, sub, type Paise } from './money';

export interface ExpectedFlow {
  date: LocalDate;
  amount: Paise;
  /** Grouping for the breakdown, e.g. "customer_due", "supplier_bill", "recurring_expense". */
  source: string;
  label: string;
}

export interface ForecastDay {
  date: LocalDate;
  expectedIn: Paise;
  expectedOut: Paise;
  projectedBalance: Paise;
}

export interface CashForecast {
  kind: 'forecast';
  startDate: LocalDate;
  endDate: LocalDate;
  startingBalance: Paise;
  days: ForecastDay[];
  totalExpectedIn: Paise;
  totalExpectedOut: Paise;
  endingBalance: Paise;
  lowestBalance: { date: LocalDate; balance: Paise };
  bySource: Record<string, { in: Paise; out: Paise }>;
  /** Amounts that are already past due: real obligations/receivables with unknown timing, NOT in the daily projection. */
  excluded: { overdueReceivables: Paise; overduePayables: Paise };
  assumptions: string[];
}

export interface ForecastInput {
  today: LocalDate;
  horizonDays: number;
  startingBalance: Paise;
  inflows: ExpectedFlow[];
  outflows: ExpectedFlow[];
  overdueReceivables: Paise;
  overduePayables: Paise;
}

/**
 * Deterministic, explainable cash projection. Never mixes with actuals: the result is tagged
 * `kind: 'forecast'` and lists every assumption it made.
 */
export function projectCashFlow(input: ForecastInput): CashForecast {
  if (!Number.isInteger(input.horizonDays) || input.horizonDays < 1 || input.horizonDays > 366) {
    throw new Error('Horizon must be 1–366 days');
  }
  const endDate = addDays(input.today, input.horizonDays - 1);
  const inWindow = (f: ExpectedFlow) => compareLocalDates(f.date, input.today) >= 0 && compareLocalDates(f.date, endDate) <= 0;
  const bySource: Record<string, { in: Paise; out: Paise }> = {};
  const dayIn = new Map<LocalDate, Paise>();
  const dayOut = new Map<LocalDate, Paise>();
  for (const f of input.inflows.filter(inWindow)) {
    dayIn.set(f.date, add(dayIn.get(f.date) ?? 0, f.amount));
    bySource[f.source] = { in: add(bySource[f.source]?.in ?? 0, f.amount), out: bySource[f.source]?.out ?? 0 };
  }
  for (const f of input.outflows.filter(inWindow)) {
    dayOut.set(f.date, add(dayOut.get(f.date) ?? 0, f.amount));
    bySource[f.source] = { in: bySource[f.source]?.in ?? 0, out: add(bySource[f.source]?.out ?? 0, f.amount) };
  }

  const days: ForecastDay[] = [];
  let balance = input.startingBalance;
  let lowest = { date: input.today, balance: input.startingBalance };
  let totalIn: Paise = 0;
  let totalOut: Paise = 0;
  for (let i = 0; i < input.horizonDays; i++) {
    const date = addDays(input.today, i);
    const expectedIn = dayIn.get(date) ?? 0;
    const expectedOut = dayOut.get(date) ?? 0;
    balance = sub(add(balance, expectedIn), expectedOut);
    totalIn = add(totalIn, expectedIn);
    totalOut = add(totalOut, expectedOut);
    days.push({ date, expectedIn, expectedOut, projectedBalance: balance });
    if (balance < lowest.balance) lowest = { date, balance };
  }

  const assumptions = [
    'Starts from the actual cash and bank balance recorded in FlowLedger today.',
    'Assumes customers pay open udhaar on its expected payment date. Entries without a date are not included.',
    'Assumes supplier bills are paid on their due dates and recurring expenses on their scheduled dates.',
  ];
  if (input.overdueReceivables > 0) assumptions.push('Overdue customer balances are excluded because their timing is unknown.');
  if (input.overduePayables > 0) assumptions.push('Overdue supplier bills are excluded from the timeline; they are still owed.');

  return {
    kind: 'forecast',
    startDate: input.today,
    endDate,
    startingBalance: input.startingBalance,
    days,
    totalExpectedIn: totalIn,
    totalExpectedOut: totalOut,
    endingBalance: balance,
    lowestBalance: lowest,
    bySource,
    excluded: { overdueReceivables: input.overdueReceivables, overduePayables: input.overduePayables },
    assumptions,
  };
}

export function daysBetweenInclusive(from: LocalDate, to: LocalDate): number {
  return diffDays(from, to) + 1;
}
