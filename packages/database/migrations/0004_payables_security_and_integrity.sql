-- Phase 4A: RLS, immutability and integrity for suppliers, payables, expenses and opening cash.
-- Mirrors 0001 for the receivable side.

GRANT SELECT, INSERT, UPDATE ON suppliers, purchases, purchase_items, supplier_payments, supplier_payment_allocations,
  recurring_expenses, expenses, cash_opening_balances TO flowledger_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'purchases', 'purchase_items', 'supplier_payments', 'supplier_payment_allocations',
                           'recurring_expenses', 'expenses', 'cash_opening_balances'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['purchases', 'purchase_items', 'supplier_payments', 'supplier_payment_allocations', 'expenses',
                           'cash_opening_balances'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_delete()', t || '_no_delete', t);
  END LOOP;
END $$;

CREATE TRIGGER purchase_items_no_update BEFORE UPDATE ON purchase_items FOR EACH ROW EXECUTE FUNCTION forbid_update();

-- New system accounts for organizations created before this migration.
INSERT INTO financial_accounts (org_id, code, name, type)
SELECT o.id, a.code, a.name, a.type
FROM organizations o
CROSS JOIN (VALUES ('2000', 'Accounts payable (suppliers)', 'liability'),
                   ('5000', 'Operating expenses', 'expense'),
                   ('5100', 'Purchases', 'expense')) AS a(code, name, type)
ON CONFLICT (org_id, code) DO NOTHING;

-- ============================================================ Immutability of posted records
CREATE OR REPLACE FUNCTION purchases_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.supplier_id, NEW.reference, NEW.kind, NEW.bill_number, NEW.bill_date, NEW.due_date, NEW.amount_paise,
      NEW.description, NEW.notes, NEW.reverses_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.supplier_id, OLD.reference, OLD.kind, OLD.bill_number, OLD.bill_date, OLD.due_date, OLD.amount_paise,
      OLD.description, OLD.notes, OLD.reverses_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Posted bills are immutable; record a reversal instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A reversed bill cannot be reinstated' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchases_guard_update BEFORE UPDATE ON purchases FOR EACH ROW EXECUTE FUNCTION purchases_guard_update();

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
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payments_guard_update BEFORE UPDATE ON supplier_payments
  FOR EACH ROW EXECUTE FUNCTION supplier_payments_guard_update();

CREATE TRIGGER supplier_alloc_guard_update BEFORE UPDATE ON supplier_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION allocations_guard_update();

CREATE OR REPLACE FUNCTION expenses_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.reference, NEW.kind, NEW.expense_date, NEW.category, NEW.amount_paise, NEW.method, NEW.payee,
      NEW.description, NEW.notes, NEW.reverses_id, NEW.recurring_expense_id, NEW.recurring_period, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.reference, OLD.kind, OLD.expense_date, OLD.category, OLD.amount_paise, OLD.method, OLD.payee,
      OLD.description, OLD.notes, OLD.reverses_id, OLD.recurring_expense_id, OLD.recurring_period, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Posted expenses are immutable; record a reversal instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A reversed expense cannot be reinstated' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expenses_guard_update BEFORE UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION expenses_guard_update();

-- Opening balances: only the supersede marker may change.
CREATE OR REPLACE FUNCTION cash_opening_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.as_of_date, NEW.cash_paise, NEW.bank_paise, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.org_id, OLD.as_of_date, OLD.cash_paise, OLD.bank_paise, OLD.created_by, OLD.created_at)
     OR OLD.superseded_at IS NOT NULL
     OR (OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id) THEN
    RAISE EXCEPTION 'Opening balances are immutable; set a new one instead' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_opening_guard_update BEFORE UPDATE ON cash_opening_balances
  FOR EACH ROW EXECUTE FUNCTION cash_opening_guard_update();

-- ============================================================ Deferred integrity checks
CREATE OR REPLACE FUNCTION supplier_allocation_targets_valid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bill record; pay_supplier uuid; active_total bigint;
BEGIN
  SELECT id, supplier_id, kind, status, amount_paise INTO bill FROM purchases WHERE id = NEW.purchase_id;
  SELECT supplier_id INTO pay_supplier FROM supplier_payments WHERE id = NEW.payment_id;
  IF bill.supplier_id <> pay_supplier THEN
    RAISE EXCEPTION 'Allocation supplier mismatch' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voided_at IS NULL AND (bill.kind <> 'bill' OR bill.status <> 'posted') THEN
    RAISE EXCEPTION 'Supplier payments can only be allocated to posted bills' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(amount_paise), 0) INTO active_total
    FROM supplier_payment_allocations WHERE purchase_id = NEW.purchase_id AND voided_at IS NULL;
  IF active_total > bill.amount_paise THEN
    RAISE EXCEPTION 'Bill % is over-allocated (% > %)', bill.id, active_total, bill.amount_paise USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER supplier_allocation_targets_valid AFTER INSERT OR UPDATE ON supplier_payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_allocation_targets_valid();

CREATE OR REPLACE FUNCTION supplier_payment_fully_accounted(p_payment_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE amt bigint; unapplied bigint; allocated bigint;
BEGIN
  SELECT amount_paise, unapplied_paise INTO amt, unapplied FROM supplier_payments WHERE id = p_payment_id;
  SELECT COALESCE(SUM(amount_paise), 0) INTO allocated
    FROM supplier_payment_allocations WHERE payment_id = p_payment_id AND voided_at IS NULL;
  IF allocated + unapplied <> amt THEN
    RAISE EXCEPTION 'Supplier payment % does not reconcile (allocated % + unapplied % <> amount %)', p_payment_id, allocated, unapplied, amt
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION supplier_payment_reconciles_from_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM supplier_payment_fully_accounted(NEW.id); RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER supplier_payment_reconciles AFTER INSERT OR UPDATE ON supplier_payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_payment_reconciles_from_payment();

CREATE OR REPLACE FUNCTION supplier_payment_reconciles_from_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM supplier_payment_fully_accounted(NEW.payment_id); RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER supplier_allocation_payment_reconciles AFTER INSERT OR UPDATE ON supplier_payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_payment_reconciles_from_allocation();

CREATE OR REPLACE FUNCTION purchase_reversal_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE orig record; active bigint;
BEGIN
  IF NEW.kind = 'reversal' THEN
    SELECT amount_paise, status, supplier_id INTO orig FROM purchases WHERE id = NEW.reverses_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.status <> 'reversed' OR orig.supplier_id <> NEW.supplier_id THEN
      RAISE EXCEPTION 'Bill reversal % does not match its original', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'reversed' THEN
    SELECT COALESCE(SUM(amount_paise), 0) INTO active FROM supplier_payment_allocations
      WHERE purchase_id = NEW.id AND voided_at IS NULL;
    IF active <> 0 THEN
      RAISE EXCEPTION 'Reversed bill % still has active allocations', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_reversal_consistent AFTER INSERT OR UPDATE ON purchases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchase_reversal_consistent();

CREATE OR REPLACE FUNCTION expense_reversal_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE orig record;
BEGIN
  IF NEW.kind = 'reversal' THEN
    SELECT amount_paise, status INTO orig FROM expenses WHERE id = NEW.reverses_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.status <> 'reversed' THEN
      RAISE EXCEPTION 'Expense reversal % does not match its original', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER expense_reversal_consistent AFTER INSERT ON expenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expense_reversal_consistent();
