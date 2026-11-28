import PDFDocument from 'pdfkit';
import { amountInWords, formatINR, formatLocalDate } from '@flowledger/domain';
import { FONTS, fontFor } from '../statements/statement-pdf';

export interface ReceiptData {
  shopName: string;
  shopAddress: string | null;
  shopPhone: string | null;
  customerName: string;
  reference: string;
  paymentDate: string;
  method: string;
  externalReference: string | null;
  amountPaise: number;
  /** Entries this payment settled. */
  appliedTo: { reference: string; amountPaise: number }[];
  /** Kept as an advance towards future purchases. */
  advancePaise: number;
  balanceAfterPaise: number;
}

const money = (p: number) => formatINR(p, { compactWhole: false });

/** A payment receipt issued by the shop. It records money the shop has confirmed receiving. */
export function renderReceiptPdf(r: ReceiptData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margins: { top: 36, bottom: 36, left: 36, right: 36 }, info: { Title: `Receipt ${r.reference}`, Author: r.shopName, Producer: 'FlowLedger' } });
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const w = doc.page.width - 72;
    const t = (s: string, o: { size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' | 'center' } = {}) =>
      doc.font(fontFor(s, o.bold)).fontSize(o.size ?? 10).fillColor(o.color ?? '#111827').text(s, { width: w, align: o.align ?? 'left' });

    t(r.shopName, { size: 15, bold: true, color: '#0B1B3F' });
    const contact = [r.shopAddress, r.shopPhone].filter(Boolean).join('  ·  ');
    if (contact) t(contact, { size: 8.5, color: '#5B6475' });
    doc.moveDown(0.8);
    t('PAYMENT RECEIPT', { size: 12, bold: true });
    t(`${r.reference}  ·  ${formatLocalDate(r.paymentDate)}`, { size: 9, color: '#5B6475' });
    doc.moveDown(0.8);
    t(`Received from ${r.customerName}`, { size: 10.5 });
    doc.moveDown(0.3);
    t(money(r.amountPaise), { size: 20, bold: true, color: '#0B1B3F' });
    t(amountInWords(r.amountPaise), { size: 8.5, color: '#5B6475' });
    doc.moveDown(0.5);
    t(`Paid by ${r.method.replace('_', ' ').toUpperCase()}${r.externalReference ? ` (ref ${r.externalReference})` : ''}`, { size: 9.5 });
    if (r.appliedTo.length) {
      doc.moveDown(0.6);
      t('Applied to', { size: 9, bold: true, color: '#5B6475' });
      for (const a of r.appliedTo) t(`${a.reference}   ${money(a.amountPaise)}`, { size: 9.5 });
    }
    if (r.advancePaise > 0) t(`Kept as advance: ${money(r.advancePaise)}`, { size: 9.5 });
    doc.moveDown(0.6);
    t(r.balanceAfterPaise > 0 ? `Balance still due: ${money(r.balanceAfterPaise)}` : r.balanceAfterPaise < 0 ? `Advance with the shop: ${money(-r.balanceAfterPaise)}` : 'Nothing is due. Thank you!', { size: 10, bold: true });
    doc.moveDown(1);
    t('Computer-generated receipt from FlowLedger. FlowLedger never asks for your UPI PIN, card PIN or bank password.', { size: 7.5, color: '#5B6475' });
    doc.end();
  });
}
