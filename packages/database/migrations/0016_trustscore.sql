CREATE TABLE "trust_score_methodology_versions" (
	"version" text PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"params" jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trust_profile_access_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"share_id" uuid NOT NULL,
	"via" text NOT NULL,
	"accessor_org_id" uuid,
	"accessor_user_id" uuid,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trust_profile_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"portal_user_id" uuid NOT NULL,
	"recipient_org_id" uuid,
	"token_hash" text,
	"scope" text DEFAULT 'summary' NOT NULL,
	"consent_text" text NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "trust_shares_target" CHECK (("trust_profile_shares"."recipient_org_id" is not null) <> ("trust_profile_shares"."token_hash" is not null))
);
--> statement-breakpoint
CREATE TABLE "trust_score_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"methodology_version" text NOT NULL,
	"score" integer,
	"band" text,
	"insufficient_reason" text,
	"metrics" jsonb NOT NULL,
	"factors" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "trust_score_range" CHECK ("trust_score_snapshots"."score" is null or "trust_score_snapshots"."score" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "trust_grace_days" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "trust_share_code" text;--> statement-breakpoint
ALTER TABLE "trust_profile_access_logs" ADD CONSTRAINT "trust_profile_access_logs_share_id_trust_profile_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."trust_profile_shares"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_profile_access_logs" ADD CONSTRAINT "trust_profile_access_logs_accessor_org_id_organizations_id_fk" FOREIGN KEY ("accessor_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_profile_access_logs" ADD CONSTRAINT "trust_profile_access_logs_accessor_user_id_users_id_fk" FOREIGN KEY ("accessor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_profile_shares" ADD CONSTRAINT "trust_profile_shares_portal_user_id_portal_users_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."portal_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_profile_shares" ADD CONSTRAINT "trust_profile_shares_recipient_org_id_organizations_id_fk" FOREIGN KEY ("recipient_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_score_snapshots" ADD CONSTRAINT "trust_score_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_score_snapshots" ADD CONSTRAINT "trust_score_snapshots_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_score_snapshots" ADD CONSTRAINT "trust_score_snapshots_methodology_version_trust_score_methodology_versions_version_fk" FOREIGN KEY ("methodology_version") REFERENCES "public"."trust_score_methodology_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trust_access_share_idx" ON "trust_profile_access_logs" USING btree ("share_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "trust_shares_token_uq" ON "trust_profile_shares" USING btree ("token_hash") WHERE "trust_profile_shares"."token_hash" is not null;--> statement-breakpoint
CREATE INDEX "trust_shares_recipient_idx" ON "trust_profile_shares" USING btree ("recipient_org_id");--> statement-breakpoint
CREATE INDEX "trust_snapshots_customer_idx" ON "trust_score_snapshots" USING btree ("org_id","customer_id","created_at");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON trust_score_methodology_versions, trust_score_snapshots, trust_profile_shares, trust_profile_access_logs TO flowledger_app;--> statement-breakpoint
REVOKE INSERT, UPDATE ON trust_score_methodology_versions FROM flowledger_app;--> statement-breakpoint
ALTER TABLE trust_score_snapshots ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE trust_score_snapshots FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON trust_score_snapshots USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE TRIGGER trust_score_snapshots_no_update BEFORE UPDATE ON trust_score_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_update();--> statement-breakpoint
CREATE TRIGGER trust_score_snapshots_no_delete BEFORE DELETE ON trust_score_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_delete();--> statement-breakpoint
CREATE TRIGGER trust_access_logs_no_update BEFORE UPDATE ON trust_profile_access_logs FOR EACH ROW EXECUTE FUNCTION forbid_update();--> statement-breakpoint
CREATE TRIGGER trust_access_logs_no_delete BEFORE DELETE ON trust_profile_access_logs FOR EACH ROW EXECUTE FUNCTION forbid_delete();--> statement-breakpoint
CREATE TRIGGER trust_shares_no_delete BEFORE DELETE ON trust_profile_shares FOR EACH ROW EXECUTE FUNCTION forbid_delete();--> statement-breakpoint
-- A share's terms never change after consent; it can only be revoked (once).
CREATE OR REPLACE FUNCTION trust_shares_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.portal_user_id, NEW.recipient_org_id, NEW.token_hash, NEW.scope, NEW.consent_text, NEW.consented_at, NEW.expires_at, NEW.created_at)
     IS DISTINCT FROM (OLD.portal_user_id, OLD.recipient_org_id, OLD.token_hash, OLD.scope, OLD.consent_text, OLD.consented_at, OLD.expires_at, OLD.created_at)
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'Consent records are immutable; revoke instead' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trust_shares_guard_update BEFORE UPDATE ON trust_profile_shares FOR EACH ROW EXECUTE FUNCTION trust_shares_guard_update();--> statement-breakpoint

ALTER TABLE organizations ADD CONSTRAINT organizations_trust_grace_valid CHECK (trust_grace_days BETWEEN 0 AND 15);--> statement-breakpoint
UPDATE organizations SET trust_share_code = upper(substr(md5(random()::text || id::text), 1, 8)) WHERE trust_share_code IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX organizations_trust_share_code_uq ON organizations (trust_share_code);--> statement-breakpoint

-- Whole-account disputes ("this is not me") have no single entry or statement.
ALTER TABLE customer_disputes DROP CONSTRAINT disputes_has_subject;--> statement-breakpoint
ALTER TABLE customer_disputes ADD CONSTRAINT disputes_has_subject
  CHECK (credit_transaction_id IS NOT NULL OR statement_id IS NOT NULL OR reason = 'wrong_customer');--> statement-breakpoint

INSERT INTO trust_score_methodology_versions (version, description, params, effective_from) VALUES ('v1',
  'Weighted factors: paying on time 40%, regular repayments 20%, overdue amount now 20%, keeping promises 5%, length of history 15%. Only customer-acknowledged or payment-verified entries count; disputed, reversed and unconfirmed entries never count. Late = after due date + grace. Delays older than 365 days are ignored; 183-365 days count half. No score below 3 qualifying events or 60 days of history.',
  '{"weights":{"punctuality":0.4,"consistency":0.2,"overdueBurden":0.2,"commitments":0.05,"history":0.15},"fullWeightDays":182,"halfWeightDays":365,"minQualifyingEvents":3,"minHistoryDays":60}',
  '2026-11-27') ON CONFLICT DO NOTHING;--> statement-breakpoint

-- Resolve a share code to a business name, so a customer can confirm whom they are sharing with.
CREATE OR REPLACE FUNCTION org_by_trust_code(p_code text)
  RETURNS TABLE (org_id uuid, name text, city text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT id, name, city FROM organizations WHERE trust_share_code = upper(p_code) AND status = 'active'
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION org_by_trust_code(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION org_by_trust_code(text) TO flowledger_app;
