CREATE TABLE "abuse_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"reporter_type" text NOT NULL,
	"reporter_ref" uuid,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution_note" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feature_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"enabled_globally" boolean DEFAULT false NOT NULL,
	"enabled_org_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_subscriptions" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"plan_code" text NOT NULL,
	"status" text NOT NULL,
	"trial_ends_at" date,
	"current_period_end" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"monthly_price_paise" bigint NOT NULL,
	"max_customers" integer,
	"max_staff" integer,
	"features" text[] DEFAULT '{}'::text[] NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_admins" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"reason" text,
	"metadata" jsonb,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"requested_hours" integer NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "support_grants_hours" CHECK ("support_access_grants"."requested_hours" between 1 and 72)
);
--> statement-breakpoint
ALTER TABLE "abuse_reports" ADD CONSTRAINT "abuse_reports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abuse_reports" ADD CONSTRAINT "abuse_reports_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_flags" ADD CONSTRAINT "feature_flags_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_subscriptions" ADD CONSTRAINT "org_subscriptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_subscriptions" ADD CONSTRAINT "org_subscriptions_plan_code_plans_code_fk" FOREIGN KEY ("plan_code") REFERENCES "public"."plans"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_audit_logs" ADD CONSTRAINT "platform_audit_logs_admin_user_id_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_admin_user_id_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "abuse_reports_status_idx" ON "abuse_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "platform_audit_created_idx" ON "platform_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "support_grants_org_idx" ON "support_access_grants" USING btree ("org_id","created_at");--> statement-breakpoint
-- ============================================================ Platform administration security
GRANT SELECT, INSERT, UPDATE ON platform_admins, platform_audit_logs, feature_flags, platform_settings, abuse_reports,
  support_access_grants, plans, org_subscriptions TO flowledger_app;--> statement-breakpoint
-- Admins are granted only from the command line (owner role); the API can read but never create or change them.
REVOKE INSERT, UPDATE ON platform_admins FROM flowledger_app;--> statement-breakpoint
CREATE TRIGGER platform_audit_logs_no_update BEFORE UPDATE ON platform_audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_update();--> statement-breakpoint
CREATE TRIGGER platform_audit_logs_no_delete BEFORE DELETE ON platform_audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_delete();--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_access_grants', 'org_subscriptions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org())', t);
  END LOOP;
END $$;--> statement-breakpoint

-- Launch plans. Prices are unvalidated assumptions (see ROADMAP).
INSERT INTO plans (code, name, monthly_price_paise, max_customers, max_staff, features) VALUES
  ('free', 'Free', 0, 50, 1, '{udhaar,acknowledgements,reminders_mock}'),
  ('starter', 'Starter', 49900, 500, 3, '{udhaar,acknowledgements,reminders,statements,voice}'),
  ('growth', 'Growth', 149900, 5000, 10, '{udhaar,acknowledgements,reminders,statements,voice,invoices,reports,assistant}'),
  ('pro', 'Pro', 399900, NULL, NULL, '{udhaar,acknowledgements,reminders,statements,voice,invoices,reports,assistant,portal,priority_support}')
ON CONFLICT (code) DO NOTHING;--> statement-breakpoint
INSERT INTO org_subscriptions (org_id, plan_code, status, trial_ends_at)
SELECT id, 'starter', 'trial', (now() + interval '30 days')::date FROM organizations
ON CONFLICT (org_id) DO NOTHING;--> statement-breakpoint

-- Metadata and counts only: no amounts, names of customers, or ledger rows ever leave these functions.
CREATE OR REPLACE FUNCTION admin_org_overview()
  RETURNS TABLE (org_id uuid, name text, city text, status text, created_at timestamptz, members int, customers int,
                 entries_30d int, last_activity timestamptz, plan_code text, subscription_status text, portal_enabled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT o.id, o.name, o.city, o.status, o.created_at,
      (SELECT count(*) FROM memberships m WHERE m.org_id = o.id AND m.status = 'active')::int,
      (SELECT count(*) FROM customers c WHERE c.org_id = o.id AND c.archived_at IS NULL)::int,
      (SELECT count(*) FROM credit_transactions ct WHERE ct.org_id = o.id AND ct.created_at > now() - interval '30 days')::int,
      (SELECT max(a.created_at) FROM audit_logs a WHERE a.org_id = o.id),
      s.plan_code, s.status, o.portal_enabled
    FROM organizations o LEFT JOIN org_subscriptions s ON s.org_id = o.id
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION admin_usage(p_days int)
  RETURNS TABLE (day date, new_orgs int, new_users int, entries int, payments int, sales int)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT d::date,
      (SELECT count(*) FROM organizations WHERE created_at::date = d::date)::int,
      (SELECT count(*) FROM users WHERE created_at::date = d::date)::int,
      (SELECT count(*) FROM credit_transactions WHERE created_at::date = d::date)::int,
      (SELECT count(*) FROM payments WHERE created_at::date = d::date)::int,
      (SELECT count(*) FROM sales WHERE created_at::date = d::date)::int
    FROM generate_series(current_date - (least(greatest(p_days, 1), 90) - 1), current_date, interval '1 day') d
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION admin_user_memberships(p_user uuid)
  RETURNS TABLE (org_id uuid, org_name text, role text, status text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT m.org_id, o.name, m.role, m.status FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = p_user
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION admin_set_org_status(p_org uuid, p_status text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
  BEGIN
    IF p_status NOT IN ('active', 'suspended') THEN RAISE EXCEPTION 'Invalid status'; END IF;
    UPDATE organizations SET status = p_status, updated_at = now() WHERE id = p_org;
  END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION admin_set_org_plan(p_org uuid, p_plan text, p_status text, p_period_end date)
  RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO org_subscriptions (org_id, plan_code, status, current_period_end, updated_at)
    VALUES (p_org, p_plan, p_status, p_period_end, now())
    ON CONFLICT (org_id) DO UPDATE SET plan_code = excluded.plan_code, status = excluded.status,
      current_period_end = excluded.current_period_end, updated_at = now()
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION admin_request_support(p_org uuid, p_admin uuid, p_reason text, p_hours int)
  RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO support_access_grants (org_id, admin_user_id, reason, requested_hours) VALUES (p_org, p_admin, p_reason, p_hours) RETURNING id
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION admin_support_grants(p_admin uuid)
  RETURNS TABLE (id uuid, org_id uuid, org_name text, reason text, requested_hours int, status text, decided_at timestamptz,
                 expires_at timestamptz, created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT g.id, g.org_id, o.name, g.reason, g.requested_hours, g.status, g.decided_at, g.expires_at, g.created_at
    FROM support_access_grants g JOIN organizations o ON o.id = g.org_id WHERE g.admin_user_id = p_admin ORDER BY g.created_at DESC LIMIT 100
  $$;--> statement-breakpoint

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['admin_org_overview()', 'admin_usage(int)', 'admin_user_memberships(uuid)', 'admin_set_org_status(uuid, text)',
                           'admin_set_org_plan(uuid, text, text, date)', 'admin_request_support(uuid, uuid, text, int)', 'admin_support_grants(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO flowledger_app', f);
  END LOOP;
END $$;
