import { describe, expect, it } from 'vitest';
import { occurrencesBetween, periodKey, projectCashFlow, validateRecurrence } from './index';

describe('recurrence', () => {
  it('monthly keeps the day of month across year end', () => {
    const rule = { frequency: 'monthly' as const, startDate: '2026-11-05', endDate: null };
    expect(occurrencesBetween(rule, '2026-11-01', '2027-02-28')).toEqual(['2026-11-05', '2026-12-05', '2027-01-05', '2027-02-05']);
    expect(periodKey(rule, '2027-01-05')).toBe('2027-01');
  });
  it('weekly respects from/to and end date', () => {
    const rule = { frequency: 'weekly' as const, startDate: '2026-11-02', endDate: '2026-11-20' };
    expect(occurrencesBetween(rule, '2026-11-05', '2026-12-31')).toEqual(['2026-11-09', '2026-11-16']);
  });
  it('rejects monthly days that do not exist in every month', () => {
    expect(() => validateRecurrence({ frequency: 'monthly', startDate: '2026-01-31', endDate: null })).toThrow(/1–28/);
  });
});

describe('cash-flow forecast', () => {
  const base = { today: '2026-11-26', horizonDays: 7, startingBalance: 100000, overdueReceivables: 0, overduePayables: 0 };
  it('projects daily balances exactly and finds the low point', () => {
    const f = projectCashFlow({
      ...base,
      inflows: [{ date: '2026-11-28', amount: 50000, source: 'customer_due', label: 'Rahul' }],
      outflows: [
        { date: '2026-11-27', amount: 120000, source: 'supplier_bill', label: 'Bill' },
        { date: '2026-12-01', amount: 15000, source: 'recurring_expense', label: 'Rent' },
      ],
    });
    expect(f.kind).toBe('forecast');
    expect(f.days.map((d) => d.projectedBalance)).toEqual([100000, -20000, 30000, 30000, 30000, 15000, 15000]);
    expect(f.lowestBalance).toEqual({ date: '2026-11-27', balance: -20000 });
    expect(f.totalExpectedIn - f.totalExpectedOut + f.startingBalance).toBe(f.endingBalance);
    expect(f.bySource.supplier_bill).toEqual({ in: 0, out: 120000 });
  });
  it('ignores flows outside the window and explains exclusions', () => {
    const f = projectCashFlow({
      ...base,
      overdueReceivables: 9000,
      inflows: [{ date: '2026-11-20', amount: 1, source: 'x', label: '' }, { date: '2026-12-03', amount: 1, source: 'x', label: '' }],
      outflows: [],
    });
    expect(f.totalExpectedIn).toBe(0);
    expect(f.endDate).toBe('2026-12-02');
    expect(f.assumptions.join(' ')).toMatch(/Overdue customer balances are excluded/);
  });
});
