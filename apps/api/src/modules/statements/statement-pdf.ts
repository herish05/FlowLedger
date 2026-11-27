import path from 'node:path';
import PDFDocument from 'pdfkit';
import type { StatementDto } from '@flowledger/contracts';
import { formatINR, formatLocalDate } from '@flowledger/domain';

export const FONT_DIR = path.resolve(__dirname, '../../../assets/fonts');
export const FONTS = {
  regular: path.join(FONT_DIR, 'NotoSans-Regular.ttf'),
  bold: path.join(FONT_DIR, 'NotoSans-Bold.ttf'),
  deva: path.join(FONT_DIR, 'NotoSansDevanagari-Regular.ttf'),
  devaBold: path.join(FONT_DIR, 'NotoSansDevanagari-Bold.ttf'),
  guru: path.join(FONT_DIR, 'NotoSansGurmukhi-Regular.ttf'),
  guruBold: path.join(FONT_DIR, 'NotoSansGurmukhi-Bold.ttf'),
};

const NAVY = '#0B1B3F';
const MUTED = '#5B6475';
const LINE = '#DCE1EA';

/** Pick a font that has the glyphs: names and descriptions may be in Hindi or Punjabi. */
export function fontFor(text: string, bold = false): string {
  if (/[਀-੿]/.test(text)) return bold ? 'guruBold' : 'guru';
  if (/[ऀ-ॿ]/.test(text)) return bold ? 'devaBold' : 'deva';
  return bold ? 'bold' : 'regular';
}

/** Render a statement PDF from its stored snapshot (never from live data, so it is reproducible). */
export function renderStatementPdf(s: StatementDto): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, bottom: 56, left: 48, right: 48 },
      info: { Title: `Statement ${s.statementNumber}`, Author: s.business.name, Producer: 'FlowLedger' },
    });
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const text = (t: string, opts: PDFKit.Mixins.TextOptions & { bold?: boolean; size?: number; color?: string } = {}) => {
      const { bold, size, color, ...rest } = opts;
      doc.font(fontFor(t, bold)).fontSize(size ?? 10).fillColor(color ?? '#111827').text(t, rest);
    };

    // Header: business
    text(s.business.name, { bold: true, size: 18, color: NAVY });
    const contact = [s.business.address, s.business.phone, s.business.gstin ? `GSTIN ${s.business.gstin}` : null].filter(Boolean).join('  ·  ');
    if (contact) text(contact, { size: 9, color: MUTED });
    doc.moveDown(0.8);
    text('Account statement', { bold: true, size: 13 });
    text(`${s.statementNumber}  ·  ${formatLocalDate(s.periodStart)} to ${formatLocalDate(s.periodEnd)}  ·  Generated ${formatLocalDate(s.generatedAt.slice(0, 10))}`, {
      size: 9,
      color: MUTED,
    });
    doc.moveDown(0.6);
    text(`Customer: ${s.customerName}`, { size: 11 });
    doc.moveDown(0.8);

    // Summary
    const summary: [string, number][] = [
      ['Opening balance', s.openingPaise],
      ['Purchases on credit (udhaar)', s.udhaarPaise],
      ['Payments received', -s.paymentsPaise],
      ['Returns and adjustments', -s.adjustmentsPaise],
    ];
    let y = doc.y;
    for (const [label, value] of summary) {
      doc.font('regular').fontSize(10).fillColor('#111827').text(label, left, y, { width: width - 140 });
      doc.text(formatINR(value, { compactWhole: false }), left + width - 140, y, { width: 140, align: 'right' });
      y += 16;
    }
    doc.moveTo(left, y + 2).lineTo(left + width, y + 2).strokeColor(LINE).stroke();
    y += 8;
    doc.font('bold').fontSize(11).fillColor(NAVY).text('Closing balance', left, y, { width: width - 140 });
    doc.text(formatINR(s.closingPaise, { compactWhole: false }), left + width - 140, y, { width: 140, align: 'right' });
    y += 28;

    // Transactions
    const cols = [
      { key: 'date', label: 'Date', w: 62, align: 'left' as const },
      { key: 'ref', label: 'Reference', w: 82, align: 'left' as const },
      { key: 'desc', label: 'Description', w: width - 62 - 82 - 3 * 72, align: 'left' as const },
      { key: 'debit', label: 'Debit', w: 72, align: 'right' as const },
      { key: 'credit', label: 'Credit', w: 72, align: 'right' as const },
      { key: 'bal', label: 'Balance', w: 72, align: 'right' as const },
    ];
    const header = () => {
      let x = left;
      doc.rect(left, y - 4, width, 18).fill('#F3F5F9');
      for (const c of cols) {
        doc.font('bold').fontSize(8.5).fillColor(MUTED).text(c.label, x + 4, y, { width: c.w - 8, align: c.align });
        x += c.w;
      }
      y += 20;
    };
    header();
    const rows = s.rows.length ? s.rows : null;
    if (!rows) {
      doc.font('regular').fontSize(9.5).fillColor(MUTED).text('No transactions in this period.', left + 4, y);
      y += 18;
    }
    for (const r of rows ?? []) {
      const cells: Record<string, string> = {
        date: formatLocalDate(r.date),
        ref: r.reference,
        desc: r.description,
        debit: r.debitPaise ? formatINR(r.debitPaise, { compactWhole: false }) : '',
        credit: r.creditPaise ? formatINR(r.creditPaise, { compactWhole: false }) : '',
        bal: formatINR(r.balancePaise, { compactWhole: false }),
      };
      const descCol = cols[2]!;
      doc.font(fontFor(cells.desc!)).fontSize(9);
      const h = Math.max(14, doc.heightOfString(cells.desc!, { width: descCol.w - 8 }) + 4);
      if (y + h > doc.page.height - doc.page.margins.bottom - 30) {
        doc.addPage();
        y = doc.page.margins.top;
        header();
      }
      let x = left;
      for (const c of cols) {
        const v = cells[c.key]!;
        doc.font(fontFor(v, c.key === 'bal')).fontSize(9).fillColor('#111827').text(v, x + 4, y, { width: c.w - 8, align: c.align });
        x += c.w;
      }
      y += h;
      doc.moveTo(left, y - 2).lineTo(left + width, y - 2).strokeColor(LINE).lineWidth(0.5).stroke();
    }

    // Footer notes: accounting convention and what this document is (and is not).
    y += 12;
    if (y > doc.page.height - doc.page.margins.bottom - 60) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    doc
      .font('regular')
      .fontSize(8)
      .fillColor(MUTED)
      .text(
        'Debit = amount added to what you owe (purchases on credit). Credit = amount that reduces it (payments, returns, corrections). ' +
          `This statement was generated from ${s.business.name}'s records in FlowLedger. It is not an acknowledgement by the customer. ` +
          'If anything looks wrong, please contact the shop or use the "Raise a query" option on the statement link.',
        left,
        y,
        { width },
      );
    doc.text(`Statement fingerprint: ${s.contentHash.slice(0, 16)}`, left, doc.y + 4, { width });
    doc.end();
  });
}
