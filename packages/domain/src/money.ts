/**
 * Money is represented as an integer number of paise (1 INR = 100 paise).
 *
 * Why `number` and not `bigint`: JS numbers represent every integer exactly up to
 * Number.MAX_SAFE_INTEGER (≈ 9.007e15 paise ≈ ₹90 trillion). Every operation in
 * this module asserts that inputs and results remain safe integers, so arithmetic
 * is exact. No floating-point division or multiplication by fractions is ever
 * performed on money. See docs/architecture/ARCHITECTURE.md ADR-003.
 */

export type Paise = number;

/** Largest single entry amount accepted: ₹10 crore. */
export const MAX_ENTRY_PAISE: Paise = 10_00_00_000_00;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

export function assertPaise(value: unknown, label = 'amount'): asserts value is Paise {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be a safe integer number of paise (got ${String(value)})`);
  }
}

export function isPositivePaise(value: unknown): value is Paise {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function add(a: Paise, b: Paise): Paise {
  assertPaise(a);
  assertPaise(b);
  const r = a + b;
  assertPaise(r, 'sum');
  return r;
}

export function sub(a: Paise, b: Paise): Paise {
  assertPaise(a);
  assertPaise(b);
  const r = a - b;
  assertPaise(r, 'difference');
  return r;
}

export function sum(values: readonly Paise[]): Paise {
  return values.reduce<Paise>((acc, v) => add(acc, v), 0);
}

export function min(a: Paise, b: Paise): Paise {
  return a < b ? a : b;
}

export function max(a: Paise, b: Paise): Paise {
  return a > b ? a : b;
}

/**
 * Parse a rupee amount string ("850", "850.5", "1,250.75", "₹ 1,00,000") into paise
 * using string arithmetic only. Rejects more than 2 decimal places, negatives,
 * exponents and anything non-numeric.
 */
export function parseRupees(input: string): Paise {
  const cleaned = input.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) throw new MoneyError(`Invalid rupee amount: "${input}"`);
  const rupees = m[1] as string;
  const frac = (m[2] ?? '').padEnd(2, '0');
  const paise = Number(rupees) * 100 + Number(frac);
  assertPaise(paise);
  return paise;
}

/** Convert paise to a plain decimal string ("1250.50"). Lossless. */
export function toRupeeString(paise: Paise): string {
  assertPaise(paise);
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const r = Math.trunc(abs / 100);
  const p = abs % 100;
  return `${neg ? '-' : ''}${r}.${String(p).padStart(2, '0')}`;
}

/** Indian digit grouping: 1234567 -> "12,34,567". */
function groupIndian(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

export interface FormatOptions {
  /** Omit ".00" for whole-rupee amounts. Default true. */
  compactWhole?: boolean;
  /** Include the ₹ symbol. Default true. */
  symbol?: boolean;
}

/** Format paise as INR with Indian grouping, e.g. 12345650 -> "₹1,23,456.50". */
export function formatINR(paise: Paise, opts: FormatOptions = {}): string {
  assertPaise(paise);
  const { compactWhole = true, symbol = true } = opts;
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const r = String(Math.trunc(abs / 100));
  const p = abs % 100;
  const fraction = compactWhole && p === 0 ? '' : `.${String(p).padStart(2, '0')}`;
  return `${neg ? '-' : ''}${symbol ? '₹' : ''}${groupIndian(r)}${fraction}`;
}

/** Parse a database BIGINT/NUMERIC aggregate (often returned as string) into safe paise. */
export function paiseFromDb(value: string | number | bigint | null | undefined): Paise {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (typeof value === 'string' && !/^-?\d+$/.test(value)) {
    throw new MoneyError(`Database money value is not an integer: ${value}`);
  }
  assertPaise(n, 'database amount');
  return n;
}
