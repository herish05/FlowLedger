-- FlowLedger ledger integrity check. Returns one row per violation; an empty result means healthy.
-- Run as the owner role (bypasses RLS) against any FlowLedger database.

-- 1. Every journal entry balances.
select 'unbalanced_journal' as problem, je.id::text as ref, sum(jl.debit_paise) - sum(jl.credit_paise) as diff
from journal_entries je join journal_lines jl on jl.journal_entry_id = je.id
group by je.id having sum(jl.debit_paise) <> sum(jl.credit_paise)

union all
-- 2. AR control account equals the udhaar sub-ledger balance for every customer.
select 'ar_mismatch', c.id::text,
  coalesce((select sum(jl.debit_paise - jl.credit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
            where fa.code = '1100' and jl.customer_id = c.id), 0)
  - (coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
     - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0))
from customers c
where coalesce((select sum(jl.debit_paise - jl.credit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
                where fa.code = '1100' and jl.customer_id = c.id), 0)
   <> (coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
       - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0))

union all
-- 3. Payments reconcile: active allocations + unapplied = amount.
select 'payment_unreconciled', p.id::text,
  p.amount_paise - p.unapplied_paise - coalesce((select sum(amount_paise) from payment_allocations where payment_id = p.id and voided_at is null), 0)
from payments p
where p.amount_paise <> p.unapplied_paise + coalesce((select sum(amount_paise) from payment_allocations where payment_id = p.id and voided_at is null), 0)

union all
-- 4. No entry is over-allocated.
select 'over_allocated', ct.id::text, sum(pa.amount_paise) - ct.amount_paise
from credit_transactions ct join payment_allocations pa on pa.credit_transaction_id = ct.id and pa.voided_at is null
group by ct.id, ct.amount_paise having sum(pa.amount_paise) > ct.amount_paise

union all
-- 5. Posted financial records all have a journal entry.
select 'missing_journal', id::text, amount_paise from credit_transactions where journal_entry_id is null
union all
select 'missing_journal', id::text, amount_paise from payments where journal_entry_id is null

union all
-- 6. AP control account equals the supplier sub-ledger (bills - reversals - payments) for every supplier.
select 'ap_mismatch', s.id::text,
  coalesce((select sum(jl.credit_paise - jl.debit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
            where fa.code = '2000' and jl.supplier_id = s.id), 0)
  - (coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from purchases where supplier_id = s.id), 0)
     - coalesce((select sum(amount_paise) from supplier_payments where supplier_id = s.id), 0))
from suppliers s
where coalesce((select sum(jl.credit_paise - jl.debit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
                where fa.code = '2000' and jl.supplier_id = s.id), 0)
   <> (coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from purchases where supplier_id = s.id), 0)
       - coalesce((select sum(amount_paise) from supplier_payments where supplier_id = s.id), 0))

union all
-- 7. Supplier payments reconcile and bills are never over-allocated.
select 'supplier_payment_unreconciled', p.id::text,
  p.amount_paise - p.unapplied_paise - coalesce((select sum(amount_paise) from supplier_payment_allocations where payment_id = p.id and voided_at is null), 0)
from supplier_payments p
where p.amount_paise <> p.unapplied_paise + coalesce((select sum(amount_paise) from supplier_payment_allocations where payment_id = p.id and voided_at is null), 0)
union all
select 'bill_over_allocated', b.id::text, sum(a.amount_paise) - b.amount_paise
from purchases b join supplier_payment_allocations a on a.purchase_id = b.id and a.voided_at is null
group by b.id, b.amount_paise having sum(a.amount_paise) > b.amount_paise

union all
-- 8. Expense account equals net posted expenses.
select 'expense_mismatch', o.id::text,
  coalesce((select sum(jl.debit_paise - jl.credit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
            where fa.code = '5000' and jl.org_id = o.id), 0)
  - coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from expenses where org_id = o.id), 0)
from organizations o
where coalesce((select sum(jl.debit_paise - jl.credit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
                where fa.code = '5000' and jl.org_id = o.id), 0)
   <> coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from expenses where org_id = o.id), 0)

union all
-- 9. Every posted payable/expense row has a journal entry.
select 'missing_journal', id::text, amount_paise from purchases where journal_entry_id is null
union all
select 'missing_journal', id::text, amount_paise from supplier_payments where journal_entry_id is null
union all
select 'missing_journal', id::text, amount_paise from expenses where journal_entry_id is null

union all
-- 10. GST output payable equals tax on invoices minus tax on credit notes.
select 'gst_output_mismatch', o.id::text,
  coalesce((select sum(jl.credit_paise - jl.debit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
            where fa.code = '2100' and jl.org_id = o.id), 0)
  - (coalesce((select sum(cgst_paise + sgst_paise + igst_paise) from sales where org_id = o.id), 0)
     - coalesce((select sum(cgst_paise + sgst_paise + igst_paise) from credit_notes where org_id = o.id), 0))
from organizations o
where coalesce((select sum(jl.credit_paise - jl.debit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
                where fa.code = '2100' and jl.org_id = o.id), 0)
   <> (coalesce((select sum(cgst_paise + sgst_paise + igst_paise) from sales where org_id = o.id), 0)
       - coalesce((select sum(cgst_paise + sgst_paise + igst_paise) from credit_notes where org_id = o.id), 0))

union all
-- 11. Every invoice and credit note is posted, and a credit sale's udhaar entry is for the invoice total.
select 'missing_journal', id::text, total_paise from sales where journal_entry_id is null
union all
select 'missing_journal', id::text, total_paise from credit_notes where journal_entry_id is null
union all
select 'credit_sale_mismatch', s.id::text, s.total_paise - ct.amount_paise
from sales s join credit_transactions ct on ct.id = s.credit_transaction_id
where ct.amount_paise <> s.total_paise or ct.customer_id <> s.customer_id
union all
-- 12. Credit notes never exceed their invoice.
select 'credit_notes_exceed_invoice', s.id::text, sum(cn.total_paise) - s.total_paise
from sales s join credit_notes cn on cn.sale_id = s.id
group by s.id, s.total_paise having sum(cn.total_paise) > s.total_paise

union all
-- 13. An undone payment has exactly one reversal entry of the same amount, and settles nothing else.
select 'payment_reversal_mismatch', p.id::text, p.amount_paise
from payments p
where (p.reversed_at is not null) <> exists (
  select 1 from credit_transactions ct where ct.reverses_payment_id = p.id and ct.amount_paise = p.amount_paise and ct.customer_id = p.customer_id)
union all
select 'supplier_payment_reversal_mismatch', p.id::text, p.amount_paise
from supplier_payments p
where (p.reversed_at is not null) <> exists (
  select 1 from purchases b where b.reverses_payment_id = p.id and b.amount_paise = p.amount_paise and b.supplier_id = p.supplier_id)
union all
-- 14. The discount account equals discounts still standing.
select 'discount_mismatch', o.id::text,
  coalesce((select sum(jl.debit_paise - jl.credit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
            where fa.code = '5200' and jl.org_id = o.id), 0)
  - coalesce((select sum(amount_paise) from payments where org_id = o.id and method = 'waiver' and reversed_at is null), 0)
from organizations o
where coalesce((select sum(jl.debit_paise - jl.credit_paise) from journal_lines jl join financial_accounts fa on fa.id = jl.account_id
                where fa.code = '5200' and jl.org_id = o.id), 0)
   <> coalesce((select sum(amount_paise) from payments where org_id = o.id and method = 'waiver' and reversed_at is null), 0);
