import PDFDocument from 'pdfkit';
import type { CreditNoteDto, SaleDto } from '@flowledger/contracts';
import { amountInWords, formatINR, formatLocalDate, formatQuantityMilli } from '@flowledger/domain';
import { FONTS, fontFor } from '../statements/statement-pdf';

const NAVY = '#0B1B3F';
const MUTED = '#5B6475';
const LINE = '#DCE1EA';

export interface Seller {
  name: string;
  address: string | null;
  phone: string | null;
  gstin: string | null;
  stateCode: string | null;
}

const money = (p: number) => formatINR(p, { compactWhole: false });
const pct = (bp: number) => `${bp / 100}%`;

interface Doc {
  title: string;
  number: string;
  date: string;
  seller: Seller;
  buyer: { name: string | null; gstin: string | null; stateCode: string | null };
  meta: [string, string][];
  rows: { name: string; hsn: string | null; qty: string; rate: string; discount: number; taxable: number; gstRateBp: number; tax: number; total: number }[];
  totals: { discount: number; taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; total: number };
  supplyType: 'intra_state' | 'inter_state';
  footer: string;
}

function render(d: Doc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 44, bottom: 50, left: 44, right: 44 },
      info: { Title: `${d.title} ${d.number}`, Author: d.seller.name, Producer: 'FlowLedger' },
    });
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const t = (s: string, x: number, y: number, o: { w?: number; size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' | 'center' } = {}) =>
      doc
        .font(fontFor(s, o.bold))
        .fontSize(o.size ?? 9)
        .fillColor(o.color ?? '#111827')
        .text(s, x, y, { width: o.w ?? width, align: o.align ?? 'left' });

    // Seller and document title.
    t(d.seller.name, left, 44, { size: 17, bold: true, color: NAVY, w: width * 0.62 });
    const sellerLines = [d.seller.address, d.seller.phone ? `Phone ${d.seller.phone}` : null, d.seller.gstin ? `GSTIN ${d.seller.gstin}` : null]
      .filter(Boolean)
      .join('\n');
    if (sellerLines) t(sellerLines, left, doc.y + 2, { size: 8.5, color: MUTED, w: width * 0.62 });
    t(d.title.toUpperCase(), left, 44, { size: 13, bold: true, align: 'right' });
    let ry = 62;
    for (const [k, v] of [['No.', d.number], ['Date', formatLocalDate(d.date)], ...d.meta] as [string, string][]) {
      t(`${k}  ${v}`, left, ry, { size: 8.5, align: 'right', color: MUTED });
      ry += 12;
    }
    let y = Math.max(doc.y, ry) + 14;

    // Buyer.
    doc.moveTo(left, y).lineTo(left + width, y).strokeColor(LINE).lineWidth(0.7).stroke();
    y += 8;
    t('Bill to', left, y, { size: 8, color: MUTED });
    t(d.buyer.name ?? 'Walk-in customer', left, y + 11, { size: 10.5, bold: true });
    const buyerMeta = [d.buyer.gstin ? `GSTIN ${d.buyer.gstin}` : null, d.buyer.stateCode ? `Place of supply: state ${d.buyer.stateCode}` : null]
      .filter(Boolean)
      .join('  ·  ');
    if (buyerMeta) t(buyerMeta, left, y + 26, { size: 8.5, color: MUTED });
    y += buyerMeta ? 44 : 32;

    // Lines.
    const inter = d.supplyType === 'inter_state';
    const cols = [
      { k: 'n', label: '#', w: 20, a: 'left' as const },
      { k: 'name', label: 'Item', w: width - 20 - 52 - 52 - 62 - 66 - 40 - 58 - 70, a: 'left' as const },
      { k: 'hsn', label: 'HSN', w: 52, a: 'left' as const },
      { k: 'qty', label: 'Qty', w: 52, a: 'right' as const },
      { k: 'rate', label: 'Rate', w: 62, a: 'right' as const },
      { k: 'taxable', label: 'Taxable', w: 66, a: 'right' as const },
      { k: 'gst', label: 'GST', w: 40, a: 'right' as const },
      { k: 'tax', label: inter ? 'IGST' : 'CGST+SGST', w: 58, a: 'right' as const },
      { k: 'total', label: 'Amount', w: 70, a: 'right' as const },
    ];
    const header = () => {
      doc.rect(left, y - 4, width, 18).fill('#F3F5F9');
      let x = left;
      for (const c of cols) {
        t(c.label, x + 3, y, { size: 8, bold: true, color: MUTED, w: c.w - 6, align: c.a });
        x += c.w;
      }
      y += 20;
    };
    header();
    d.rows.forEach((r, i) => {
      const cells: Record<string, string> = {
        n: String(i + 1),
        name: r.name,
        hsn: r.hsn ?? '',
        qty: r.qty,
        rate: r.rate,
        taxable: money(r.taxable),
        gst: pct(r.gstRateBp),
        tax: money(r.tax),
        total: money(r.total),
      };
      doc.font(fontFor(r.name)).fontSize(9);
      const nameHeight = doc.heightOfString(r.name, { width: cols[1]!.w - 6 });
      const h = Math.max(15, nameHeight + 5) + (r.discount ? 11 : 0);
      if (y + h > doc.page.height - doc.page.margins.bottom - 140) {
        doc.addPage();
        y = doc.page.margins.top;
        header();
      }
      let x = left;
      for (const c of cols) {
        t(cells[c.k]!, x + 3, y, { size: 9, w: c.w - 6, align: c.a });
        x += c.w;
      }
      if (r.discount) t(`Less discount ${money(r.discount)}`, left + cols[0]!.w + 3, y + nameHeight + 1, { size: 8, color: MUTED });
      y += h;
      doc.moveTo(left, y - 2).lineTo(left + width, y - 2).strokeColor(LINE).lineWidth(0.5).stroke();
    });

    // Totals.
    y += 8;
    const tw = 260;
    const tx = left + width - tw;
    const totalRows: [string, number][] = [];
    if (d.totals.discount) totalRows.push(['Discount given (already deducted)', d.totals.discount]);
    totalRows.push(['Taxable value', d.totals.taxable]);
    if (inter) totalRows.push(['IGST', d.totals.igst]);
    else if (d.totals.cgst || d.totals.sgst) totalRows.push(['CGST', d.totals.cgst], ['SGST', d.totals.sgst]);
    if (d.totals.roundOff) totalRows.push(['Round off', d.totals.roundOff]);
    for (const [k, v] of totalRows) {
      t(k, tx, y, { w: tw - 90, color: MUTED });
      t(money(v), tx + tw - 90, y, { w: 90, align: 'right' });
      y += 14;
    }
    doc.moveTo(tx, y + 1).lineTo(tx + tw, y + 1).strokeColor(LINE).stroke();
    y += 6;
    t('Total', tx, y, { w: tw - 110, bold: true, size: 11, color: NAVY });
    t(money(d.totals.total), tx + tw - 110, y, { w: 110, align: 'right', bold: true, size: 11, color: NAVY });
    y += 22;
    t(amountInWords(d.totals.total), left, y, { size: 8.5, color: MUTED });
    y = doc.y + 18;
    t(d.footer, left, y, { size: 7.5, color: MUTED });
    doc.end();
  });
}

const qtyLabel = (milli: number, unit: string | null) => `${formatQuantityMilli(milli)}${unit ? ` ${unit}` : ''}`;

export function renderInvoicePdf(sale: SaleDto, seller: Seller): Promise<Buffer> {
  const isTax = sale.documentType === 'tax_invoice';
  return render({
    title: isTax ? 'Tax invoice' : 'Bill of supply',
    number: sale.invoiceNumber,
    date: sale.saleDate,
    seller,
    buyer: { name: sale.customerName ?? sale.buyerName, gstin: sale.buyerGstin, stateCode: null },
    meta: [
      ['Payment', sale.paymentMode === 'credit' ? 'On credit (udhaar)' : sale.paymentMode.replace('_', ' ').toUpperCase()],
      ...(sale.dueDate ? ([['Due', formatLocalDate(sale.dueDate)]] as [string, string][]) : []),
    ],
    rows: sale.items.map((i) => ({
      name: i.name,
      hsn: i.hsnCode,
      qty: qtyLabel(i.quantityMilli, i.unit),
      rate: `${money(i.unitPricePaise)}${i.gstRateBp && i.priceIncludesTax ? ' incl.' : ''}`,
      discount: i.discountPaise,
      taxable: i.taxablePaise,
      gstRateBp: i.gstRateBp,
      tax: i.cgstPaise + i.sgstPaise + i.igstPaise,
      total: i.totalPaise,
    })),
    totals: {
      discount: sale.discountPaise,
      taxable: sale.taxablePaise,
      cgst: sale.cgstPaise,
      sgst: sale.sgstPaise,
      igst: sale.igstPaise,
      roundOff: sale.roundOffPaise,
      total: sale.totalPaise,
    },
    supplyType: sale.supplyType,
    footer: isTax
      ? 'This is a computer-generated tax invoice issued from FlowLedger.'
      : 'Bill of supply: the seller is not registered for GST, so no GST is charged. Computer-generated from FlowLedger.',
  });
}

export function renderCreditNotePdf(note: CreditNoteDto, sale: SaleDto, seller: Seller): Promise<Buffer> {
  const byItem = new Map(sale.items.map((i) => [i.id, i]));
  return render({
    title: 'Credit note',
    number: note.noteNumber,
    date: note.noteDate,
    seller,
    buyer: { name: note.customerName, gstin: sale.buyerGstin, stateCode: null },
    meta: [
      ['Against', `${sale.invoiceNumber} (${formatLocalDate(sale.saleDate)})`],
      ['Settled by', note.settlement === 'adjust_balance' ? 'Reducing your balance' : `Refund (${note.settlement.replace('_', ' ').toUpperCase()})`],
    ],
    rows: note.items.map((n) => {
      const item = byItem.get(n.saleItemId);
      return {
        name: n.name,
        hsn: item?.hsnCode ?? null,
        qty: qtyLabel(n.quantityMilli, item?.unit ?? null),
        rate: item ? money(item.unitPricePaise) : '',
        discount: 0,
        taxable: n.taxablePaise,
        gstRateBp: item?.gstRateBp ?? 0,
        tax: n.taxPaise,
        total: n.totalPaise,
      };
    }),
    totals: {
      discount: 0,
      taxable: note.taxablePaise,
      cgst: note.cgstPaise,
      sgst: note.sgstPaise,
      igst: note.igstPaise,
      roundOff: note.totalPaise - note.taxablePaise - note.cgstPaise - note.sgstPaise - note.igstPaise,
      total: note.totalPaise,
    },
    supplyType: sale.supplyType,
    footer: `Reason: ${note.reason}. This credit note reduces the value of invoice ${sale.invoiceNumber}.`,
  });
}
