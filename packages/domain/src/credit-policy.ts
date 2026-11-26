import { add, formatINR, sub, type Paise } from './money';

export type CreditPolicyMode = 'warn' | 'require_override' | 'block';

export interface CustomerCreditLimits {
  creditLimit: Paise | null;
  maxOverdueDays: number | null;
  maxOpenEntries: number | null;
  /** False = the business has switched credit off for this customer (cash only). Default true. */
  creditEnabled?: boolean;
  /** False = no one may override this customer's limits. Default true. */
  allowOverride?: boolean;
}

export interface ExposureSnapshot {
  balance: Paise;
  oldestOverdueDays: number;
  openEntries: number;
}

export type CreditViolationCode = 'credit_disabled' | 'credit_limit' | 'overdue_days' | 'open_entries';

export interface CreditViolation {
  code: CreditViolationCode;
  message: string;
}

export interface CreditEvaluation {
  /** allow: no violation. warn: proceed with visible warning. override_required: needs authorized override. block: refused. */
  decision: 'allow' | 'warn' | 'override_required' | 'block';
  violations: CreditViolation[];
  availableCredit: Paise | null;
  projectedBalance: Paise;
}

/**
 * Evaluate a new udhaar entry against the customer's configured limits.
 * Never blocks unless the business has explicitly set mode = 'block'.
 */
export function evaluateCreditLimit(
  limits: CustomerCreditLimits,
  snapshot: ExposureSnapshot,
  newAmount: Paise,
  mode: CreditPolicyMode,
): CreditEvaluation {
  const projectedBalance = add(snapshot.balance, newAmount);
  const violations: CreditViolation[] = [];
  const availableCredit = limits.creditLimit === null ? null : sub(limits.creditLimit, snapshot.balance);

  if (limits.creditEnabled === false) {
    violations.push({ code: 'credit_disabled', message: 'Credit is switched off for this customer (cash sales only).' });
  }

  if (limits.creditLimit !== null && projectedBalance > limits.creditLimit) {
    violations.push({
      code: 'credit_limit',
      message:
        `This entry takes the balance to ${formatINR(projectedBalance)}, above the credit limit of ` +
        `${formatINR(limits.creditLimit)} (available credit: ${formatINR(Math.max(0, availableCredit ?? 0))}).`,
    });
  }
  if (limits.maxOverdueDays !== null && snapshot.oldestOverdueDays > limits.maxOverdueDays) {
    violations.push({
      code: 'overdue_days',
      message: `The oldest unpaid entry is ${snapshot.oldestOverdueDays} days overdue (allowed: ${limits.maxOverdueDays} days).`,
    });
  }
  if (limits.maxOpenEntries !== null && snapshot.openEntries + 1 > limits.maxOpenEntries) {
    violations.push({
      code: 'open_entries',
      message: `This would be open entry #${snapshot.openEntries + 1} (allowed: ${limits.maxOpenEntries}).`,
    });
  }

  if (violations.length === 0) return { decision: 'allow', violations, availableCredit, projectedBalance };
  let decision: CreditEvaluation['decision'] = mode === 'block' ? 'block' : mode === 'require_override' ? 'override_required' : 'warn';
  // Switching credit off is an explicit business decision: never a mere warning.
  if (limits.creditEnabled === false && decision === 'warn') decision = 'override_required';
  if (decision === 'override_required' && limits.allowOverride === false) decision = 'block';
  return { decision, violations, availableCredit, projectedBalance };
}

export type UtilizationLevel = 'no_limit' | 'normal' | 'approaching' | 'near' | 'reached';

export interface CreditUtilization {
  level: UtilizationLevel;
  /** Whole percent of the limit in use (floored). Null when no limit is set. */
  percent: number | null;
  availableCredit: Paise | null;
  label: string;
}

/**
 * Utilisation against the credit limit with configurable thresholds (defaults 70% and 90%).
 * Integer arithmetic only. Advances (negative balance) count as 0% used.
 */
export function creditUtilization(
  creditLimit: Paise | null,
  balance: Paise,
  thresholds: { warnPct: number; nearPct: number } = { warnPct: 70, nearPct: 90 },
): CreditUtilization {
  if (creditLimit === null) return { level: 'no_limit', percent: null, availableCredit: null, label: 'No credit limit set' };
  const used = Math.max(0, balance);
  const available = sub(creditLimit, balance);
  const percent = creditLimit === 0 ? (used > 0 ? 100 : 0) : Math.floor((used * 100) / creditLimit);
  const reached = creditLimit === 0 ? used > 0 : used >= creditLimit;
  if (reached) return { level: 'reached', percent, availableCredit: available, label: used > creditLimit ? 'Limit exceeded' : 'Limit reached' };
  if (percent >= thresholds.nearPct) return { level: 'near', percent, availableCredit: available, label: 'Near limit' };
  if (percent >= thresholds.warnPct) return { level: 'approaching', percent, availableCredit: available, label: 'Approaching limit' };
  return { level: 'normal', percent, availableCredit: available, label: 'Normal' };
}
