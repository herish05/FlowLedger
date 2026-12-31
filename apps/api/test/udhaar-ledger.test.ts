import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { addStaff, createCustomer, createTestContext, expectDbError, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Ledger');
});
afterAll(() => t.close());

/** Invariant: the AR control account (double entry) equals the sub-ledger balance for a customer. */
async function assertLedgersAgree(orgId: string, customerId: string, expectedBalance: number) {
  const r = await t.ownerDb.db.execute<{ ar: string }>(sql`
    select coalesce(sum(jl.debit_paise - jl.credit_paise), 0) as ar
    from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
    where jl.org_id = ${orgId} and fa.code = '1100' and jl.customer_id = ${customerId}`);
  expect(Number(r.rows[0]!.ar)).toBe(expectedBalance);
  const unbalanced = await t.ownerDb.db.execute(sql`
    select je.id from journal_entries je join journal_lines jl on jl.journal_entry_id = je.id
    where je.org_id = ${orgId} group by je.id having sum(jl.debit_paise) <> sum(jl.credit_paise)`);
  expect(unbalanced.rows).toHaveLength(0);
}

describe('Scenario 1: customer without phone number', () => {
  it('creates a customer with only a name, as an unverified local record', async () => {
    const res = await owner.post('customers', { name: 'Ramesh' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Ramesh', phone: null, verificationLevel: 'unverified', balancePaise: 0 });
  });

  it('validates input and returns field-level errors', async () => {
    const res = await owner.post('customers', { name: '', phone: '123' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['name', 'phone']));
  });
});

describe('Scenario 2 + statement: PRD example for Rahul Sharma', () => {
  it('records unacknowledged udhaar and produces the exact running balances', async () => {
    const customerId = await createCustomer(owner, { openingBalancePaise: 50000, openingBalanceDate: '2026-10-31' });
    const u1 = await giveUdhaar(owner, customerId, 85000, { transactionDate: '2026-11-01', dueDate: '2026-11-15' });
    expect(u1.entry.reference).toMatch(/^UDH-2611-\d{5}$/);
    // Unacknowledged entries are explicitly pending, never presented as confirmed.
    const entry = await owner.get(`udhaar/${u1.entry.id}`);
    expect(entry.body).toMatchObject({ ackStatus: 'pending', ackMethod: null, acknowledgedAt: null });

    await owner.pay({ customerId, amountPaise: 50000, method: 'cash', paymentDate: '2026-11-05' }).expect(201);
    await giveUdhaar(owner, customerId, 40000, { transactionDate: '2026-11-09' });
    await owner.pay({ customerId, amountPaise: 70000, method: 'upi', paymentDate: '2026-11-15', externalReference: 'UTR123456' }).expect(201);

    const st = await owner.get(`customers/${customerId}/statement`).expect(200);
    expect(st.body.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([50000, 135000, 85000, 125000, 55000]);
    expect(st.body.totals).toEqual({
      openingBalancePaise: 50000,
      totalUdhaarPaise: 125000,
      totalPaymentsPaise: 120000,
      totalReversalsPaise: 0,
      closingBalancePaise: 55000,
    });
    const detail = await owner.get(`customers/${customerId}`).expect(200);
    expect(detail.body).toMatchObject({ balancePaise: 55000, lastPaymentDate: '2026-11-15', pendingAcknowledgements: 2 });
    await assertLedgersAgree(owner.orgId, customerId, 55000);
  });
});

describe('Scenarios 5, 6, 7: partial, full and multi-entry payments', () => {
  it('partial payment: ₹2,500 owed, ₹1,000 paid leaves ₹1,500', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 250000);
    const res = await owner.pay({ customerId: c, amountPaise: 100000, method: 'cash' }).expect(201);
    expect(res.body.balanceAfterPaise).toBe(150000);
    expect(res.body.payment.unappliedPaise).toBe(0);
    await assertLedgersAgree(owner.orgId, c, 150000);
  });

  it('one payment allocated across multiple entries, then full settlement', async () => {
    const c = await createCustomer(owner);
    const a = await giveUdhaar(owner, c, 30000, { dueDate: '2099-01-10' });
    const b = await giveUdhaar(owner, c, 20000, { dueDate: '2099-01-05' });
    const cc = await giveUdhaar(owner, c, 10000);
    const res = await owner.pay({ customerId: c, amountPaise: 45000, method: 'upi' }).expect(201);
    // FIFO by due date: b (due 05) fully, then a (due 10) partly; c (no due date) untouched.
    expect(res.body.payment.allocations.map((x: { creditTransactionId: string; amountPaise: number }) => [x.creditTransactionId, x.amountPaise])).toEqual([
      [b.entry.id, 20000],
      [a.entry.id, 25000],
    ]);
    const settle = await owner.pay({ customerId: c, amountPaise: 15000, method: 'cash' }).expect(201);
    expect(settle.body.balanceAfterPaise).toBe(0);
    const open = await owner.get(`udhaar?customerId=${c}&status=open`).expect(200);
    expect(open.body.total).toBe(0);
    const settled = await owner.get(`udhaar?customerId=${c}&status=settled`).expect(200);
    expect(settled.body.items.map((i: { id: string }) => i.id).sort()).toEqual([a.entry.id, b.entry.id, cc.entry.id].sort());
    await assertLedgersAgree(owner.orgId, c, 0);
  });

  it('manual allocation and overpayment become a customer advance, auto-applied to the next entry', async () => {
    const c = await createCustomer(owner);
    const a = await giveUdhaar(owner, c, 10000);
    const b = await giveUdhaar(owner, c, 10000);
    const res = await owner
      .pay({ customerId: c, amountPaise: 15000, method: 'cash', allocations: [{ creditTransactionId: b.entry.id, amountPaise: 10000 }] })
      .expect(201);
    expect(res.body.payment.unappliedPaise).toBe(5000);
    expect(res.body.balanceAfterPaise).toBe(5000);
    // Allocating to an already-settled entry is rejected.
    const bad = await owner.pay({ customerId: c, amountPaise: 1000, method: 'cash', allocations: [{ creditTransactionId: b.entry.id, amountPaise: 1000 }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('ALLOCATION_INVALID');

    const over = await owner.pay({ customerId: c, amountPaise: 20000, method: 'cash' }).expect(201);
    expect(over.body.balanceAfterPaise).toBe(-15000); // advance
    const next = await giveUdhaar(owner, c, 12000);
    expect(next.balanceAfterPaise).toBe(-3000);
    const entry = await owner.get(`udhaar/${next.entry.id}`).expect(200);
    expect(entry.body.openPaise).toBe(0);
    expect((await owner.get(`udhaar/${a.entry.id}`)).body.openPaise).toBe(0);
    await assertLedgersAgree(owner.orgId, c, -3000);
  });
});

describe('Scenario 8: duplicate payment submission', () => {
  it('replays the original response for the same Idempotency-Key and records one payment', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 50000);
    const body = { customerId: c, amountPaise: 20000, method: 'cash' };
    const first = await owner.pay(body, 'retry-key-0001').expect(201);
    const second = await owner.pay(body, 'retry-key-0001').expect(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.payment.id).toBe(first.body.payment.id);
    const list = await owner.get(`payments?customerId=${c}`).expect(200);
    expect(list.body.total).toBe(1);
  });

  it('rejects reuse of a key with a different body, and a missing key', async () => {
    const c = await createCustomer(owner);
    await owner.pay({ customerId: c, amountPaise: 100, method: 'cash' }, 'retry-key-0002').expect(201);
    const r = await owner.pay({ customerId: c, amountPaise: 200, method: 'cash' }, 'retry-key-0002');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const noKey = await owner.post('payments', { customerId: c, amountPaise: 100, method: 'cash' }, { 'Idempotency-Key': '' });
    expect(noKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('prevents importing the same UPI reference twice even with different keys', async () => {
    const c = await createCustomer(owner);
    await owner.pay({ customerId: c, amountPaise: 1000, method: 'upi', externalReference: 'UTR-DUP-1' }).expect(201);
    const dup = await owner.pay({ customerId: c, amountPaise: 1000, method: 'upi', externalReference: 'UTR-DUP-1' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/already been recorded/);
  });
});

describe('Scenario 17: concurrent payments against one balance', () => {
  it('serializes on the customer row: no over-allocation, totals reconcile', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 300000);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => owner.pay({ customerId: c, amountPaise: 100000, method: 'cash' })),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    const allocated = results.reduce((s, r) => s + (100000 - r.body.payment.unappliedPaise), 0);
    expect(allocated).toBe(300000);
    const detail = await owner.get(`customers/${c}`).expect(200);
    expect(detail.body.balancePaise).toBe(-300000);
    expect(detail.body.totals.unappliedPaise).toBe(300000);
    await assertLedgersAgree(owner.orgId, c, -300000);
  });

  it('concurrent duplicates with the same key create exactly one payment', async () => {
    const c = await createCustomer(owner);
    const body = { customerId: c, amountPaise: 5000, method: 'cash' };
    const results = await Promise.all(Array.from({ length: 5 }, () => owner.pay(body, 'concurrent-key-1')));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.every((r) => [200, 201].includes(r.status))).toBe(true);
    const list = await owner.get(`payments?customerId=${c}`).expect(200);
    expect(list.body.total).toBe(1);
  });
});

describe('Scenario 9: credit limits', () => {
  it('warns by default and records the warning on the entry (audited)', async () => {
    const c = await createCustomer(owner);
    await owner.put(`customers/${c}/credit-limits`, { creditLimitPaise: 500000, maxOverdueDays: null, maxOpenEntries: null }).expect(200);
    await giveUdhaar(owner, c, 420000);
    const check = await owner.get(`udhaar/credit-check?customerId=${c}&amountPaise=100000`).expect(200);
    expect(check.body).toMatchObject({ decision: 'warn', availableCreditPaise: 80000, projectedBalancePaise: 520000 });
    expect(check.body.violations[0].message).toContain('₹5,000');
    const res = await giveUdhaar(owner, c, 100000);
    const entry = await owner.get(`udhaar/${res.entry.id}`).expect(200);
    expect(entry.body.creditOverride).toMatchObject({ mode: 'warn' });
    const audit = await owner.get(`audit?entityId=${res.entry.id}`).expect(200);
    expect(audit.body.items[0].action).toBe('udhaar.created_with_credit_warn');
  });

  it('require_override: cashier is refused, manager must give a reason', async () => {
    const org = await registerOwner(t.app, 'Policy');
    await org.patch('', { creditPolicyMode: 'require_override' }).expect(200);
    const cashier = await addStaff(t.app, org, 'cashier');
    const manager = await addStaff(t.app, org, 'manager');
    const c = await createCustomer(org);
    await org.put(`customers/${c}/credit-limits`, { creditLimitPaise: 100000, maxOverdueDays: null, maxOpenEntries: null }).expect(200);

    const byCashier = await cashier.post('udhaar', { customerId: c, amountPaise: 150000, description: 'TV' });
    expect(byCashier.status).toBe(403);
    expect(byCashier.body.error.code).toBe('CREDIT_LIMIT_OVERRIDE_REQUIRED');
    expect(byCashier.body.error.details.canOverride).toBe(false);

    const noReason = await manager.post('udhaar', { customerId: c, amountPaise: 150000, description: 'TV' });
    expect(noReason.status).toBe(422);
    const ok = await manager.post('udhaar', { customerId: c, amountPaise: 150000, description: 'TV', overrideReason: 'Long-standing customer, festival purchase' });
    expect(ok.status).toBe(201);
    const entry = await org.get(`udhaar/${ok.body.entry.id}`).expect(200);
    expect(entry.body.creditOverride).toMatchObject({ mode: 'override', reason: 'Long-standing customer, festival purchase', byUserId: manager.userId });

    // Within the limit, cashier proceeds normally.
    const c2 = await createCustomer(org);
    await cashier.post('udhaar', { customerId: c2, amountPaise: 5000, description: 'Milk' }).expect(201);
  });

  it('block mode refuses the entry and nothing is posted', async () => {
    const org = await registerOwner(t.app, 'Block');
    await org.patch('', { creditPolicyMode: 'block' }).expect(200);
    const c = await createCustomer(org);
    await org.put(`customers/${c}/credit-limits`, { creditLimitPaise: 1000, maxOverdueDays: null, maxOpenEntries: 5 }).expect(200);
    const res = await org.post('udhaar', { customerId: c, amountPaise: 5000, description: 'x', overrideReason: 'please' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CREDIT_LIMIT_BLOCKED');
    const list = await org.get(`udhaar?customerId=${c}`).expect(200);
    expect(list.body.total).toBe(0);
  });
});

describe('Scenario 11: correcting a transaction', () => {
  it('reverses the original (kept for audit), releases its payment and re-applies it', async () => {
    const c = await createCustomer(owner);
    const wrong = await giveUdhaar(owner, c, 90000, { description: 'Grocery (typo)' });
    const other = await giveUdhaar(owner, c, 20000);
    // Pays the wrong entry in full via FIFO (same due date => older first).
    await owner.pay({ customerId: c, amountPaise: 90000, method: 'cash' }).expect(201);

    const res = await owner
      .post(`udhaar/${wrong.entry.id}/correct`, { reason: 'Amount was ₹900, not ₹9,000 typo', replacement: { amountPaise: 9000, description: 'Grocery' } })
      .expect(201);
    expect(res.body.original).toMatchObject({ status: 'reversed', ackStatus: 'corrected', amountPaise: 90000, reversedById: res.body.reversal.id });
    expect(res.body.reversal).toMatchObject({ kind: 'reversal', amountPaise: 90000, reversesId: wrong.entry.id });
    expect(res.body.reversal.reference).toMatch(/^REV-/);
    expect(res.body.replacement).toMatchObject({ amountPaise: 9000, openPaise: 0 });

    // 90000 paid; owed is now 20000 + 9000 = 29000 → 61000 advance remaining.
    const detail = await owner.get(`customers/${c}`).expect(200);
    expect(detail.body.balancePaise).toBe(-61000);
    const o = await owner.get(`udhaar/${other.entry.id}`).expect(200);
    expect(o.body.openPaise).toBe(0);

    const again = await owner.post(`udhaar/${wrong.entry.id}/correct`, { reason: 'again please' });
    expect(again.status).toBe(409);
    await assertLedgersAgree(owner.orgId, c, -61000);

    // The statement keeps the original, the reversal and the replacement.
    const st = await owner.get(`customers/${c}/statement`).expect(200);
    expect(st.body.rows.filter((r: { reversed: boolean }) => r.reversed)).toHaveLength(1);
    // Same-transaction rows keep their real order: reversal before its replacement.
    const ids = st.body.rows.map((r: { id: string }) => r.id);
    expect(ids.indexOf(res.body.reversal.id)).toBeLessThan(ids.indexOf(res.body.replacement.id));
    expect(st.body.totals.closingBalancePaise).toBe(-61000);
  });

  it('the database refuses to edit or delete posted financial records', async () => {
    const c = await createCustomer(owner);
    const e = await giveUdhaar(owner, c, 1000);
    const edit = t.appDb.tenant({ orgId: owner.orgId }, (tx) =>
      tx.execute(sql`update credit_transactions set amount_paise = 1 where id = ${e.entry.id}`),
    );
    await expectDbError(edit, /immutable/);
    const del = t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`delete from credit_transactions where id = ${e.entry.id}`));
    await expectDbError(del, /permission denied|not allowed/);
    const audit = t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`update audit_logs set summary = 'x'`));
    await expectDbError(audit, /immutable/);
  });

  it('the database rejects an unbalanced journal entry', async () => {
    const attempt = t.appDb.tenant({ orgId: owner.orgId }, async (tx) => {
      const acct = await tx.execute<{ id: string }>(sql`select id from financial_accounts where org_id = ${owner.orgId} and code = '1000'`);
      const je = await tx.execute<{ id: string }>(sql`insert into journal_entries (org_id, entry_date, description, source_type, source_id)
        values (${owner.orgId}, '2026-11-26', 'bad', 'test', gen_random_uuid()) returning id`);
      await tx.execute(sql`insert into journal_lines (org_id, journal_entry_id, account_id, debit_paise, credit_paise)
        values (${owner.orgId}, ${je.rows[0]!.id}, ${acct.rows[0]!.id}, 100, 0)`);
    });
    await expectDbError(attempt, /unbalanced/);
  });
});
