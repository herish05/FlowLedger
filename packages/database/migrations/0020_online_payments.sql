CREATE TABLE "payment_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE restrict,
	"customer_id" uuid NOT NULL REFERENCES "customers"("id"),
	"amount_paise" bigint NOT NULL,
	"provider" text NOT NULL,
	"provider_order_id" text NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"provider_payment_id" text,
	"payment_id" uuid REFERENCES "payments"("id"),
	"failure_reason" text,
	"portal_user_id" uuid REFERENCES "portal_users"("id"),
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "payment_intents_amount_positive" CHECK ("amount_paise" > 0),
	CONSTRAINT "payment_intents_paid_has_payment" CHECK (("status" = 'paid') = ("payment_id" is not null)),
	CONSTRAINT "payment_intents_status_valid" CHECK ("status" in ('created', 'paid', 'failed', 'expired'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "payment_intents_provider_order_uq" ON "payment_intents" USING btree ("provider","provider_order_id");--> statement-breakpoint
CREATE INDEX "payment_intents_customer_idx" ON "payment_intents" USING btree ("org_id","customer_id","created_at");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON payment_intents TO flowledger_app;--> statement-breakpoint
ALTER TABLE payment_intents ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE payment_intents FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON payment_intents USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE TRIGGER payment_intents_no_delete BEFORE DELETE ON payment_intents FOR EACH ROW EXECUTE FUNCTION forbid_delete();--> statement-breakpoint
-- A settled intent never changes again.
CREATE OR REPLACE FUNCTION payment_intents_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'created' THEN RAISE EXCEPTION 'Payment intent is final' USING ERRCODE = 'restrict_violation'; END IF;
  IF (NEW.org_id, NEW.customer_id, NEW.amount_paise, NEW.provider, NEW.provider_order_id, NEW.created_at)
     IS DISTINCT FROM (OLD.org_id, OLD.customer_id, OLD.amount_paise, OLD.provider, OLD.provider_order_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Payment intents are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER payment_intents_guard_update BEFORE UPDATE ON payment_intents FOR EACH ROW EXECUTE FUNCTION payment_intents_guard_update();--> statement-breakpoint
-- Gateway webhooks arrive without a tenant: resolve the intent from the provider's order id (ids only).
CREATE OR REPLACE FUNCTION payment_intent_lookup(p_provider text, p_order_id text)
  RETURNS TABLE (org_id uuid, intent_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT org_id, id FROM payment_intents WHERE provider = p_provider AND provider_order_id = p_order_id LIMIT 1
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION payment_intent_lookup(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION payment_intent_lookup(text, text) TO flowledger_app;--> statement-breakpoint
-- System account for gateway-confirmed payments: disabled, unusable password hash, never a member.
INSERT INTO users (id, email, name, password_hash, status)
VALUES ('00000000-0000-0000-0000-000000000001', 'system@flowledger.internal', 'FlowLedger (online payment)', '!', 'disabled')
ON CONFLICT (id) DO NOTHING;
