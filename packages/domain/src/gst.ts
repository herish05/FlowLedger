/**
 * GST calculation in integer paise. Rates are basis points (1800 = 18%).
 * Each tax component is rounded half-up per line, so CGST and SGST are always equal.
 * Invoice totals can optionally be rounded to the nearest rupee, with the difference
 * shown as an explicit "round off" line (standard Indian invoice practice).
 */
import { add, assertPaise, sub, type Paise } from './money';
import { compareLocalDates, type LocalDate } from './dates';

export const GST_RATES_BP = [0, 25, 300, 500, 1200, 1800, 2800, 4000] as const;
export type GstRateBp = (typeof GST_RATES_BP)[number];

export type SupplyType = 'intra_state' | 'inter_state';

export interface InvoiceLineInput {
  /** Quantity in thousandths (1.5 kg = 1500) to keep everything integer. */
  quantityMilli: number;
  /** Unit price in paise, EXCLUDING tax. */
  unitPricePaise: Paise;
  /** Discount on the line in paise (before tax). */
  discountPaise: Paise;
  gstRateBp: number;
  /**
   * The price already includes GST (MRP-style pricing, common at kirana counters). The line total
   * is then exactly price × qty − discount, and the taxable value is backed out of it.
   */
  taxInclusive?: boolean;
}

export interface InvoiceLineTotals {
  grossPaise: Paise;
  discountPaise: Paise;
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
  totalPaise: Paise;
}

export interface InvoiceTotals {
  lines: InvoiceLineTotals[];
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
  totalTaxPaise: Paise;
  /** Sum of line totals before rounding. */
  subtotalPaise: Paise;
  /** Signed: added to subtotal to reach the grand total (-49..+50 paise when rounding). */
  roundOffPaise: Paise;
  grandTotalPaise: Paise;
}

export class GstError extends Error {}

/** round(numerator / denominator) half-up for non-negative integers, exactly. */
function roundDiv(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || numerator < 0) throw new GstError('Amount out of range');
  const q = Math.floor(numerator / denominator);
  const r = numerator - q * denominator;
  return r * 2 >= denominator ? q + 1 : q;
}

export function isGstRate(bp: number): bp is GstRateBp {
  return (GST_RATES_BP as readonly number[]).includes(bp);
}

export function computeLine(line: InvoiceLineInput, supply: SupplyType): InvoiceLineTotals {
  if (!Number.isSafeInteger(line.quantityMilli) || line.quantityMilli <= 0) throw new GstError('Quantity must be positive');
  assertPaise(line.unitPricePaise);
  assertPaise(line.discountPaise);
  if (line.unitPricePaise < 0 || line.discountPaise < 0) throw new GstError('Price and discount cannot be negative');
  if (!isGstRate(line.gstRateBp)) throw new GstError(`Unsupported GST rate ${line.gstRateBp / 100}%`);
  const gross = roundDiv(line.unitPricePaise * line.quantityMilli, 1000);
  if (line.discountPaise > gross) throw new GstError('Discount is more than the line amount');
  const net = sub(gross, line.discountPaise);
  let taxable = net;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  if (line.taxInclusive) {
    // Back out the tax, then derive taxable as the remainder so the line total is exactly `net`.
    const approxTaxable = roundDiv(net * 10_000, 10_000 + line.gstRateBp);
    if (supply === 'inter_state') {
      igst = roundDiv(approxTaxable * line.gstRateBp, 10_000);
    } else {
      cgst = roundDiv(approxTaxable * line.gstRateBp, 20_000);
      sgst = cgst;
    }
    taxable = net - cgst - sgst - igst;
  } else if (supply === 'inter_state') {
    igst = roundDiv(taxable * line.gstRateBp, 10_000);
  } else {
    // Half rate each, rounded independently, so CGST === SGST always.
    cgst = roundDiv(taxable * line.gstRateBp, 20_000);
    sgst = cgst;
  }
  return {
    grossPaise: gross,
    discountPaise: line.discountPaise,
    taxablePaise: taxable,
    cgstPaise: cgst,
    sgstPaise: sgst,
    igstPaise: igst,
    totalPaise: taxable + cgst + sgst + igst,
  };
}

export function computeInvoice(lines: readonly InvoiceLineInput[], supply: SupplyType, roundToRupee: boolean): InvoiceTotals {
  if (!lines.length) throw new GstError('An invoice needs at least one line');
  const computed = lines.map((l) => computeLine(l, supply));
  const sum = (k: keyof InvoiceLineTotals) => computed.reduce<Paise>((s, l) => add(s, l[k]), 0);
  const subtotal = sum('totalPaise');
  const grand = roundToRupee ? roundDiv(subtotal, 100) * 100 : subtotal;
  const cgst = sum('cgstPaise');
  const sgst = sum('sgstPaise');
  const igst = sum('igstPaise');
  return {
    lines: computed,
    taxablePaise: sum('taxablePaise'),
    cgstPaise: cgst,
    sgstPaise: sgst,
    igstPaise: igst,
    totalTaxPaise: cgst + sgst + igst,
    subtotalPaise: subtotal,
    roundOffPaise: grand - subtotal,
    grandTotalPaise: grand,
  };
}

/** Intra-state when both parties are in the same state, or when the buyer's state is unknown (B2C local sale). */
export function supplyTypeFor(sellerStateCode: string | null, buyerStateCode: string | null): SupplyType {
  if (!sellerStateCode || !buyerStateCode) return 'intra_state';
  return sellerStateCode === buyerStateCode ? 'intra_state' : 'inter_state';
}

/** GSTIN begins with the 2-digit state code. */
export function stateCodeFromGstin(gstin: string | null | undefined): string | null {
  return gstin && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null;
}

/** Indian financial year label for a date: 2026-11-26 → "2026-27"; 2027-03-31 → "2026-27"; 2027-04-01 → "2027-28". */
export function financialYear(date: LocalDate): string {
  const y = Number(date.slice(0, 4));
  const start = compareLocalDates(date, `${y}-04-01`) >= 0 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Gap-free invoice number within a financial year, e.g. INV/26-27/00042 (GST rules: at most 16 characters). */
export function formatInvoiceNumber(prefix: string, fy: string, seq: number): string {
  if (!/^[A-Z0-9]{1,4}$/.test(prefix)) throw new GstError('Invoice prefix must be 1–4 letters or digits');
  const n = `${prefix}/${fy.slice(2)}/${String(seq).padStart(5, '0')}`;
  if (n.length > 16) throw new GstError('Invoice number would exceed 16 characters; use a shorter prefix');
  return n;
}

/** Parse "1.5" → 1500 (thousandths). Up to 3 decimals. */
export function parseQuantityMilli(q: string): number {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(q.trim());
  if (!m) throw new GstError(`Invalid quantity "${q}"`);
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
}

export function formatQuantityMilli(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const frac = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

export interface ReturnableLine {
  quantityMilli: number;
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
}

export interface ReturnLineTotals {
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
  totalPaise: Paise;
}

/**
 * Amounts for returning `returnMilli` of an invoice line when `alreadyReturnedMilli` has been
 * returned before. Computed cumulatively (amount for everything returned so far, minus what earlier
 * credit notes already took), so any sequence of partial returns that adds up to the full quantity
 * credits exactly the original line — never a paisa more or less. CGST stays equal to SGST.
 */
export function returnLine(line: ReturnableLine, alreadyReturnedMilli: number, returnMilli: number): ReturnLineTotals {
  if (!Number.isSafeInteger(returnMilli) || returnMilli <= 0) throw new GstError('Return quantity must be positive');
  if (!Number.isSafeInteger(alreadyReturnedMilli) || alreadyReturnedMilli < 0) throw new GstError('Invalid returned quantity');
  if (alreadyReturnedMilli + returnMilli > line.quantityMilli) throw new GstError('Cannot return more than was sold');
  const upTo = (milli: number, v: Paise) => roundDiv(v * milli, line.quantityMilli);
  const part = (v: Paise) => upTo(alreadyReturnedMilli + returnMilli, v) - upTo(alreadyReturnedMilli, v);
  const taxable = part(line.taxablePaise);
  const cgst = part(line.cgstPaise);
  const igst = part(line.igstPaise);
  return { taxablePaise: taxable, cgstPaise: cgst, sgstPaise: cgst, igstPaise: igst, totalPaise: taxable + 2 * cgst + igst };
}
