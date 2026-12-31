/**
 * Development seed: a demo kirana store with realistic udhaar activity.
 * Uses the real services (same code path as the API), so every posting is journaled and audited.
 * Refuses to run in production. Idempotent: does nothing if the demo user already exists.
 */
import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import type { INestApplicationContext } from '@nestjs/common';
import {
  createBillSchema,
  createExpenseSchema,
  createRecurringExpenseSchema,
  createSupplierPaymentSchema,
  createSupplierSchema,
  openingCashSchema,
  recordRecurringSchema,
  createCustomerSchema,
  createPaymentSchema,
  createPromiseSchema,
  createUdhaarSchema,
  ROLE_PERMISSIONS,
  createCreditNoteSchema,
  createProductSchema,
  createSaleSchema,
  invoiceSettingsSchema,
} from '@flowledger/contracts';
import { addDays, localDateInZone } from '@flowledger/domain';
import { AppModule } from '../app.module';
import { loadConfig } from '../common/config';
import { DbService } from '../common/db';
import type { OrgContext } from '../common/request-context';
import { AcknowledgementsService } from '../modules/acknowledgements/acknowledgements.service';
import { AuthService } from '../modules/auth/auth.service';
import { CustomersService } from '../modules/customers/customers.service';
import { PaymentsService } from '../modules/payments/payments.service';
import { PromisesService } from '../modules/promises/promises.service';
import { UdhaarService } from '../modules/udhaar/udhaar.service';
import { CashflowService } from '../modules/cashflow/cashflow.service';
import { ExpensesService } from '../modules/expenses/expenses.service';
import { PayablesService } from '../modules/payables/payables.service';
import { SuppliersService } from '../modules/suppliers/suppliers.service';
import { SalesService } from '../modules/sales/sales.service';

const envFile = path.resolve(__dirname, '../../../../.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

export const DEMO_EMAIL = 'demo@flowledger.local';
export const DEMO_PASSWORD = 'flowledger-demo-2026';

let seq = 0;
/** Each seeded record is written once per run, so any unique key will do. */
const seedKey = () => `seed-${Date.now()}-${++seq}`;

function ownerCtx(orgId: string, userId: string): OrgContext {
  return { orgId, userId, role: 'owner', permissions: ROLE_PERMISSIONS.owner, timezone: 'Asia/Kolkata', ipHash: null, userAgent: 'seed' };
}

/** Phase 4A demo data: opening cash, suppliers with bills and payments, expenses and a rent schedule. */
async function seedMoneyOut(app: INestApplicationContext, ctx: OrgContext): Promise<void> {
  const today = localDateInZone(new Date(), ctx.timezone);
  const d = (offset: number) => addDays(today, offset);
  const suppliers = app.get(SuppliersService);
  const payables = app.get(PayablesService);
  const expenses = app.get(ExpensesService);
  const cash = app.get(CashflowService);

  await cash.setOpening(ctx, openingCashSchema.parse({ asOfDate: d(-45), cashPaise: 2500000, bankPaise: 8500000 }));

  const shree = await suppliers.create(ctx, createSupplierSchema.parse({ name: 'Shree Ganesh Distributors', phone: '+919888877766', gstin: '03AABCS1234F1Z5', paymentTermsDays: 15 }));
  await payables.createBill(ctx, createBillSchema.parse({ supplierId: shree.id, amountPaise: 4250000, billNumber: 'SGD/1182', billDate: d(-30), description: 'FMCG stock — monthly' }), seedKey());
  await payables.createPayment(ctx, createSupplierPaymentSchema.parse({ supplierId: shree.id, amountPaise: 4250000, method: 'bank_transfer', paymentDate: d(-14), externalReference: 'NEFT88123' }), `seed-sup-1-${ctx.orgId}`);
  await payables.createBill(ctx, createBillSchema.parse({ supplierId: shree.id, amountPaise: 3875000, billNumber: 'SGD/1240', billDate: d(-8), description: 'FMCG stock — festive top-up' }), seedKey());

  const dairy = await suppliers.create(ctx, createSupplierSchema.parse({ name: 'Verka Milk Agency', phone: '+919814400011', paymentTermsDays: 7 }));
  await payables.createBill(ctx, createBillSchema.parse({ supplierId: dairy.id, amountPaise: 1840000, billNumber: 'VK-2201', billDate: d(-12), description: 'Milk and paneer — fortnight' }), seedKey());
  await payables.createPayment(ctx, createSupplierPaymentSchema.parse({ supplierId: dairy.id, amountPaise: 1000000, method: 'cash', paymentDate: d(-2) }), `seed-sup-2-${ctx.orgId}`);

  await expenses.create(ctx, createExpenseSchema.parse({ amountPaise: 245000, category: 'utilities', method: 'upi', expenseDate: d(-6), description: 'Electricity bill (PSPCL)', payee: 'PSPCL' }), seedKey());
  await expenses.create(ctx, createExpenseSchema.parse({ amountPaise: 18000, category: 'transport', method: 'cash', expenseDate: d(-1), description: 'Delivery auto fare' }), seedKey());
  await expenses.create(ctx, createExpenseSchema.parse({ amountPaise: 9500, category: 'supplies', method: 'cash', expenseDate: today, description: 'Carry bags and tape' }), seedKey());

  const firstOfMonth = `${d(-40).slice(0, 8)}05`;
  const rent = await expenses.createRecurring(ctx, createRecurringExpenseSchema.parse({ description: 'Shop rent', category: 'rent', amountPaise: 1800000, method: 'bank_transfer', payee: 'Mr Arora (landlord)', frequency: 'monthly', startDate: firstOfMonth }));
  if (rent.dueOccurrences[0]) {
    await expenses.recordOccurrence(ctx, rent.id, recordRecurringSchema.parse({ occurrenceDate: rent.dueOccurrences[0], expenseDate: rent.dueOccurrences[0] }));
  }
  await expenses.createRecurring(ctx, createRecurringExpenseSchema.parse({ description: 'Helper wages', category: 'salaries', amountPaise: 350000, method: 'cash', payee: 'Raju', frequency: 'weekly', startDate: d(-20) }));
}

/** Phase 4B demo: GST registration, a small catalogue, cash/UPI/credit invoices and one return. */
async function seedSales(app: INestApplicationContext, ctx: OrgContext): Promise<void> {
  const today = localDateInZone(new Date(), ctx.timezone);
  const d = (offset: number) => addDays(today, offset);
  const sales = app.get(SalesService);
  const db = app.get(DbService);
  await sales.updateSettings(ctx, invoiceSettingsSchema.parse({ gstin: '03AAGPG1234K1Z5' }));
  const p = async (name: string, salePricePaise: number, gstRateBp: number, costPricePaise: number, hsnCode: string, unit = 'pcs') =>
    (await sales.createProduct(ctx, createProductSchema.parse({ name, salePricePaise, gstRateBp, costPricePaise, hsnCode, unit }))).id;
  const atta = await p('Aashirvaad Atta 10kg', 52000, 500, 47000, '1101', 'bag');
  const dal = await p('Toor Dal 1kg', 16500, 0, 14000, '0713', 'kg');
  const surf = await p('Surf Excel 1kg', 14000, 1800, 11800, '3402');
  const butter = await p('Amul Butter 500g', 28500, 1200, 26000, '0405');
  const biscuits = await p('Parle-G 250g', 2500, 1800, 2100, '1905');
  const named = async (name: string) =>
    (await db.tx(ctx, (tx) => tx.execute<{ id: string }>(sql`select id from customers where name = ${name} limit 1`))).rows[0]?.id;
  const sell = (body: object) => sales.create(ctx, createSaleSchema.parse(body), seedKey());

  await sell({ paymentMode: 'cash', saleDate: d(-6), lines: [{ productId: atta, quantityMilli: 1000 }, { productId: dal, quantityMilli: 2000 }] });
  await sell({ paymentMode: 'upi', saleDate: d(-4), lines: [{ productId: surf, quantityMilli: 2000 }, { productId: biscuits, quantityMilli: 6000 }] });
  await sell({ paymentMode: 'cash', saleDate: d(-1), lines: [{ productId: butter, quantityMilli: 1000 }, { name: 'Loose sugar', unit: 'kg', quantityMilli: 2500, unitPricePaise: 4400, gstRateBp: 0 }] });
  await sell({ paymentMode: 'upi', lines: [{ productId: atta, quantityMilli: 2000 }, { productId: surf, quantityMilli: 1000 }] });
  const priya = await named('Priya Medical Hall');
  if (priya) {
    const s = await sell({
      customerId: priya, paymentMode: 'credit', saleDate: d(-3), buyerGstin: '03AAKFP9876L1Z2',
      lines: [{ productId: surf, quantityMilli: 10_000 }, { productId: biscuits, quantityMilli: 24_000 }],
    });
    const item = s.sale.items.find((i) => i.name.startsWith('Parle'));
    if (item) {
      await sales.createCreditNote(ctx, s.sale.id, createCreditNoteSchema.parse({ reason: 'Four packets past expiry', lines: [{ saleItemId: item.id, quantityMilli: 4000 }] }), `seed-cn-1-${ctx.orgId}`);
    }
  }
  const anita = await named('Anita Verma');
  if (anita) await sell({ customerId: anita, paymentMode: 'credit', lines: [{ productId: dal, quantityMilli: 1000 }, { productId: butter, quantityMilli: 1000 }] });
}

async function main() {
  const config = loadConfig();
  if (config.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production');
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), { logger: ['error', 'warn'] });
  const db = app.get(DbService);
  const existing = await db.db.execute<{ id: string }>(sql`select id from users where lower(email) = ${DEMO_EMAIL}`);
  if (existing.rows.length) {
    // Udhaar demo exists; add the Phase 4A demo data if it is missing (keeps older dev databases current).
    const userId = existing.rows[0]!.id;
    const [m] = await db.handle.asUser(userId, (tx) =>
      tx.execute<{ org_id: string }>(sql`select org_id from memberships where user_id = ${userId} and role = 'owner' limit 1`).then((r) => r.rows),
    );
    if (m) {
      const ctx = ownerCtx(m.org_id, userId);
      const hasSuppliers = await db.tx(ctx, (tx) => tx.execute(sql`select 1 from suppliers limit 1`));
      if (!hasSuppliers.rows.length) {
        await seedMoneyOut(app, ctx);
        console.log('Added suppliers, bills, expenses and cash data to the demo business.');
      }
      const hasProducts = await db.tx(ctx, (tx) => tx.execute(sql`select 1 from products limit 1`));
      if (!hasProducts.rows.length) {
        await seedSales(app, ctx);
        console.log('Added GST settings, products, invoices and a credit note to the demo business.');
      }
    }
    console.log(`Demo data present. Sign in as ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
    await app.close();
    return;
  }

  const auth = app.get(AuthService);
  const { userId, orgId } = await auth.register(
    { name: 'Ramesh Gupta', email: DEMO_EMAIL, password: DEMO_PASSWORD, businessName: 'Gupta General Store', city: 'Ludhiana' },
    {},
  );
  const ctx = ownerCtx(orgId, userId);
  const today = localDateInZone(new Date(), ctx.timezone);
  const d = (offset: number) => addDays(today, offset);

  const customers = app.get(CustomersService);
  const udhaar = app.get(UdhaarService);
  const payments = app.get(PaymentsService);
  const promises = app.get(PromisesService);
  const acks = app.get(AcknowledgementsService);
  const pay = (customerId: string, amountPaise: number, method: 'cash' | 'upi', paymentDate: string, externalReference?: string) =>
    payments.create(ctx, createPaymentSchema.parse({ customerId, amountPaise, method, paymentDate, externalReference }), seedKey());

  // Rahul: the PRD example, shifted to recent dates.
  const rahul = await customers.create(ctx, createCustomerSchema.parse({
    name: 'Rahul Sharma', phone: '+919876543210', customerType: 'individual', preferredLanguage: 'hi',
    contactConsent: true, openingBalancePaise: 50000, openingBalanceDate: d(-26),
  }), seedKey());
  await customers.setCreditLimits(ctx, rahul.id, { creditLimitPaise: 500000, maxOverdueDays: 30, maxOpenEntries: null });
  const r1 = await udhaar.create(ctx, createUdhaarSchema.parse({ customerId: rahul.id, amountPaise: 85000, description: 'Grocery purchase', transactionDate: d(-25), dueDate: d(-11) }), seedKey());
  await acks.staffRecord(ctx, r1.entry.id, 'Confirmed at the counter');
  await pay(rahul.id, 50000, 'cash', d(-21));
  await udhaar.create(ctx, createUdhaarSchema.parse({
    customerId: rahul.id, amountPaise: 40000, description: 'Grocery purchase', transactionDate: d(-17), dueDate: d(-3),
    items: [{ name: 'Basmati rice 5kg', quantity: '1', amountPaise: 32000 }, { name: 'Toor dal 1kg', quantity: '1', amountPaise: 8000 }],
  }), seedKey());
  await pay(rahul.id, 70000, 'upi', d(-11), 'UTR401122334455');
  await promises.create(ctx, createPromiseSchema.parse({ customerId: rahul.id, promisedAmountPaise: 55000, promisedDate: d(3) }));

  // Priya Medical: B2B with 30-day terms.
  const priya = await customers.create(ctx, createCustomerSchema.parse({
    name: 'Priya Medical Hall', phone: '+919811122233', customerType: 'business', preferredLanguage: 'en',
    contactConsent: true, openingBalancePaise: 0,
  }), seedKey());
  await customers.setCreditLimits(ctx, priya.id, { creditLimitPaise: 2500000, maxOverdueDays: 45, maxOpenEntries: 10, paymentTermsDays: 30 });
  await udhaar.create(ctx, createUdhaarSchema.parse({ customerId: priya.id, amountPaise: 1245000, description: 'Monthly supplies — invoice 1182', invoiceNumber: 'INV-1182', transactionDate: d(-40) }), seedKey());
  await udhaar.create(ctx, createUdhaarSchema.parse({ customerId: priya.id, amountPaise: 860050, description: 'Monthly supplies — invoice 1207', invoiceNumber: 'INV-1207', transactionDate: d(-9) }), seedKey());
  await pay(priya.id, 500000, 'upi', d(-5), 'UTR401199887766');

  // Sunita: small regular, fully settled.
  const sunita = await customers.create(ctx, createCustomerSchema.parse({ name: 'Sunita Devi', customerType: 'individual', preferredLanguage: 'pa', contactConsent: false, openingBalancePaise: 0 }), seedKey());
  await udhaar.create(ctx, createUdhaarSchema.parse({ customerId: sunita.id, amountPaise: 23000, description: 'Milk and bread (weekly)', transactionDate: d(-6), dueDate: d(-1) }), seedKey());
  await pay(sunita.id, 23000, 'cash', d(-1));

  // Harpreet: no phone yet, overdue, missed promise.
  const harpreet = await customers.create(ctx, createCustomerSchema.parse({ name: 'Harpreet Singh', customerType: 'individual', preferredLanguage: 'pa', contactConsent: false, openingBalancePaise: 0 }), seedKey());
  await udhaar.create(ctx, createUdhaarSchema.parse({ customerId: harpreet.id, amountPaise: 152500, description: 'Festival purchase — dry fruits', transactionDate: d(-20), dueDate: d(-10) }), seedKey());
  await promises.create(ctx, createPromiseSchema.parse({ customerId: harpreet.id, promisedAmountPaise: 100000, promisedDate: today }));

  // Today's activity.
  const anita = await customers.create(ctx, createCustomerSchema.parse({ name: 'Anita Verma', phone: '+919700011122', customerType: 'individual', preferredLanguage: 'en', contactConsent: true, openingBalancePaise: 0 }), seedKey());
  await udhaar.create(ctx, createUdhaarSchema.parse({ customerId: anita.id, amountPaise: 64000, description: 'Grocery purchase', dueDate: d(7) }), seedKey());

  await seedMoneyOut(app, ctx);
  await seedSales(app, ctx);

  console.log('Seeded demo business "Gupta General Store".');
  console.log(`Sign in: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  await app.close();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
