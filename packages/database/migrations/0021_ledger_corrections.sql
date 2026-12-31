-- Correcting money that was recorded wrongly, without ever editing history:
--   * a payment can be reversed (wrong customer, wrong amount, bounced cheque)
--   * an advance can be returned to the customer (refund)
--   * a part of the balance can be waived (settlement discount, bad debt)
--   * a supplier payment can be reversed
-- Each correction is a new dated, journalled entry. The original row stays, marked as reversed.

-- ============================================================ Columns
ALTER TABLE payments ADD COLUMN reversed_at timestamptz;--> statement-breakpoint
ALTER TABLE payments ADD COLUMN reversed_by uuid REFERENCES users(id);--> statement-breakpoint
ALTER TABLE payments ADD COLUMN reversal_reason text;--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_reversal_complete
  CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL) AND (reversed_at IS NULL) = (reversed_by IS NULL));--> statement-breakpoint
-- A discount is not money: it may settle entries but can never turn into an advance the shop owes.
ALTER TABLE payments ADD CONSTRAINT payments_waiver_applied CHECK (method <> 'waiver' OR unapplied_paise = 0);--> statement-breakpoint

ALTER TABLE supplier_payments ADD COLUMN reversed_at timestamptz;--> statement-breakpoint
ALTER TABLE supplier_payments ADD COLUMN reversed_by uuid REFERENCES users(id);--> statement-breakpoint
ALTER TABLE supplier_payments ADD COLUMN reversal_reason text;--> statement-breakpoint
ALTER TABLE supplier_payments ADD CONSTRAINT supplier_payments_reversal_complete
  CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL) AND (reversed_at IS NULL) = (reversed_by IS NULL));--> statement-breakpoint

-- 'payment_reversal' and 'refund' are debit entries: the customer owes that money again / was given it back.
ALTER TABLE credit_transactions ADD COLUMN reverses_payment_id uuid REFERENCES payments(id);--> statement-breakpoint
ALTER TABLE credit_transactions ADD COLUMN settlement_method text;--> statement-breakpoint
ALTER TABLE credit_transactions ADD CONSTRAINT credit_tx_kind
  CHECK (kind IN ('opening_balance', 'udhaar', 'reversal', 'payment_reversal', 'refund'));--> statement-breakpoint
ALTER TABLE credit_transactions ADD CONSTRAINT credit_tx_payment_reversal_link
  CHECK ((kind = 'payment_reversal') = (reverses_payment_id IS NOT NULL));--> statement-breakpoint
ALTER TABLE credit_transactions ADD CONSTRAINT credit_tx_refund_method
  CHECK ((kind = 'refund') = (settlement_method IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX credit_tx_reverses_payment_uq ON credit_transactions (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX credit_tx_money_back_idx ON credit_transactions (org_id, transaction_date) WHERE kind IN ('payment_reversal', 'refund');--> statement-breakpoint

ALTER TABLE purchases ADD COLUMN reverses_payment_id uuid REFERENCES supplier_payments(id);--> statement-breakpoint
ALTER TABLE purchases ADD CONSTRAINT purchases_kind CHECK (kind IN ('bill', 'reversal', 'payment_reversal'));--> statement-breakpoint
ALTER TABLE purchases ADD CONSTRAINT purchases_payment_reversal_link
  CHECK ((kind = 'payment_reversal') = (reverses_payment_id IS NOT NULL));--> statement-breakpoint
-- A reversed bill frees its number, so the shop can enter the same paper bill again correctly.
DROP INDEX purchases_supplier_bill_no_uq;--> statement-breakpoint
CREATE UNIQUE INDEX purchases_supplier_bill_no_uq ON purchases (org_id, supplier_id, bill_number)
  WHERE bill_number IS NOT NULL AND kind = 'bill' AND status = 'posted';--> statement-breakpoint
CREATE UNIQUE INDEX purchases_reverses_payment_uq ON purchases (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;--> statement-breakpoint

-- A reversed payment releases its bank reference, so the same UPI/UTR can be recorded for the right customer.
DROP INDEX payments_external_ref_uq;--> statement-breakpoint
CREATE UNIQUE INDEX payments_external_ref_uq ON payments (org_id, method, external_reference)
  WHERE external_reference IS NOT NULL AND reversed_at IS NULL;--> statement-breakpoint
DROP INDEX supplier_payments_external_ref_uq;--> statement-breakpoint
CREATE UNIQUE INDEX supplier_payments_external_ref_uq ON supplier_payments (org_id, method, external_reference)
  WHERE external_reference IS NOT NULL AND reversed_at IS NULL;--> statement-breakpoint

-- ============================================================ Chart of accounts
INSERT INTO financial_accounts (org_id, code, name, type)
SELECT o.id, '5200', 'Discounts and bad debts', 'expense' FROM organizations o
ON CONFLICT (org_id, code) DO NOTHING;--> statement-breakpoint

-- ============================================================ Immutability
CREATE OR REPLACE FUNCTION payments_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.customer_id, NEW.reference, NEW.amount_paise, NEW.method, NEW.payment_date, NEW.external_reference,
      NEW.recorded_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.customer_id, OLD.reference, OLD.amount_paise, OLD.method, OLD.payment_date, OLD.external_reference,
      OLD.recorded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Recorded payments are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.reversed_at IS NOT NULL
     AND (NEW.reversed_at, NEW.reversed_by, NEW.reversal_reason, NEW.unapplied_paise)
         IS DISTINCT FROM (OLD.reversed_at, OLD.reversed_by, OLD.reversal_reason, OLD.unapplied_paise) THEN
    RAISE EXCEPTION 'A reversed payment cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION supplier_payments_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.supplier_id, NEW.reference, NEW.amount_paise, NEW.method, NEW.payment_date, NEW.external_reference,
      NEW.recorded_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.supplier_id, OLD.reference, OLD.amount_paise, OLD.method, OLD.payment_date, OLD.external_reference,
      OLD.recorded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Recorded supplier payments are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.reversed_at IS NOT NULL
     AND (NEW.reversed_at, NEW.reversed_by, NEW.reversal_reason, NEW.unapplied_paise)
         IS DISTINCT FROM (OLD.reversed_at, OLD.reversed_by, OLD.reversal_reason, OLD.unapplied_paise) THEN
    RAISE EXCEPTION 'A reversed supplier payment cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION credit_tx_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.customer_id, NEW.reference, NEW.kind, NEW.amount_paise, NEW.transaction_date, NEW.due_date,
      NEW.description, NEW.invoice_number, NEW.notes, NEW.reverses_id, NEW.created_by, NEW.created_at, NEW.credit_override,
      NEW.reverses_payment_id, NEW.settlement_method)
     IS DISTINCT FROM
     (OLD.org_id, OLD.customer_id, OLD.reference, OLD.kind, OLD.amount_paise, OLD.transaction_date, OLD.due_date,
      OLD.description, OLD.invoice_number, OLD.notes, OLD.reverses_id, OLD.created_by, OLD.created_at, OLD.credit_override,
      OLD.reverses_payment_id, OLD.settlement_method) THEN
    RAISE EXCEPTION 'Posted credit transactions are immutable; record a correction instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A reversed entry cannot be reinstated' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION purchases_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.supplier_id, NEW.reference, NEW.kind, NEW.bill_number, NEW.bill_date, NEW.due_date, NEW.amount_paise,
      NEW.description, NEW.notes, NEW.reverses_id, NEW.reverses_payment_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.supplier_id, OLD.reference, OLD.kind, OLD.bill_number, OLD.bill_date, OLD.due_date, OLD.amount_paise,
      OLD.description, OLD.notes, OLD.reverses_id, OLD.reverses_payment_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Posted bills are immutable; record a reversal instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A reversed bill cannot be reinstated' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint

-- ============================================================ Deferred integrity (evaluated at COMMIT)
-- What a payment may settle: posted udhaar and opening entries, a refund, or (only its own) payment reversal.
CREATE OR REPLACE FUNCTION allocation_targets_valid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tx record; pay_customer uuid; active_total bigint;
BEGIN
  SELECT id, customer_id, kind, status, amount_paise, reverses_payment_id INTO tx FROM credit_transactions WHERE id = NEW.credit_transaction_id;
  SELECT customer_id INTO pay_customer FROM payments WHERE id = NEW.payment_id;
  IF tx.customer_id <> pay_customer THEN
    RAISE EXCEPTION 'Allocation customer mismatch' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voided_at IS NULL AND (tx.kind = 'reversal' OR tx.status <> 'posted') THEN
    RAISE EXCEPTION 'Payments can only be allocated to posted udhaar entries' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voided_at IS NULL AND tx.kind = 'payment_reversal' AND tx.reverses_payment_id <> NEW.payment_id THEN
    RAISE EXCEPTION 'A payment reversal can only be settled by the payment it reverses' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(amount_paise), 0) INTO active_total
    FROM payment_allocations WHERE credit_transaction_id = NEW.credit_transaction_id AND voided_at IS NULL;
  IF active_total > tx.amount_paise THEN
    RAISE EXCEPTION 'Entry % is over-allocated (% > %)', tx.id, active_total, tx.amount_paise USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION reversal_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE orig record; active bigint;
BEGIN
  SELECT COALESCE(SUM(amount_paise), 0) INTO active FROM payment_allocations
    WHERE credit_transaction_id = NEW.id AND voided_at IS NULL;
  IF NEW.kind = 'reversal' THEN
    SELECT amount_paise, status, customer_id, kind INTO orig FROM credit_transactions WHERE id = NEW.reverses_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.status <> 'reversed' OR orig.customer_id <> NEW.customer_id
       OR orig.kind IN ('reversal', 'payment_reversal') THEN
      RAISE EXCEPTION 'Reversal % does not match its original entry', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.kind = 'payment_reversal' THEN
    SELECT amount_paise, customer_id, reversed_at INTO orig FROM payments WHERE id = NEW.reverses_payment_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.customer_id <> NEW.customer_id OR orig.reversed_at IS NULL
       OR NEW.status <> 'posted' OR active <> NEW.amount_paise THEN
      RAISE EXCEPTION 'Payment reversal % does not match its payment', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.kind = 'refund' AND NEW.status = 'posted' AND active <> NEW.amount_paise THEN
    -- Only money the customer has in advance can be returned.
    RAISE EXCEPTION 'Refund % is larger than the advance held', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'reversed' AND active <> 0 THEN
    RAISE EXCEPTION 'Reversed entry % still has active allocations', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint

-- A payment marked reversed must have its reversal entry (and so its journal) in the same transaction.
CREATE OR REPLACE FUNCTION payment_reconciles_from_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM payment_fully_accounted(NEW.id);
  IF NEW.reversed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM credit_transactions WHERE reverses_payment_id = NEW.id) THEN
    RAISE EXCEPTION 'Payment % is marked reversed without a reversal entry', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION supplier_allocation_targets_valid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bill record; pay_supplier uuid; active_total bigint;
BEGIN
  SELECT id, supplier_id, kind, status, amount_paise, reverses_payment_id INTO bill FROM purchases WHERE id = NEW.purchase_id;
  SELECT supplier_id INTO pay_supplier FROM supplier_payments WHERE id = NEW.payment_id;
  IF bill.supplier_id <> pay_supplier THEN
    RAISE EXCEPTION 'Allocation supplier mismatch' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voided_at IS NULL AND (bill.kind = 'reversal' OR bill.status <> 'posted') THEN
    RAISE EXCEPTION 'Supplier payments can only be allocated to posted bills' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voided_at IS NULL AND bill.kind = 'payment_reversal' AND bill.reverses_payment_id <> NEW.payment_id THEN
    RAISE EXCEPTION 'A payment reversal can only be settled by the payment it reverses' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(amount_paise), 0) INTO active_total
    FROM supplier_payment_allocations WHERE purchase_id = NEW.purchase_id AND voided_at IS NULL;
  IF active_total > bill.amount_paise THEN
    RAISE EXCEPTION 'Bill % is over-allocated (% > %)', bill.id, active_total, bill.amount_paise USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION purchase_reversal_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE orig record; active bigint;
BEGIN
  SELECT COALESCE(SUM(amount_paise), 0) INTO active FROM supplier_payment_allocations
    WHERE purchase_id = NEW.id AND voided_at IS NULL;
  IF NEW.kind = 'reversal' THEN
    SELECT amount_paise, status, supplier_id, kind INTO orig FROM purchases WHERE id = NEW.reverses_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.status <> 'reversed' OR orig.supplier_id <> NEW.supplier_id OR orig.kind <> 'bill' THEN
      RAISE EXCEPTION 'Bill reversal % does not match its original', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.kind = 'payment_reversal' THEN
    SELECT amount_paise, supplier_id, reversed_at INTO orig FROM supplier_payments WHERE id = NEW.reverses_payment_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.supplier_id <> NEW.supplier_id OR orig.reversed_at IS NULL
       OR NEW.status <> 'posted' OR active <> NEW.amount_paise THEN
      RAISE EXCEPTION 'Supplier payment reversal % does not match its payment', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'reversed' AND active <> 0 THEN
    RAISE EXCEPTION 'Reversed bill % still has active allocations', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION supplier_payment_reconciles_from_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM supplier_payment_fully_accounted(NEW.id);
  IF NEW.reversed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchases WHERE reverses_payment_id = NEW.id) THEN
    RAISE EXCEPTION 'Supplier payment % is marked reversed without a reversal entry', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint

-- ============================================================ Money actually received
-- One definition of "collected" for every report: cash-type payments, less reversals and refunds, each on the
-- day it happened. Credit notes and discounts are settlements, not money, so they never appear here.
-- security_invoker: the reader's own row-level security applies.
CREATE VIEW customer_collections WITH (security_invoker = true) AS
  SELECT p.org_id, p.customer_id, 'payment'::text AS entry, p.id AS source_id, p.reference, p.method,
         p.payment_date AS collected_on, p.amount_paise, p.created_at
    FROM payments p
   WHERE p.verification_status = 'verified' AND p.method NOT IN ('credit_note', 'waiver')
  UNION ALL
  SELECT ct.org_id, ct.customer_id, 'payment_reversal', ct.id, ct.reference, p.method,
         ct.transaction_date, -ct.amount_paise, ct.created_at
    FROM credit_transactions ct JOIN payments p ON p.id = ct.reverses_payment_id
   WHERE ct.kind = 'payment_reversal' AND p.method NOT IN ('credit_note', 'waiver')
  UNION ALL
  SELECT ct.org_id, ct.customer_id, 'refund', ct.id, ct.reference, ct.settlement_method,
         ct.transaction_date, -ct.amount_paise, ct.created_at
    FROM credit_transactions ct
   WHERE ct.kind = 'refund'
  UNION ALL
  SELECT r.org_id, r.customer_id, 'refund_reversal', r.id, r.reference, o.settlement_method,
         r.transaction_date, r.amount_paise, r.created_at
    FROM credit_transactions r JOIN credit_transactions o ON o.id = r.reverses_id
   WHERE r.kind = 'reversal' AND o.kind = 'refund';--> statement-breakpoint
GRANT SELECT ON customer_collections TO flowledger_app;--> statement-breakpoint
REVOKE INSERT, UPDATE ON customer_collections FROM flowledger_app;
