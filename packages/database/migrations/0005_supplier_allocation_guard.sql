-- Fix: 0004 attached the receivable-side guard (which references credit_transaction_id) to supplier allocations.
DROP TRIGGER supplier_alloc_guard_update ON supplier_payment_allocations;

CREATE OR REPLACE FUNCTION supplier_allocations_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL
     OR NEW.voided_at IS NULL
     OR (NEW.org_id, NEW.payment_id, NEW.purchase_id, NEW.amount_paise, NEW.created_at)
        IS DISTINCT FROM (OLD.org_id, OLD.payment_id, OLD.purchase_id, OLD.amount_paise, OLD.created_at) THEN
    RAISE EXCEPTION 'Supplier allocations can only be voided, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER supplier_alloc_guard_update BEFORE UPDATE ON supplier_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION supplier_allocations_guard_update();
