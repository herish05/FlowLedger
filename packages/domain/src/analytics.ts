import type { Paise } from './money';

/** Percentage with one decimal place, or null when the denominator is zero. */
export function pct(part: number, whole: number): number | null {
  if (!whole) return null;
  return Math.round((part * 1000) / whole) / 10;
}

/**
 * Collection rate for a period: money collected ÷ money that was collectible
 * (receivables at the start of the period + credit given during it). Null when nothing was due.
 */
export function collectionRatePct(collected: Paise, openingReceivable: Paise, creditGiven: Paise): number | null {
  const due = Math.max(0, openingReceivable) + Math.max(0, creditGiven);
  if (due === 0) return null;
  return Math.min(100, pct(collected, due)!);
}

/** Days sales outstanding: closing receivables ÷ credit sales in the period × days in the period. */
export function dsoDays(closingReceivable: Paise, creditSales: Paise, periodDays: number): number | null {
  if (creditSales <= 0 || periodDays <= 0) return null;
  return Math.round((Math.max(0, closingReceivable) / creditSales) * periodDays);
}

export interface PriorityInput {
  overduePaise: Paise;
  oldestOverdueDays: number;
  missedPromises: number;
  openDisputes: number;
  /** Null when the customer has never paid. */
  daysSinceLastPayment: number | null;
  balancePaise: Paise;
}

/**
 * Explainable collection priority (0–100). Every point comes with a reason a shopkeeper can read.
 * An open dispute lowers priority: it should be resolved before asking for money.
 */
export function collectionPriority(i: PriorityInput): { score: number; reasons: string[] } {
  if (i.balancePaise <= 0) return { score: 0, reasons: [] };
  let score = 0;
  const reasons: string[] = [];
  if (i.oldestOverdueDays > 60) {
    score += 40;
    reasons.push(`Overdue for ${i.oldestOverdueDays} days`);
  } else if (i.oldestOverdueDays > 30) {
    score += 25;
    reasons.push(`Overdue for ${i.oldestOverdueDays} days`);
  } else if (i.oldestOverdueDays > 0) {
    score += 10;
    reasons.push(`Overdue for ${i.oldestOverdueDays} day${i.oldestOverdueDays === 1 ? '' : 's'}`);
  }
  if (i.overduePaise >= 1_000_000) {
    score += 20;
    reasons.push('Overdue amount is ₹10,000 or more');
  } else if (i.overduePaise >= 200_000) {
    score += 10;
    reasons.push('Overdue amount is ₹2,000 or more');
  }
  if (i.missedPromises > 0) {
    score += 15;
    reasons.push(`${i.missedPromises} missed payment promise${i.missedPromises === 1 ? '' : 's'}`);
  }
  if (i.daysSinceLastPayment === null) {
    score += 10;
    reasons.push('No payment received yet');
  } else if (i.daysSinceLastPayment > 30) {
    score += 10;
    reasons.push(`No payment in ${i.daysSinceLastPayment} days`);
  }
  if (i.openDisputes > 0) {
    score -= 20;
    reasons.push('Has an open dispute: resolve it before asking for payment');
  }
  return { score: Math.max(0, Math.min(100, score)), reasons };
}
