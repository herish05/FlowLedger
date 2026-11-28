CREATE TABLE "portal_otps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"used_at" timestamp with time zone,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"portal_user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "portal_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "upi_vpa" text;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_portal_user_id_portal_users_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."portal_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_otps_phone_idx" ON "portal_otps" USING btree ("phone","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_sessions_token_uq" ON "portal_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_users_phone_uq" ON "portal_users" USING btree ("phone");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON portal_users, portal_otps, portal_sessions TO flowledger_app;--> statement-breakpoint
ALTER TABLE organizations ADD CONSTRAINT organizations_upi_vpa_valid
  CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}$');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS customers_phone_portal_idx ON customers (phone) WHERE archived_at IS NULL AND phone IS NOT NULL;--> statement-breakpoint
-- A verified portal phone resolves to the customer records shops keep for that number. Only shops that
-- are active and have the portal enabled; archived customers are never shown. Returns ids only.
CREATE OR REPLACE FUNCTION portal_accounts(p_phone text)
  RETURNS TABLE (org_id uuid, customer_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT c.org_id, c.id FROM customers c JOIN organizations o ON o.id = c.org_id
    WHERE c.phone = p_phone AND c.archived_at IS NULL AND o.status = 'active' AND o.portal_enabled
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION portal_accounts(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION portal_accounts(text) TO flowledger_app;
