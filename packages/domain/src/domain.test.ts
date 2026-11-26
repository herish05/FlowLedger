import { describe, expect, it } from 'vitest';
import {
  addDays,
  ageItems,
  allocateFifo,
  AllocationError,
  buildStatement,
  computeBehaviour,
  computeOverdue,
  decideReminder,
  DEFAULT_REMINDER_RULES,
  diffDays,
  evaluateCreditLimit,
  evaluatePromise,
  formatINR,
  formatLocalDate,
  formatReference,
  isLocalDate,
  isWithinQuietHours,
  localDateInZone,
  MoneyError,
  paiseFromDb,
  parseRupees,
  renderTemplate,
  sum,
  toRupeeString,
  validateManualAllocations,
  type LedgerEntry,
  type OpenItem,
} from './index';

describe('money', () => {
  it('parses rupee strings exactly without floating point', () => {
    expect(parseRupees('850')).toBe(85000);
    expect(parseRupees('0.1')).toBe(10);
    expect(parseRupees('0.07')).toBe(7);
    expect(parseRupees('1,250.75')).toBe(125075);
    expect(parseRupees('₹ 1,00,000')).toBe(10000000);
    expect(parseRupees('Rs. 19.99')).toBe(1999);
  });

  it('rejects invalid amounts', () => {
    for (const bad of ['', '-5', '1.234', '1e5', 'abc', '12.', '.5']) {
      expect(() => parseRupees(bad), bad).toThrow(MoneyError);
    }
  });

  it('avoids the classic 0.1 + 0.2 error', () => {
    expect(sum([parseRupees('0.10'), parseRupees('0.20')])).toBe(30);
    expect(toRupeeString(30)).toBe('0.30');
  });

  it('formats INR with Indian digit grouping', () => {
    expect(formatINR(12345650)).toBe('₹1,23,456.50');
    expect(formatINR(85000)).toBe('₹850');
    expect(formatINR(85000, { compactWhole: false })).toBe('₹850.00');
    expect(formatINR(1000000000)).toBe('₹1,00,00,000');
    expect(formatINR(-55000)).toBe('-₹550');
    expect(formatINR(5)).toBe('₹0.05');
  });

  it('rejects unsafe integers and non-integers', () => {
    expect(() => sum([Number.MAX_SAFE_INTEGER, 1])).toThrow(MoneyError);
    expect(() => sum([1.5])).toThrow(MoneyError);
  });

  it('parses DB aggregates strictly', () => {
    expect(paiseFromDb('123400')).toBe(123400);
    expect(paiseFromDb(null)).toBe(0);
    expect(() => paiseFromDb('12.5')).toThrow(MoneyError);
    expect(() => paiseFromDb('99999999999999999999')).toThrow(MoneyError);
  });
});

describe('dates', () => {
  it('computes the business-local date in IST, not server time', () => {
    // 2026-11-25T20:00Z is 26 Nov 01:30 in India.
    expect(localDateInZone(new Date('2026-11-25T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-11-26');
    expect(localDateInZone(new Date('2026-11-25T18:29:00Z'), 'Asia/Kolkata')).toBe('2026-11-25');
  });

  it('does day arithmetic across months and leap years', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(diffDays('2026-11-01', '2026-12-01')).toBe(30);
    expect(isLocalDate('2026-02-30')).toBe(false);
    expect(formatLocalDate('2026-12-07')).toBe('07 Dec 2026');
  });
});

describe('customer statement (PRD example: Rahul Sharma)', () => {
  const e = (id: string, kind: LedgerEntry['kind'], date: string, rupees: string, description: string): LedgerEntry => ({
    id,
    kind,
    date,
    createdAt: `${date}T10:00:00Z`,
    reference: id,
    description,
    amount: parseRupees(rupees),
  });

  it('matches the expected running balances exactly', () => {
    const { rows, totals } = buildStatement([
      e('5', 'payment', '2026-11-15', '700', 'UPI payment'),
      e('1', 'opening_balance', '2026-10-31', '500', 'Opening balance'),
      e('2', 'udhaar', '2026-11-01', '850', 'Grocery purchase'),
      e('3', 'payment', '2026-11-05', '500', 'Cash payment'),
      e('4', 'udhaar', '2026-11-09', '400', 'Grocery purchase'),
    ]);
    expect(rows.map((r) => r.balance)).toEqual([50000, 135000, 85000, 125000, 55000]);
    expect(totals).toMatchObject({
      openingBalance: 50000,
      totalUdhaar: 125000,
      totalPayments: 120000,
      closingBalance: 55000,
    });
    expect(totals.totalDebits - totals.totalCredits).toBe(totals.closingBalance);
  });

  it('treats reversals as credits so a reversed entry nets to zero', () => {
    const { totals } = buildStatement([e('1', 'udhaar', '2026-11-01', '850', 'x'), e('2', 'reversal', '2026-11-02', '850', 'x')]);
    expect(totals.closingBalance).toBe(0);
  });
});

const item = (id: string, amount: number, dueDate: string | null, date = '2026-11-01', allocated = 0): OpenItem => ({
  id,
  amount,
  allocated,
  dueDate,
  date,
  createdAt: `${date}T00:00:00Z`,
});

describe('allocation', () => {
  it('allocates a partial payment FIFO by due date: ₹2,500 owed, ₹1,000 paid leaves ₹1,500', () => {
    const items = [item('b', 150000, '2026-11-20'), item('a', 100000, '2026-11-10')];
    const r = allocateFifo(items, 100000);
    expect(r.allocations).toEqual([{ itemId: 'a', amount: 100000 }]);
    expect(r.unapplied).toBe(0);
    const remaining = items.reduce((s, i) => s + i.amount, 0) - 100000;
    expect(remaining).toBe(150000);
  });

  it('spreads one payment across multiple entries and keeps the excess as an advance', () => {
    const r = allocateFifo([item('a', 30000, '2026-11-10'), item('b', 20000, null), item('c', 10000, '2026-11-12', '2026-11-01', 5000)], 70000);
    expect(r.allocations).toEqual([
      { itemId: 'a', amount: 30000 },
      { itemId: 'c', amount: 5000 },
      { itemId: 'b', amount: 20000 },
    ]);
    expect(r.unapplied).toBe(15000);
  });

  it('validates manual allocations', () => {
    const items = [item('a', 30000, null), item('b', 20000, null, '2026-11-01', 15000)];
    expect(validateManualAllocations(items, 40000, [{ itemId: 'a', amount: 30000 }, { itemId: 'b', amount: 5000 }]).unapplied).toBe(5000);
    expect(() => validateManualAllocations(items, 40000, [{ itemId: 'b', amount: 6000 }])).toThrow(AllocationError);
    expect(() => validateManualAllocations(items, 10000, [{ itemId: 'a', amount: 20000 }])).toThrow(AllocationError);
    expect(() => validateManualAllocations(items, 10000, [{ itemId: 'zzz', amount: 100 }])).toThrow(AllocationError);
    expect(() => validateManualAllocations(items, 10000, [{ itemId: 'a', amount: 100 }, { itemId: 'a', amount: 100 }])).toThrow(AllocationError);
  });

  it('property: allocations never exceed open amounts or the payment (randomized)', () => {
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let t = 0; t < 500; t++) {
      const items = Array.from({ length: 1 + rand(6) }, (_, i) => {
        const amount = 1 + rand(500000);
        return item(`i${i}`, amount, rand(2) ? `2026-11-${String(1 + rand(28)).padStart(2, '0')}` : null, '2026-10-01', rand(amount));
      });
      const pay = rand(2000000);
      const r = allocateFifo(items, pay);
      const allocated = r.allocations.reduce((s, a) => s + a.amount, 0);
      expect(allocated + r.unapplied).toBe(pay);
      for (const a of r.allocations) {
        const it = items.find((i) => i.id === a.itemId)!;
        expect(a.amount).toBeGreaterThan(0);
        expect(a.amount).toBeLessThanOrEqual(it.amount - it.allocated);
      }
      const totalOpen = items.reduce((s, i) => s + i.amount - i.allocated, 0);
      expect(r.unapplied).toBe(Math.max(0, pay - totalOpen));
    }
  });
});

describe('overdue and aging', () => {
  it('counts only open amounts strictly past due', () => {
    const items = [item('a', 10000, '2026-11-20', '2026-11-01', 4000), item('b', 5000, '2026-11-26'), item('c', 7000, null)];
    expect(computeOverdue(items, '2026-11-26')).toEqual({ overdueAmount: 6000, overdueCount: 1, oldestOverdueDays: 6 });
    expect(ageItems([...items, item('d', 100, '2026-08-01')], '2026-11-26')).toEqual({
      current: 12000,
      d1_30: 6000,
      d31_60: 0,
      d61_90: 0,
      d90_plus: 100,
    });
  });
});

describe('credit limit (PRD example: limit ₹5,000, outstanding ₹4,200)', () => {
  const limits = { creditLimit: 500000, maxOverdueDays: null, maxOpenEntries: null };
  const snap = { balance: 420000, oldestOverdueDays: 0, openEntries: 2 };

  it('allows within available credit of ₹800', () => {
    const r = evaluateCreditLimit(limits, snap, 80000, 'warn');
    expect(r.decision).toBe('allow');
    expect(r.availableCredit).toBe(80000);
  });

  it('explains the violation and applies the configured mode', () => {
    const warn = evaluateCreditLimit(limits, snap, 80001, 'warn');
    expect(warn.decision).toBe('warn');
    expect(warn.violations[0]?.message).toContain('₹5,000');
    expect(warn.violations[0]?.message).toContain('₹800');
    expect(evaluateCreditLimit(limits, snap, 100000, 'require_override').decision).toBe('override_required');
    expect(evaluateCreditLimit(limits, snap, 100000, 'block').decision).toBe('block');
  });

  it('checks overdue days and open entry count', () => {
    const r = evaluateCreditLimit(
      { creditLimit: null, maxOverdueDays: 30, maxOpenEntries: 2 },
      { balance: 0, oldestOverdueDays: 31, openEntries: 2 },
      100,
      'warn',
    );
    expect(r.violations.map((v) => v.code)).toEqual(['overdue_days', 'open_entries']);
  });
});

describe('payment promises (PRD: ₹1,000 promised on 25 Nov)', () => {
  const p = { status: 'upcoming' as const, promisedAmount: 100000, promisedDate: '2026-11-25' };
  it('stays upcoming until the date passes', () => expect(evaluatePromise(p, 0, '2026-11-25')).toBe('upcoming'));
  it('is missed when nothing was paid', () => expect(evaluatePromise(p, 0, '2026-11-26')).toBe('missed'));
  it('is partially fulfilled', () => expect(evaluatePromise(p, 40000, '2026-11-26')).toBe('partially_fulfilled'));
  it('is fulfilled early', () => expect(evaluatePromise(p, 100000, '2026-11-20')).toBe('fulfilled'));
  it('does not change terminal states', () =>
    expect(evaluatePromise({ ...p, status: 'cancelled' }, 100000, '2026-11-30')).toBe('cancelled'));
});

describe('reminders', () => {
  const base = {
    balance: 10000,
    items: [item('a', 10000, '2026-11-19')],
    today: '2026-11-26',
    remindersEnabled: true,
    pausedUntil: null,
    hasContactConsent: true,
    hasPhone: true,
  };
  it('sends the 7-day overdue reminder', () => {
    const d = decideReminder(base, DEFAULT_REMINDER_RULES);
    expect(d).toMatchObject({ send: true, rule: { key: 'overdue_7' }, dueAmount: 10000 });
  });
  it('skips customers who have already paid (live balance)', () => {
    expect(decideReminder({ ...base, balance: 0 }, DEFAULT_REMINDER_RULES)).toEqual({ send: false, reason: 'no_balance' });
  });
  it('respects pause, consent and disabled flags', () => {
    expect(decideReminder({ ...base, pausedUntil: '2026-11-30' }, DEFAULT_REMINDER_RULES)).toMatchObject({ reason: 'paused' });
    expect(decideReminder({ ...base, hasContactConsent: false }, DEFAULT_REMINDER_RULES)).toMatchObject({ reason: 'no_consent' });
    expect(decideReminder({ ...base, remindersEnabled: false }, DEFAULT_REMINDER_RULES)).toMatchObject({ reason: 'disabled' });
    expect(decideReminder({ ...base, today: '2026-11-27' }, DEFAULT_REMINDER_RULES)).toMatchObject({ reason: 'no_matching_rule' });
  });
  it('never asks for more than the live balance', () => {
    const d = decideReminder({ ...base, balance: 4000 }, DEFAULT_REMINDER_RULES);
    expect(d).toMatchObject({ send: true, dueAmount: 4000 });
  });
  it('handles quiet hours that wrap midnight', () => {
    expect(isWithinQuietHours(22 * 60, 21 * 60, 9 * 60)).toBe(true);
    expect(isWithinQuietHours(8 * 60, 21 * 60, 9 * 60)).toBe(true);
    expect(isWithinQuietHours(12 * 60, 21 * 60, 9 * 60)).toBe(false);
  });
  it('renders templates and leaves unknown placeholders visible', () => {
    expect(renderTemplate('Namaste {{name}}, {{amount}} {{x}}', { name: 'Rahul', amount: '₹850' })).toBe('Namaste Rahul, ₹850 {{x}}');
  });
});

describe('behaviour indicators', () => {
  it('withholds an average until enough data exists', () => {
    const r = computeBehaviour({
      settled: [{ dueDate: '2026-11-01', settledDate: '2026-11-05' }],
      acknowledgedCount: 1,
      disputedCount: 0,
      promisesFulfilled: 0,
      promisesMissed: 0,
      promisesPartial: 0,
    });
    expect(r.averageDelayDays).toBeNull();
    expect(r.explanations[0]).toContain('Not enough');
  });
  it('computes average delay with early payments counted as zero delay', () => {
    const r = computeBehaviour({
      settled: [
        { dueDate: '2026-11-01', settledDate: '2026-10-30' },
        { dueDate: '2026-11-01', settledDate: '2026-11-04' },
        { dueDate: '2026-11-01', settledDate: '2026-11-11' },
      ],
      acknowledgedCount: 3,
      disputedCount: 1,
      promisesFulfilled: 2,
      promisesMissed: 1,
      promisesPartial: 0,
    });
    expect(r.averageDelayDays).toBe(4.3);
    expect(r.onTimeSettlements).toBe(1);
    expect(r.lateSettlements).toBe(2);
  });
});

describe('references', () => {
  it('formats per-month references', () => expect(formatReference('UDH', '2026-11-26', 42)).toBe('UDH-2611-00042'));
});
