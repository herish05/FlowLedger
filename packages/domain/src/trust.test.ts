import { describe, expect, it } from 'vitest';
import { addDays } from './dates';
import { assessEntry, computeTrustProfile, explainFactors, TRUST_DISCLAIMER, type TrustEntry } from './trust';

const today = '2026-11-27';
const d = (n: number) => addDays(today, n);
let n = 0;
const entry = (o: Partial<TrustEntry> & { amount?: number }): TrustEntry => ({
  id: `e${++n}`,
  amount: 10_000,
  date: d(-100),
  dueDate: d(-90),
  ackStatus: 'acknowledged',
  status: 'posted',
  dispute: 'none',
  settlements: [],
  ...o,
});
const paidOn = (days: number, amount = 10_000) => [{ date: d(days), amount, kind: 'payment' as const }];

describe('evidence levels and fairness rules', () => {
  it('classifies evidence; unconfirmed, disputed and reversed entries never count', () => {
    expect(assessEntry(entry({ settlements: paidOn(-91) }), today, 3)).toMatchObject({ evidence: 'customer_acknowledged', outcome: 'on_time', counted: true, weight: 1 });
    // Paid by the customer: payment itself is evidence even without acknowledgement.
    expect(assessEntry(entry({ ackStatus: 'pending', settlements: paidOn(-80) }), today, 3)).toMatchObject({ evidence: 'payment_verified', outcome: 'late', delayDays: 10, counted: true });
    // Unconfirmed and unpaid: shown as overdue, never counted.
    expect(assessEntry(entry({ ackStatus: 'pending' }), today, 3)).toMatchObject({ evidence: 'recorded_by_business', outcome: 'open_overdue', counted: false });
    expect(assessEntry(entry({ dispute: 'open' }), today, 3)).toMatchObject({ evidence: 'disputed', counted: false });
    expect(assessEntry(entry({ status: 'reversed' }), today, 3)).toMatchObject({ evidence: 'corrected_or_reversed', counted: false });
  });
  it('late means after the agreed due date plus grace; no due date means not judged', () => {
    expect(assessEntry(entry({ settlements: paidOn(-88) }), today, 3).outcome).toBe('on_time'); // 2 days late, within grace
    expect(assessEntry(entry({ settlements: paidOn(-88) }), today, 0).outcome).toBe('late');
    expect(assessEntry(entry({ dueDate: null, settlements: paidOn(-10) }), today, 3)).toMatchObject({ outcome: 'not_applicable', counted: false });
  });
  it('old delays stop counting; returns are neutral', () => {
    expect(assessEntry(entry({ date: d(-500), dueDate: d(-490), settlements: paidOn(-400) }), today, 3)).toMatchObject({ outcome: 'late', weight: 0, counted: false });
    expect(assessEntry(entry({ date: d(-300), dueDate: d(-290), settlements: paidOn(-250) }), today, 3).weight).toBe(0.5);
    expect(assessEntry(entry({ settlements: [{ date: d(-60), amount: 10_000, kind: 'credit_note' }] }), today, 3)).toMatchObject({ counted: false });
  });
});

describe('TrustScore v1', () => {
  it('needs enough confirmed history before giving a score', () => {
    const p = computeTrustProfile({ entries: [entry({ settlements: paidOn(-91) })], promises: { fulfilled: 0, missed: 0 }, today, graceDays: 3 });
    expect(p.score).toBeNull();
    expect(p.insufficientReason).toMatch(/Not enough confirmed repayment history/);
  });

  it('a punctual payer scores well; an open dispute never lowers the score', () => {
    const entries = [-300, -240, -180, -120, -60].map((s) => entry({ date: d(s), dueDate: d(s + 15), settlements: paidOn(s + 10) }));
    const good = computeTrustProfile({ entries, promises: { fulfilled: 2, missed: 0 }, today, graceDays: 3 });
    expect(good.score).toBeGreaterThanOrEqual(80);
    expect(good.band).toBe('excellent');
    expect(good.metrics).toMatchObject({ onTimePct: 100, overduePaise: 0, completedEntries: 5, acknowledgedEntries: 5 });
    const withDispute = computeTrustProfile({ entries: [...entries, entry({ date: d(-40), dueDate: d(-30), dispute: 'open', amount: 500_000 })], promises: { fulfilled: 2, missed: 0 }, today, graceDays: 3 });
    expect(withDispute.score).toBe(good.score);
    expect(withDispute.metrics.disputedEntries).toBe(1);
    expect(withDispute.metrics.overduePaise).toBe(0);
  });

  it('late payments and confirmed overdue lower the score; unconfirmed overdue is shown separately and not scored', () => {
    const late = [-300, -240, -180, -120, -60].map((s) => entry({ date: d(s), dueDate: d(s + 10), settlements: paidOn(s + 45) }));
    const overdue = entry({ date: d(-40), dueDate: d(-30), amount: 40_000 });
    const p = computeTrustProfile({ entries: [...late, overdue], promises: { fulfilled: 0, missed: 3 }, today, graceDays: 3 });
    expect(p.score).toBeLessThan(50);
    expect(p.band).toBe('needs_attention');
    expect(p.metrics.overduePaise).toBe(40_000);
    expect(p.metrics.averageDelayDays).toBe(35);
    const unconfirmed = computeTrustProfile({ entries: [...late, { ...overdue, ackStatus: 'pending' }], promises: { fulfilled: 0, missed: 3 }, today, graceDays: 3 });
    expect(unconfirmed.metrics).toMatchObject({ overduePaise: 0, unconfirmedOverduePaise: 40_000 });
    expect(unconfirmed.score).toBeGreaterThan(p.score!);
  });

  it('is deterministic and fully explained in three languages', () => {
    const entries = [-200, -150, -100, -50].map((s) => entry({ date: d(s), dueDate: d(s + 10), settlements: paidOn(s + 5) }));
    const a = computeTrustProfile({ entries, promises: { fulfilled: 1, missed: 1 }, today, graceDays: 3 });
    const b = computeTrustProfile({ entries, promises: { fulfilled: 1, missed: 1 }, today, graceDays: 3 });
    expect(a).toEqual(b);
    expect(a.factors.reduce((s, f) => s + f.weightPct, 0)).toBe(100);
    for (const lang of ['en', 'hi', 'pa'] as const) {
      const ex = explainFactors(a.factors, lang);
      expect(ex).toHaveLength(5);
      for (const f of ex) expect(f.explanation.length && f.howToImprove.length).toBeTruthy();
    }
    expect(TRUST_DISCLAIMER).toMatch(/not a CIBIL score/);
  });
});
