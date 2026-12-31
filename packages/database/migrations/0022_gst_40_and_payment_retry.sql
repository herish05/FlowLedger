ALTER TABLE "products" DROP CONSTRAINT "products_gst_rate";--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_gst_rate" CHECK ("products"."gst_rate_bp" in (0, 25, 300, 500, 1200, 1800, 2800, 4000));--> statement-breakpoint
-- A settled intent never changes again. A failed one may still be paid: customers retry the same order.
CREATE OR REPLACE FUNCTION payment_intents_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'created' AND NOT (OLD.status = 'failed' AND NEW.status = 'paid') THEN
    RAISE EXCEPTION 'Payment intent is final' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.org_id, NEW.customer_id, NEW.amount_paise, NEW.provider, NEW.provider_order_id, NEW.created_at)
     IS DISTINCT FROM (OLD.org_id, OLD.customer_id, OLD.amount_paise, OLD.provider, OLD.provider_order_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Payment intents are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
