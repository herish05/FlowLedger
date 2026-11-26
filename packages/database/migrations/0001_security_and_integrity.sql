-- FlowLedger: row-level security, immutability and financial integrity.
-- This migration is hand-written; it complements the generated 0000_init.sql.

-- ============================================================ Runtime role
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flowledger_app') THEN
    -- Operators must set LOGIN + password out of band; never stored in migrations.
    CREATE ROLE flowledger_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO flowledger_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO flowledger_app;
-- Deletion is only allowed where records are genuinely ephemeral.
GRANT DELETE ON idempotency_records, sessions TO flowledger_app;

-- ============================================================ Tenant context helpers
CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- ============================================================ Row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'branches', 'customers', 'credit_transactions', 'credit_transaction_items', 'credit_acknowledgements',
    'customer_disputes', 'dispute_messages', 'payment_promises', 'payments', 'payment_allocations',
    'financial_accounts', 'journal_entries', 'journal_lines', 'reference_counters', 'notification_logs',
    'audit_logs', 'idempotency_records', 'domain_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org())', t);
  END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY org_member_read ON organizations FOR SELECT
  USING (id = app_current_org() OR id IN (SELECT org_id FROM memberships WHERE user_id = app_current_user() AND status = 'active'));
CREATE POLICY org_write ON organizations FOR INSERT WITH CHECK (id = app_current_org());
CREATE POLICY org_update ON organizations FOR UPDATE USING (id = app_current_org()) WITH CHECK (id = app_current_org());

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_read ON memberships FOR SELECT
  USING (org_id = app_current_org() OR user_id = app_current_user());
CREATE POLICY membership_insert ON memberships FOR INSERT WITH CHECK (org_id = app_current_org());
CREATE POLICY membership_update ON memberships FOR UPDATE USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());

ALTER TABLE notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY template_read ON notification_templates FOR SELECT USING (org_id IS NULL OR org_id = app_current_org());
CREATE POLICY template_write ON notification_templates FOR INSERT WITH CHECK (org_id = app_current_org());
CREATE POLICY template_update ON notification_templates FOR UPDATE USING (org_id = app_current_org());

-- users and sessions are global identity tables (no financial data) and are not tenant-scoped.

-- ============================================================ Narrow cross-tenant lookups (SECURITY DEFINER)
-- Resolve the organization for a public acknowledgement token (hash only). Returns nothing for unknown tokens.
CREATE OR REPLACE FUNCTION ack_token_lookup(p_token_hash text)
  RETURNS TABLE (org_id uuid, ack_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT a.org_id, a.id FROM credit_acknowledgements a WHERE a.token_hash = p_token_hash LIMIT 1
  $$;

-- Organizations the background worker should process.
CREATE OR REPLACE FUNCTION worker_active_orgs()
  RETURNS TABLE (org_id uuid, timezone text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT o.id, o.timezone FROM organizations o WHERE o.status = 'active'
  $$;

REVOKE ALL ON FUNCTION ack_token_lookup(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION worker_active_orgs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ack_token_lookup(text), worker_active_orgs(), app_current_org(), app_current_user() TO flowledger_app;

-- ============================================================ Immutability of posted records
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Deleting % records is not allowed; post a reversal or adjustment instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE OR REPLACE FUNCTION forbid_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records are immutable', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_transactions', 'credit_transaction_items', 'payments', 'payment_allocations',
                           'journal_entries', 'journal_lines', 'audit_logs', 'dispute_messages'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_delete()', t || '_no_delete', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['credit_transaction_items', 'journal_entries', 'journal_lines', 'audit_logs', 'dispute_messages'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_update()', t || '_no_update', t);
  END LOOP;
END $$;

-- credit_transactions: financial facts are frozen; only lifecycle columns may change.
CREATE OR REPLACE FUNCTION credit_tx_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.customer_id, NEW.reference, NEW.kind, NEW.amount_paise, NEW.transaction_date, NEW.due_date,
      NEW.description, NEW.invoice_number, NEW.notes, NEW.reverses_id, NEW.created_by, NEW.created_at, NEW.credit_override)
     IS DISTINCT FROM
     (OLD.org_id, OLD.customer_id, OLD.reference, OLD.kind, OLD.amount_paise, OLD.transaction_date, OLD.due_date,
      OLD.description, OLD.invoice_number, OLD.notes, OLD.reverses_id, OLD.created_by, OLD.created_at, OLD.credit_override) THEN
    RAISE EXCEPTION 'Posted credit transactions are immutable; record a correction instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A reversed entry cannot be reinstated' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'Journal link cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credit_tx_guard_update BEFORE UPDATE ON credit_transactions
  FOR EACH ROW EXECUTE FUNCTION credit_tx_guard_update();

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
  RETURN NEW;
END $$;
CREATE TRIGGER payments_guard_update BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_guard_update();

-- Allocations may only be voided (once), never edited.
CREATE OR REPLACE FUNCTION allocations_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL
     OR NEW.voided_at IS NULL
     OR (NEW.org_id, NEW.payment_id, NEW.credit_transaction_id, NEW.amount_paise, NEW.created_at)
        IS DISTINCT FROM (OLD.org_id, OLD.payment_id, OLD.credit_transaction_id, OLD.amount_paise, OLD.created_at) THEN
    RAISE EXCEPTION 'Allocations can only be voided, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER allocations_guard_update BEFORE UPDATE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION allocations_guard_update();

-- ============================================================ Deferred integrity checks (evaluated at COMMIT)
-- 1. Every journal entry balances and has at least two lines.
CREATE OR REPLACE FUNCTION journal_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint; n int;
BEGIN
  SELECT COALESCE(SUM(debit_paise), 0), COALESCE(SUM(credit_paise), 0), COUNT(*)
    INTO d, c, n FROM journal_lines WHERE journal_entry_id = NEW.journal_entry_id;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'Journal entry % is unbalanced (debits %, credits %, lines %)', NEW.journal_entry_id, d, c, n
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entry_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_entry_balanced();

-- 2. Allocations never exceed an entry's amount; they only target posted debit entries of the same customer.
CREATE OR REPLACE FUNCTION allocation_targets_valid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tx record; pay_customer uuid; active_total bigint;
BEGIN
  SELECT id, customer_id, kind, status, amount_paise INTO tx FROM credit_transactions WHERE id = NEW.credit_transaction_id;
  SELECT customer_id INTO pay_customer FROM payments WHERE id = NEW.payment_id;
  IF tx.customer_id <> pay_customer THEN
    RAISE EXCEPTION 'Allocation customer mismatch' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voided_at IS NULL AND (tx.kind NOT IN ('udhaar', 'opening_balance') OR tx.status <> 'posted') THEN
    RAISE EXCEPTION 'Payments can only be allocated to posted udhaar entries' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(amount_paise), 0) INTO active_total
    FROM payment_allocations WHERE credit_transaction_id = NEW.credit_transaction_id AND voided_at IS NULL;
  IF active_total > tx.amount_paise THEN
    RAISE EXCEPTION 'Entry % is over-allocated (% > %)', tx.id, active_total, tx.amount_paise USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER allocation_targets_valid AFTER INSERT OR UPDATE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION allocation_targets_valid();

-- 3. For every payment: active allocations + unapplied = amount.
CREATE OR REPLACE FUNCTION payment_fully_accounted(p_payment_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE amt bigint; unapplied bigint; allocated bigint;
BEGIN
  SELECT amount_paise, unapplied_paise INTO amt, unapplied FROM payments WHERE id = p_payment_id;
  SELECT COALESCE(SUM(amount_paise), 0) INTO allocated
    FROM payment_allocations WHERE payment_id = p_payment_id AND voided_at IS NULL;
  IF allocated + unapplied <> amt THEN
    RAISE EXCEPTION 'Payment % does not reconcile (allocated % + unapplied % <> amount %)', p_payment_id, allocated, unapplied, amt
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION payment_reconciles_from_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM payment_fully_accounted(NEW.id); RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER payment_reconciles AFTER INSERT OR UPDATE ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_reconciles_from_payment();

CREATE OR REPLACE FUNCTION payment_reconciles_from_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM payment_fully_accounted(NEW.payment_id); RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER allocation_payment_reconciles AFTER INSERT OR UPDATE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_reconciles_from_allocation();

-- 4. A reversed entry has no active allocations, and a reversal amount equals the original.
CREATE OR REPLACE FUNCTION reversal_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE orig record; active bigint;
BEGIN
  IF NEW.kind = 'reversal' THEN
    SELECT amount_paise, status, customer_id INTO orig FROM credit_transactions WHERE id = NEW.reverses_id;
    IF orig.amount_paise <> NEW.amount_paise OR orig.status <> 'reversed' OR orig.customer_id <> NEW.customer_id THEN
      RAISE EXCEPTION 'Reversal % does not match its original entry', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'reversed' THEN
    SELECT COALESCE(SUM(amount_paise), 0) INTO active FROM payment_allocations
      WHERE credit_transaction_id = NEW.id AND voided_at IS NULL;
    IF active <> 0 THEN
      RAISE EXCEPTION 'Reversed entry % still has active allocations', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER reversal_consistent AFTER INSERT OR UPDATE ON credit_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reversal_consistent();

-- Future tables created by the owner are accessible to the app role (minus DELETE).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO flowledger_app;
