import { describe, expect, it } from 'vitest';
import { collectionPriority, collectionRatePct, dsoDays, pct } from './analytics';

describe('analytics formulas', () => {
  it('percentages and collection rate', () => {
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(5, 0)).toBeNull();
    // ₹10,000 owed at the start + ₹5,000 given; ₹6,000 collected → 40%.
    expect(collectionRatePct(600_000, 1_000_000, 500_000)).toBe(40);
    expect(collectionRatePct(0, 0, 0)).toBeNull();
    expect(collectionRatePct(2_000_000, 1_000_000, 0)).toBe(100); // advances never push it above 100%
  });
  it('DSO only with credit sales', () => {
    expect(dsoDays(300_000, 900_000, 30)).toBe(10);
    expect(dsoDays(300_000, 0, 30)).toBeNull();
  });
  it('collection priority is explainable and disputes lower it', () => {
    const p = collectionPriority({ overduePaise: 1_200_000, oldestOverdueDays: 75, missedPromises: 1, openDisputes: 0, daysSinceLastPayment: 45, balancePaise: 1_500_000 });
    expect(p.score).toBe(85);
    expect(p.reasons).toEqual(['Overdue for 75 days', 'Overdue amount is ₹10,000 or more', '1 missed payment promise', 'No payment in 45 days']);
    const d = collectionPriority({ overduePaise: 50_000, oldestOverdueDays: 5, missedPromises: 0, openDisputes: 1, daysSinceLastPayment: 3, balancePaise: 50_000 });
    expect(d.score).toBe(0);
    expect(d.reasons.at(-1)).toMatch(/dispute/);
    expect(collectionPriority({ overduePaise: 0, oldestOverdueDays: 0, missedPromises: 3, openDisputes: 0, daysSinceLastPayment: null, balancePaise: -100 })).toEqual({ score: 0, reasons: [] });
  });
});
