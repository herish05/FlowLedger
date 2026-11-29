import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addStaff, createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'DataShop');
  // Exports need a confirmed email: use the real emailed link.
  const email = (await owner.get('/auth/session')).body.user.email as string;
  const token = /verify-email\/([A-Za-z0-9_-]+)/.exec(t.messaging.outbox.filter((m) => m.to === email).at(-1)!.body)![1];
  await owner.post('/auth/verify-email', { token }).expect(200);
});
afterAll(() => t.close());

describe('Data export', () => {
  it('lists every dataset and downloads CSV in rupees, formula-safe, with a BOM; audited; owners/admins only', async () => {
    const c = await createCustomer(owner, { name: '=HYPERLINK("x") सुरेश', phone: '9876500111', contactConsent: true });
    await giveUdhaar(owner, c, 12_345);
    const m = await owner.get('export').expect(200);
    const keys = m.body.datasets.map((d: { key: string }) => d.key);
    expect(keys).toEqual(['customers', 'udhaar', 'payments', 'invoices', 'invoice_lines', 'credit_notes', 'suppliers', 'bills', 'supplier_payments', 'expenses', 'journal', 'audit']);
    expect(m.body.datasets.find((d: { key: string }) => d.key === 'udhaar').rows).toBe(1);

    const u = await owner.get('export/udhaar.csv').expect(200);
    expect(u.headers['content-type']).toMatch(/text\/csv/);
    expect(u.text.charCodeAt(0)).toBe(0xfeff);
    expect(u.text).toContain('123.45');
    expect(u.text).toContain(`"'=HYPERLINK(""x"") सुरेश"`);
    const j = await owner.get('export/journal.csv').expect(200);
    expect(j.text.split('\r\n')[0]).toContain('account_code');
    expect((await owner.get('export/passwords.csv')).status).toBe(404);
    const audit = (await owner.get('audit?pageSize=5')).body.items.map((a: { action: string }) => a.action);
    expect(audit).toContain('data.exported');
    const cashier = await addStaff(t.app, owner, 'cashier');
    expect((await cashier.get('export/customers.csv')).status).toBe(403);
    const other = await registerOwner(t.app, 'DataOther');
    const unverified = await other.get('export/udhaar.csv');
    expect(unverified.status).toBe(403);
    expect(unverified.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });
});

describe('Erasing a customer’s personal data', () => {
  it('is refused while money is owed or a dispute is open, and needs the exact name', async () => {
    const c = await createCustomer(owner, { name: 'Owes Money', phone: '9876500112' });
    const e = await giveUdhaar(owner, c, 5_000);
    expect((await owner.post(`customers/${c}/erase`, { reason: 'Customer asked', confirmName: 'Owes Money' })).status).toBe(409);
    await owner.pay({ customerId: c, amountPaise: 5_000, method: 'cash' }).expect(201);
    expect((await owner.post(`customers/${c}/erase`, { reason: 'Customer asked', confirmName: 'Wrong Name' })).status).toBe(422);
    await owner.post('disputes', { creditTransactionId: e.entry.id, reason: 'incorrect_amount', message: 'check' }).expect(201);
    expect((await owner.post(`customers/${c}/erase`, { reason: 'Customer asked', confirmName: 'Owes Money' })).status).toBe(409);
  });

  it('removes personal details everywhere but keeps anonymised financial records', async () => {
    const c = await createCustomer(owner, { name: 'Priya Malhotra', phone: '9876500113', email: 'priya@example.test', address: 'Sector 7', contactConsent: true });
    const e = await giveUdhaar(owner, c, 7_500);
    await owner.pay({ customerId: c, amountPaise: 7_500, method: 'upi' }).expect(201);
    const r = await owner.post(`customers/${c}/erase`, { reason: 'Customer asked to delete their details', confirmName: 'priya malhotra' }).expect(200);
    expect(r.body.label).toMatch(/^Erased customer /);
    const after = await owner.get(`customers/${c}`).expect(200);
    expect(after.body).toMatchObject({ name: r.body.label, phone: null, email: null, address: null });
    // Accounting records remain.
    const entry = await owner.get(`udhaar/${e.entry.id}`).expect(200);
    expect(entry.body.amountPaise).toBe(7_500);
    // No trace of the name in audit summaries or exports.
    const audit = JSON.stringify((await owner.get('audit?pageSize=100')).body.items);
    expect(audit).not.toContain('Priya Malhotra');
    expect(audit).toContain('customer.erased');
    const csv = (await owner.get('export/customers.csv')).text;
    expect(csv).not.toContain('Priya');
    expect(csv).not.toContain('9876500113');
    expect((await owner.post(`customers/${c}/erase`, { reason: 'again please', confirmName: r.body.label })).status).toBe(409);
    // The ledger still balances.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const res = await t.ownerDb.pool.query(fs.readFileSync(path.resolve(__dirname, '../../../scripts/ledger-integrity.sql'), 'utf8'));
    expect(res.rows).toEqual([]);
  });
});
