import { describe, expect, it } from 'vitest';
import { collectPaise, detectHorizonDays, detectIntent, detectPastPeriod, extractRupeeAmounts, unverifiedAmounts } from './assistant';

describe('assistant intents (the master prompt questions)', () => {
  it.each([
    ['How much money do customers owe me?', 'receivables'],
    ['Which customers have overdue balances?', 'overdue'],
    ['Which payment commitments are due today?', 'promises_today'],
    ['How much cash may I receive next week?', 'expected_collections'],
    ['Which customers have the highest outstanding balances?', 'top_outstanding'],
    ['How much money did I collect this month?', 'collected'],
    ['Which supplier payments are approaching?', 'supplier_dues'],
    ['Why is my cash balance decreasing?', 'cash_trend'],
    ['What were my sales last month?', 'sales'],
    ['मेरा कुल उधार कितना है?', 'receivables'],
    ['ਅੱਜ ਕਿਹੜੇ ਵਾਅਦੇ ਹਨ?', 'promises_today'],
    ['sabse zyada baaki kiska hai', 'top_outstanding'],
    ['What is the weather?', 'unknown'],
  ])('%s → %s', (q, intent) => {
    expect(detectIntent(q)).toBe(intent);
  });
  it('reads periods and horizons', () => {
    expect(detectPastPeriod('collected this month', '2026-11-27')).toEqual({ from: '2026-11-01', to: '2026-11-27', label: 'this month' });
    expect(detectPastPeriod('sales last month', '2026-11-27')).toEqual({ from: '2026-10-01', to: '2026-10-31', label: 'last month' });
    expect(detectPastPeriod('collected today', '2026-11-27').from).toBe('2026-11-27');
    expect(detectHorizonDays('next week')).toBe(7);
    expect(detectHorizonDays('next 30 days')).toBe(30);
    expect(detectHorizonDays('next month')).toBe(30);
  });
});

describe('amount guard', () => {
  const facts = collectPaise({ totalPaise: 125050, rows: [{ balancePaise: 85000 }, { balancePaise: -2000 }], count: 3 });
  it('collects paise from tool results', () => {
    expect([...facts].sort((a, b) => a - b)).toEqual([2000, 85000, 125050]);
  });
  it('extracts ₹/Rs/INR amounts with Indian grouping', () => {
    expect(extractRupeeAmounts('You are owed ₹1,250.50 and Rs. 850; INR 3,00,000 total')).toEqual([125050, 85000, 30000000]);
  });
  it('accepts exact and rupee-rounded figures, rejects invented ones', () => {
    expect(unverifiedAmounts('Customers owe ₹1,250.50; Rahul owes ₹850.', facts)).toEqual([]);
    expect(unverifiedAmounts('About ₹1,251 in total.', facts)).toEqual([]);
    expect(unverifiedAmounts('About ₹1,250 in total.', facts)).toEqual([]);
    expect(unverifiedAmounts('You will get ₹9,999 next week.', facts)).toEqual([999900]);
  });
});
