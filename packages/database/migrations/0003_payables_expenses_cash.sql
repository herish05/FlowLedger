CREATE TABLE "cash_opening_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"as_of_date" date NOT NULL,
	"cash_paise" bigint NOT NULL,
	"bank_paise" bigint NOT NULL,
	"journal_entry_id" uuid,
	"superseded_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "cash_opening_nonneg" CHECK ("cash_opening_balances"."cash_paise" >= 0 and "cash_opening_balances"."bank_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"kind" text NOT NULL,
	"expense_date" date NOT NULL,
	"category" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"method" text NOT NULL,
	"payee" text,
	"description" text NOT NULL,
	"notes" text,
	"status" text DEFAULT 'posted' NOT NULL,
	"reverses_id" uuid,
	"recurring_expense_id" uuid,
	"recurring_period" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "expenses_amount_positive" CHECK ("expenses"."amount_paise" > 0),
	CONSTRAINT "expenses_reversal_link" CHECK (("expenses"."kind" = 'reversal') = ("expenses"."reverses_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "purchase_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"purchase_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"unit" text,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "purchase_items_amount_positive" CHECK ("purchase_items"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"kind" text NOT NULL,
	"bill_number" text,
	"bill_date" date NOT NULL,
	"due_date" date,
	"amount_paise" bigint NOT NULL,
	"description" text NOT NULL,
	"notes" text,
	"status" text DEFAULT 'posted' NOT NULL,
	"reverses_id" uuid,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "purchases_amount_positive" CHECK ("purchases"."amount_paise" > 0),
	CONSTRAINT "purchases_reversal_link" CHECK (("purchases"."kind" = 'reversal') = ("purchases"."reverses_id" is not null)),
	CONSTRAINT "purchases_due_after_bill" CHECK ("purchases"."due_date" is null or "purchases"."due_date" >= "purchases"."bill_date")
);
--> statement-breakpoint
CREATE TABLE "recurring_expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"method" text NOT NULL,
	"payee" text,
	"frequency" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_amount_positive" CHECK ("recurring_expenses"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"purchase_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "supplier_alloc_amount_positive" CHECK ("supplier_payment_allocations"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"unapplied_paise" bigint NOT NULL,
	"method" text NOT NULL,
	"payment_date" date NOT NULL,
	"external_reference" text,
	"notes" text,
	"journal_entry_id" uuid,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "supplier_payments_amount_positive" CHECK ("supplier_payments"."amount_paise" > 0),
	CONSTRAINT "supplier_payments_unapplied_range" CHECK ("supplier_payments"."unapplied_paise" >= 0 and "supplier_payments"."unapplied_paise" <= "supplier_payments"."amount_paise")
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"gstin" text,
	"address" text,
	"notes" text,
	"payment_terms_days" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "journal_lines" ADD COLUMN "supplier_id" uuid;--> statement-breakpoint
ALTER TABLE "cash_opening_balances" ADD CONSTRAINT "cash_opening_balances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_opening_balances" ADD CONSTRAINT "cash_opening_balances_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_opening_balances" ADD CONSTRAINT "cash_opening_balances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_reverses_id_expenses_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_recurring_expense_id_recurring_expenses_id_fk" FOREIGN KEY ("recurring_expense_id") REFERENCES "public"."recurring_expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."purchases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_reverses_id_purchases_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."purchases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_payment_id_supplier_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."supplier_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."purchases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_opening_current_uq" ON "cash_opening_balances" USING btree ("org_id") WHERE "cash_opening_balances"."superseded_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_org_ref_uq" ON "expenses" USING btree ("org_id","reference");--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_reverses_uq" ON "expenses" USING btree ("reverses_id") WHERE "expenses"."reverses_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_recurring_period_uq" ON "expenses" USING btree ("recurring_expense_id","recurring_period") WHERE "expenses"."recurring_expense_id" is not null and "expenses"."kind" = 'expense' and "expenses"."status" = 'posted';--> statement-breakpoint
CREATE INDEX "expenses_org_date_idx" ON "expenses" USING btree ("org_id","expense_date");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_items_line_uq" ON "purchase_items" USING btree ("purchase_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_org_ref_uq" ON "purchases" USING btree ("org_id","reference");--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_reverses_uq" ON "purchases" USING btree ("reverses_id") WHERE "purchases"."reverses_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_supplier_bill_no_uq" ON "purchases" USING btree ("org_id","supplier_id","bill_number") WHERE "purchases"."bill_number" is not null and "purchases"."kind" = 'bill';--> statement-breakpoint
CREATE INDEX "purchases_supplier_idx" ON "purchases" USING btree ("org_id","supplier_id","bill_date");--> statement-breakpoint
CREATE INDEX "purchases_due_idx" ON "purchases" USING btree ("org_id","due_date") WHERE "purchases"."status" = 'posted';--> statement-breakpoint
CREATE INDEX "recurring_expenses_org_idx" ON "recurring_expenses" USING btree ("org_id","active");--> statement-breakpoint
CREATE INDEX "supplier_alloc_payment_idx" ON "supplier_payment_allocations" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "supplier_alloc_purchase_idx" ON "supplier_payment_allocations" USING btree ("purchase_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_payments_org_ref_uq" ON "supplier_payments" USING btree ("org_id","reference");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_payments_external_ref_uq" ON "supplier_payments" USING btree ("org_id","method","external_reference") WHERE "supplier_payments"."external_reference" is not null;--> statement-breakpoint
CREATE INDEX "supplier_payments_supplier_idx" ON "supplier_payments" USING btree ("org_id","supplier_id","payment_date");--> statement-breakpoint
CREATE INDEX "suppliers_org_name_idx" ON "suppliers" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_org_gstin_uq" ON "suppliers" USING btree ("org_id","gstin") WHERE "suppliers"."gstin" is not null;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;