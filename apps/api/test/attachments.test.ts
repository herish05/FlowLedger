import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ClamAvScanner } from '../src/modules/attachments/files';
import { MALWARE_SCANNER } from '../src/modules/attachments/attachments.service';
import type { MalwareScanner } from '../src/modules/attachments/files';
import { addStaff, createTestContext, expectDbError, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
let expenseId: string;
let billId: string;

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

const upload = (c: Client, type: string, id: string, body: Buffer, contentType = 'application/pdf', name = 'bill.pdf') =>
  c.agent
    .post(`/api/v1/orgs/${c.orgId}/attachments/${type}/${id}`)
    .set('X-Requested-With', 'flowledger')
    .set('Content-Type', contentType)
    .set('X-File-Name', encodeURIComponent(name))
    .send(body);

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Files');
  expenseId = (await owner.post('expenses', { amountPaise: 50_000, category: 'utilities', method: 'upi', description: 'Electricity' }).expect(201)).body.id;
  const s = await owner.post('suppliers', { name: 'Paper Mart' }).expect(201);
  billId = (await owner.post('payables/bills', { supplierId: s.body.id, amountPaise: 90_000, description: 'Bags' }).expect(201)).body.id;
});
afterAll(() => t.close());

describe('Attachments', () => {
  it('attaches a real PDF to an expense and serves it only as a sandboxed download', async () => {
    const up = await upload(owner, 'expense', expenseId, PDF, 'application/pdf', '../../etc/बिजली बिल.pdf').expect(201);
    expect(up.body).toMatchObject({ fileName: 'बिजली बिल.pdf', contentType: 'application/pdf', sizeBytes: PDF.length, scanStatus: 'not_scanned', downloadable: true });
    const list = await owner.get(`attachments/expense/${expenseId}`).expect(200);
    expect(list.body.map((a: { id: string }) => a.id)).toEqual([up.body.id]);
    const dl = await owner.get(`attachments/file/${up.body.id}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect((dl.body as Buffer).equals(PDF)).toBe(true);
    expect(dl.headers['content-disposition']).toMatch(/^attachment;/);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(dl.headers['content-security-policy']).toContain('sandbox');
  });

  it('checks the real type from the bytes, not the claimed Content-Type', async () => {
    const fake = await upload(owner, 'expense', expenseId, Buffer.from('<script>alert(1)</script>'), 'application/pdf', 'x.pdf');
    expect(fake.status).toBe(415);
    const png = await upload(owner, 'expense', expenseId, PNG, 'application/octet-stream', 'receipt.pdf').expect(201);
    expect(png.body).toMatchObject({ contentType: 'image/png', fileName: 'receipt.png' });
    expect((await upload(owner, 'expense', expenseId, Buffer.alloc(0), 'application/pdf')).status).toBe(400);
    expect((await upload(owner, 'expense', expenseId, Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]))).status).toBe(413);
  });

  it('rejects infected files and never stores them', async () => {
    const scanner = t.app.get<MalwareScanner>(MALWARE_SCANNER);
    const original = scanner.scan.bind(scanner);
    scanner.scan = async () => ({ status: 'infected', detail: 'Eicar-Test-Signature' });
    try {
      const before = (await owner.get(`attachments/expense/${expenseId}`)).body.length;
      const r = await upload(owner, 'expense', expenseId, PDF);
      expect(r.status).toBe(422);
      expect((await owner.get(`attachments/expense/${expenseId}`)).body.length).toBe(before);
      const audit = (await owner.get('audit?pageSize=5')).body.items.map((a: { action: string }) => a.action);
      expect(audit).toContain('attachment.rejected_malware');
    } finally {
      scanner.scan = original;
    }
  });

  it('uses the record type’s own permissions', async () => {
    const cashier = await addStaff(t.app, owner, 'cashier');
    const viewer = await addStaff(t.app, owner, 'viewer');
    await upload(cashier, 'expense', expenseId, PDF).expect(201);
    expect((await upload(cashier, 'purchase', billId, PDF)).status).toBe(403);
    expect((await cashier.get(`attachments/purchase/${billId}`)).status).toBe(403);
    expect((await viewer.get(`attachments/purchase/${billId}`)).status).toBe(200);
    expect((await upload(viewer, 'purchase', billId, PDF)).status).toBe(403);
    await upload(owner, 'purchase', billId, PDF).expect(201);
  });

  it('is isolated per business, needs an existing record, and is immutable once stored', async () => {
    const other = await registerOwner(t.app, 'FilesOther');
    const a = await upload(owner, 'expense', expenseId, PDF).expect(201);
    expect((await other.get(`attachments/file/${a.body.id}`)).status).toBe(404);
    expect((await upload(other, 'expense', expenseId, PDF)).status).toBe(404);
    expect((await upload(owner, 'sale', expenseId, PDF)).status).toBe(404);
    await expectDbError(t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`update attachments set sha256 = 'x' where id = ${a.body.id}`)), /immutable/);
    await owner.agent.delete(`/api/v1/orgs/${owner.orgId}/attachments/file/${a.body.id}`).set('X-Requested-With', 'flowledger').expect(200);
    expect((await owner.get(`attachments/file/${a.body.id}`)).status).toBe(404);
    expect((await owner.get(`attachments/expense/${expenseId}`)).body.map((x: { id: string }) => x.id)).not.toContain(a.body.id);
  });
});

describe('ClamAV client (INSTREAM protocol)', () => {
  async function fakeClamd(reply: (data: Buffer) => string): Promise<{ port: number; close: () => void }> {
    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        // End of stream: zero-length chunk.
        if (buf.length >= 14 && buf.subarray(-4).equals(Buffer.alloc(4))) sock.end(reply(buf) + '\0');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { port: (server.address() as net.AddressInfo).port, close: () => server.close() };
  }

  it('reports clean, infected and unreachable scanners correctly', async () => {
    const clean = await fakeClamd((d) => (d.subarray(0, 10).toString() === 'zINSTREAM\0' ? 'stream: OK' : 'stream: ERROR'));
    expect(await new ClamAvScanner('127.0.0.1', clean.port).scan(PDF)).toEqual({ status: 'clean', detail: null });
    clean.close();
    const bad = await fakeClamd(() => 'stream: Eicar-Test-Signature FOUND');
    expect(await new ClamAvScanner('127.0.0.1', bad.port).scan(PDF)).toEqual({ status: 'infected', detail: 'Eicar-Test-Signature' });
    bad.close();
    const down = await new ClamAvScanner('127.0.0.1', 1, 2000).scan(PDF);
    expect(down.status).toBe('error');
  });
});

describe('Reading supplier bills (OCR) — drafts only', () => {
  it('is clearly reported as not configured when no provider is set', async () => {
    const a = await upload(owner, 'purchase', billId, PDF).expect(201);
    const r = await owner.post(`attachments/file/${a.body.id}/extract`);
    expect(r.status).toBe(501);
    expect(r.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('returns a reviewed draft: paise conversion, supplier match by GSTIN, cross-checks; records nothing', async () => {
    const { BILL_EXTRACTOR } = await import('../src/modules/attachments/extract');
    const holder = t.app.get(BILL_EXTRACTOR);
    const s = await owner.post('suppliers', { name: 'Shree Ganesh Traders', gstin: '03AABCS1234F1Z5' }).expect(201);
    holder.current = {
      name: 'stub',
      extract: async () => ({
        supplierName: 'SHREE GANESH TRADERS',
        supplierGstin: '03aabcs1234f1z5',
        billNumber: 'SGT/881',
        billDate: '2026-11-20',
        dueDate: 'next week',
        lines: [
          { description: 'Sugar 50kg', hsnCode: '1701', quantity: 2, unit: 'bag', amountRupees: 4200.5 },
          { description: 'Tea 1kg', hsnCode: '0902', quantity: 5, unit: 'pkt', amountRupees: 1500 },
        ],
        taxRupees: 285.03,
        totalRupees: 6000,
        confidence: 'medium',
        unreadableParts: ['transport charges line'],
      }),
    };
    try {
      const billsBefore = (await owner.get('payables/bills')).body.total;
      const a = await upload(owner, 'purchase', billId, PDF).expect(201);
      const r = await owner.post(`attachments/file/${a.body.id}/extract`).expect(200);
      expect(r.body).toMatchObject({
        requiresReview: true,
        provider: 'stub',
        draft: { supplierId: s.body.id, supplierGstin: '03AABCS1234F1Z5', billNumber: 'SGT/881', billDate: '2026-11-20', dueDate: null, totalPaise: 600000, taxPaise: 28503 },
      });
      expect(r.body.draft.lines[0].amountPaise).toBe(420050);
      expect(r.body.warnings).toEqual(expect.arrayContaining(['Could not read: transport charges line', expect.stringMatching(/add up to ₹5700\.50 but the total reads ₹6000\.00/)]));
      expect((await owner.get('payables/bills')).body.total).toBe(billsBefore);
      const cashier = await addStaff(t.app, owner, 'cashier');
      expect((await cashier.post(`attachments/file/${a.body.id}/extract`)).status).toBe(403);
    } finally {
      holder.current = null;
    }
  });
});
