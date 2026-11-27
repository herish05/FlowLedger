CREATE TABLE "customer_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"statement_number" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"generation_type" text NOT NULL,
	"opening_paise" bigint NOT NULL,
	"udhaar_paise" bigint NOT NULL,
	"payments_paise" bigint NOT NULL,
	"adjustments_paise" bigint NOT NULL,
	"closing_paise" bigint NOT NULL,
	"rows" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"generated_by" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "statements_period_order" CHECK ("customer_statements"."period_start" <= "customer_statements"."period_end"),
	CONSTRAINT "statements_balanced" CHECK ("customer_statements"."opening_paise" + "customer_statements"."udhaar_paise" - "customer_statements"."payments_paise" - "customer_statements"."adjustments_paise" = "customer_statements"."closing_paise")
);
--> statement-breakpoint
CREATE TABLE "statement_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_entry_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"language" text NOT NULL,
	"source" text NOT NULL,
	"transcript" text NOT NULL,
	"draft" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"credit_transaction_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "voice_confirmed_has_tx" CHECK (("voice_entry_sessions"."status" = 'confirmed') = ("voice_entry_sessions"."credit_transaction_id" is not null))
);
--> statement-breakpoint
DROP INDEX "disputes_one_open_per_tx";--> statement-breakpoint
ALTER TABLE "customer_disputes" ALTER COLUMN "credit_transaction_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_disputes" ADD COLUMN "statement_id" uuid;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "reminder_offsets" integer[];--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "reminder_channel" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "reminders_opted_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "credit_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "allow_limit_override" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_logs" ADD COLUMN "rule_key" text;--> statement-breakpoint
ALTER TABLE "notification_logs" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "gstin" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "credit_warn_pct" integer DEFAULT 70 NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "credit_near_pct" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "reminder_offsets" integer[] DEFAULT '{-3,0,3,7}'::integer[] NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "reminder_min_gap_days" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "reminder_channel" text DEFAULT 'sms' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "monthly_statements_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_statements" ADD CONSTRAINT "customer_statements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_statements" ADD CONSTRAINT "customer_statements_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_statements" ADD CONSTRAINT "customer_statements_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_access_tokens" ADD CONSTRAINT "statement_access_tokens_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_access_tokens" ADD CONSTRAINT "statement_access_tokens_statement_id_customer_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."customer_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_access_tokens" ADD CONSTRAINT "statement_access_tokens_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_entry_sessions" ADD CONSTRAINT "voice_entry_sessions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_entry_sessions" ADD CONSTRAINT "voice_entry_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_entry_sessions" ADD CONSTRAINT "voice_entry_sessions_credit_transaction_id_credit_transactions_id_fk" FOREIGN KEY ("credit_transaction_id") REFERENCES "public"."credit_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "statements_org_number_uq" ON "customer_statements" USING btree ("org_id","statement_number");--> statement-breakpoint
CREATE UNIQUE INDEX "statements_monthly_uq" ON "customer_statements" USING btree ("org_id","customer_id","period_start") WHERE "customer_statements"."generation_type" = 'monthly';--> statement-breakpoint
CREATE INDEX "statements_customer_idx" ON "customer_statements" USING btree ("org_id","customer_id","period_end");--> statement-breakpoint
CREATE UNIQUE INDEX "statement_tokens_hash_uq" ON "statement_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "statement_tokens_statement_idx" ON "statement_access_tokens" USING btree ("statement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_sessions_credit_tx_uq" ON "voice_entry_sessions" USING btree ("credit_transaction_id") WHERE "voice_entry_sessions"."credit_transaction_id" is not null;--> statement-breakpoint
CREATE INDEX "voice_sessions_org_user_idx" ON "voice_entry_sessions" USING btree ("org_id","user_id","created_at");--> statement-breakpoint
ALTER TABLE "customer_disputes" ADD CONSTRAINT "customer_disputes_statement_id_customer_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."customer_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "disputes_one_open_per_tx" ON "customer_disputes" USING btree ("credit_transaction_id") WHERE "customer_disputes"."status" in ('open', 'under_review') and "customer_disputes"."credit_transaction_id" is not null;--> statement-breakpoint
ALTER TABLE "customer_disputes" ADD CONSTRAINT "disputes_has_subject" CHECK ("customer_disputes"."credit_transaction_id" is not null or "customer_disputes"."statement_id" is not null);