import { describe, expect, it } from 'vitest';
import {
  computeInvoice,
  returnLine,
  amountInWords,
  numberInWords,
  computeLine,
  financialYear,
  formatInvoiceNumber,
  formatQuantityMilli,
  GstError,
  parseQuantityMilli,
  stateCodeFromGstin,
  supplyTypeFor,
} from './index';

describe('GST lines', () => {
  it('splits intra-state tax into equal CGST and SGST', () => {
    // 2 × ₹499.00 at 18% → taxable ₹998, CGST = SGST = ₹89.82
    const l = computeLine({ quantityMilli: 2000, unitPricePaise: 49900, discountPaise: 0, gstRateBp: 1800 }, 'intra_state');
    expect(l).toEqual({ grossPaise: 99800, discountPaise: 0, taxablePaise: 99800, cgstPaise: 8982, sgstPaise: 8982, igstPaise: 0, totalPaise: 117764 });
  });
  it('uses IGST for inter-state supply', () => {
    const l = computeLine({ quantityMilli: 1000, unitPricePaise: 100000, discountPaise: 10000, gstRateBp: 1200 }, 'inter_state');
    expect(l).toMatchObject({ taxablePaise: 90000, igstPaise: 10800, cgstPaise: 0, totalPaise: 100800 });
  });
  it('rounds fractional quantities and odd tax half-up without floats', () => {
    // 1.5 kg × ₹33.33 = ₹49.995 → ₹50.00 ; 5% → 2.5% each of 5000 = 125 paise
    const l = computeLine({ quantityMilli: 1500, unitPricePaise: 3333, discountPaise: 0, gstRateBp: 500 }, 'intra_state');
    expect(l).toMatchObject({ grossPaise: 5000, cgstPaise: 125, sgstPaise: 125, totalPaise: 5250 });
    // 0.25% on ₹1 = 0.125 paise each half → rounds to 0
    const tiny = computeLine({ quantityMilli: 1000, unitPricePaise: 100, discountPaise: 0, gstRateBp: 25 }, 'intra_state');
    expect(tiny.cgstPaise).toBe(0);
  });
  it('rejects invalid rates, discounts and quantities', () => {
    expect(() => computeLine({ quantityMilli: 1000, unitPricePaise: 100, discountPaise: 0, gstRateBp: 1000 }, 'intra_state')).toThrow(GstError);
    expect(() => computeLine({ quantityMilli: 1000, unitPricePaise: 100, discountPaise: 101, gstRateBp: 0 }, 'intra_state')).toThrow(/Discount/);
    expect(() => computeLine({ quantityMilli: 0, unitPricePaise: 100, discountPaise: 0, gstRateBp: 0 }, 'intra_state')).toThrow(/Quantity/);
  });
});

describe('tax-inclusive prices (MRP)', () => {
  it('keeps the line total exactly at price × qty − discount and backs out equal CGST/SGST', () => {
    // ₹118 MRP at 18%: taxable ₹100, CGST ₹9, SGST ₹9.
    expect(computeLine({ quantityMilli: 1000, unitPricePaise: 11800, discountPaise: 0, gstRateBp: 1800, taxInclusive: true }, 'intra_state')).toMatchObject({
      taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11800,
    });
    // Awkward amount: ₹99.99 × 3 at 5%, ₹1 discount → total must be exactly 29897 paise.
    const l = computeLine({ quantityMilli: 3000, unitPricePaise: 9999, discountPaise: 100, gstRateBp: 500, taxInclusive: true }, 'intra_state');
    expect(l.totalPaise).toBe(29897);
    expect(l.cgstPaise).toBe(l.sgstPaise);
    expect(l.taxablePaise + l.cgstPaise + l.sgstPaise).toBe(29897);
    const i = computeLine({ quantityMilli: 1000, unitPricePaise: 11800, discountPaise: 0, gstRateBp: 1800, taxInclusive: true }, 'inter_state');
    expect(i).toMatchObject({ taxablePaise: 10000, igstPaise: 1800, totalPaise: 11800 });
  });
  it('treats 0% items as fully taxable value', () => {
    expect(computeLine({ quantityMilli: 2000, unitPricePaise: 4500, discountPaise: 0, gstRateBp: 0, taxInclusive: true }, 'intra_state')).toMatchObject({ taxablePaise: 9000, cgstPaise: 0, totalPaise: 9000 });
  });
});

describe('credit-note lines', () => {
  const line = { quantityMilli: 3000, taxablePaise: 10001, cgstPaise: 901, sgstPaise: 901, igstPaise: 0 };
  it('partial returns add up exactly to the original line', () => {
    const a = returnLine(line, 0, 1000);
    const b = returnLine(line, 1000, 1000);
    const c = returnLine(line, 2000, 1000);
    expect(a.taxablePaise + b.taxablePaise + c.taxablePaise).toBe(10001);
    expect(a.cgstPaise + b.cgstPaise + c.cgstPaise).toBe(901);
    for (const r of [a, b, c]) expect(r.cgstPaise).toBe(r.sgstPaise);
    expect(returnLine(line, 0, 3000)).toMatchObject({ taxablePaise: 10001, cgstPaise: 901, totalPaise: 11803 });
  });
  it('refuses to return more than was sold', () => {
    expect(() => returnLine(line, 2500, 1000)).toThrow(GstError);
    expect(() => returnLine(line, 0, 0)).toThrow(GstError);
  });
});

describe('invoice totals', () => {
  const lines = [
    { quantityMilli: 2000, unitPricePaise: 49900, discountPaise: 0, gstRateBp: 1800 },
    { quantityMilli: 1000, unitPricePaise: 4500, discountPaise: 0, gstRateBp: 500 },
  ];
  it('sums lines and rounds to the nearest rupee with an explicit round-off', () => {
    const t = computeInvoice(lines, 'intra_state', true);
    // line1 117764 + line2 (4500 + 113 + 113 = 4726) = 122490 → ₹1,225.00, round off +10 paise
    expect(t).toMatchObject({ taxablePaise: 104300, cgstPaise: 9095, sgstPaise: 9095, subtotalPaise: 122490, roundOffPaise: 10, grandTotalPaise: 122500 });
    expect(t.taxablePaise + t.totalTaxPaise + t.roundOffPaise).toBe(t.grandTotalPaise);
  });
  it('can keep paise exactly', () => {
    const t = computeInvoice(lines, 'intra_state', false);
    expect(t.roundOffPaise).toBe(0);
    expect(t.grandTotalPaise).toBe(122490);
  });
  it('rounds down below 50 paise', () => {
    const t = computeInvoice([{ quantityMilli: 1000, unitPricePaise: 10049, discountPaise: 0, gstRateBp: 0 }], 'intra_state', true);
    expect(t).toMatchObject({ roundOffPaise: -49, grandTotalPaise: 10000 });
  });
});

describe('GST helpers', () => {
  it('derives supply type and state codes', () => {
    expect(stateCodeFromGstin('03AABCU9603R1ZX')).toBe('03');
    expect(supplyTypeFor('03', '03')).toBe('intra_state');
    expect(supplyTypeFor('03', '07')).toBe('inter_state');
    expect(supplyTypeFor('03', null)).toBe('intra_state');
  });
  it('computes Indian financial years and invoice numbers', () => {
    expect(financialYear('2026-11-26')).toBe('2026-27');
    expect(financialYear('2027-03-31')).toBe('2026-27');
    expect(financialYear('2027-04-01')).toBe('2027-28');
    expect(financialYear('2099-06-01')).toBe('2099-00');
    expect(formatInvoiceNumber('INV', '2026-27', 42)).toBe('INV/26-27/00042');
    expect(formatInvoiceNumber('GGS1', '2026-27', 99999)).toHaveLength(16);
    expect(() => formatInvoiceNumber('LONGP', '2026-27', 1)).toThrow(/1–4/);
    expect(() => formatInvoiceNumber('GGS1', '2026-27', 100000)).toThrow(/16/);
  });
  it('parses quantities exactly', () => {
    expect(parseQuantityMilli('1.5')).toBe(1500);
    expect(parseQuantityMilli('12')).toBe(12000);
    expect(formatQuantityMilli(1250)).toBe('1.25');
    expect(formatQuantityMilli(3000)).toBe('3');
    expect(() => parseQuantityMilli('1.2345')).toThrow();
  });
});

describe('amount in words (Indian numbering)', () => {
  it('uses lakh and crore', () => {
    expect(numberInWords(0)).toBe('Zero');
    expect(numberInWords(105)).toBe('One Hundred Five');
    expect(numberInWords(12345678)).toBe('One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight');
    expect(numberInWords(1_00_00_00_000)).toBe('One Hundred Crore');
    expect(amountInWords(125050)).toBe('Rupees One Thousand Two Hundred Fifty and Fifty Paise Only');
    expect(amountInWords(85000)).toBe('Rupees Eight Hundred Fifty Only');
  });
});
