CREATE TABLE "credit_note_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"credit_note_id" uuid NOT NULL,
	"sale_item_id" uuid NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	CONSTRAINT "credit_note_items_qty_positive" CHECK ("credit_note_items"."quantity_milli" > 0),
	CONSTRAINT "credit_note_items_totals" CHECK ("credit_note_items"."taxable_paise" + "credit_note_items"."cgst_paise" + "credit_note_items"."sgst_paise" + "credit_note_items"."igst_paise" = "credit_note_items"."total_paise")
);
--> statement-breakpoint
CREATE TABLE "credit_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"note_number" text NOT NULL,
	"financial_year" text NOT NULL,
	"sequence" integer NOT NULL,
	"sale_id" uuid NOT NULL,
	"note_date" date NOT NULL,
	"reason" text NOT NULL,
	"settlement" text NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"cost_paise" bigint,
	"payment_id" uuid,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "credit_notes_total_positive" CHECK ("credit_notes"."total_paise" > 0),
	CONSTRAINT "credit_notes_cgst_eq_sgst" CHECK ("credit_notes"."cgst_paise" = "credit_notes"."sgst_paise"),
	CONSTRAINT "credit_notes_totals" CHECK ("credit_notes"."taxable_paise" + "credit_notes"."cgst_paise" + "credit_notes"."sgst_paise" + "credit_notes"."igst_paise" = "credit_notes"."total_paise"),
	CONSTRAINT "credit_notes_adjust_has_payment" CHECK (("credit_notes"."settlement" = 'adjust_balance') = ("credit_notes"."payment_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "document_sequences" (
	"org_id" uuid NOT NULL,
	"series" text NOT NULL,
	"financial_year" text NOT NULL,
	"last_value" integer NOT NULL,
	CONSTRAINT "document_sequences_org_id_series_financial_year_pk" PRIMARY KEY("org_id","series","financial_year")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sku" text,
	"hsn_code" text,
	"unit" text DEFAULT 'pcs' NOT NULL,
	"sale_price_paise" bigint NOT NULL,
	"price_includes_tax" boolean DEFAULT true NOT NULL,
	"gst_rate_bp" integer DEFAULT 0 NOT NULL,
	"cost_price_paise" bigint,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_price_nonneg" CHECK ("products"."sale_price_paise" >= 0),
	CONSTRAINT "products_cost_nonneg" CHECK ("products"."cost_price_paise" is null or "products"."cost_price_paise" >= 0),
	CONSTRAINT "products_gst_rate" CHECK ("products"."gst_rate_bp" in (0, 25, 300, 500, 1200, 1800, 2800))
);
--> statement-breakpoint
CREATE TABLE "sale_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"product_id" uuid,
	"name" text NOT NULL,
	"hsn_code" text,
	"unit" text,
	"quantity_milli" bigint NOT NULL,
	"unit_price_paise" bigint NOT NULL,
	"price_includes_tax" boolean NOT NULL,
	"discount_paise" bigint NOT NULL,
	"gst_rate_bp" integer NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"cost_price_paise" bigint,
	CONSTRAINT "sale_items_qty_positive" CHECK ("sale_items"."quantity_milli" > 0),
	CONSTRAINT "sale_items_totals" CHECK ("sale_items"."taxable_paise" + "sale_items"."cgst_paise" + "sale_items"."sgst_paise" + "sale_items"."igst_paise" = "sale_items"."total_paise")
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_number" text NOT NULL,
	"financial_year" text NOT NULL,
	"sequence" integer NOT NULL,
	"document_type" text NOT NULL,
	"sale_date" date NOT NULL,
	"due_date" date,
	"customer_id" uuid,
	"buyer_name" text,
	"buyer_gstin" text,
	"buyer_state_code" text,
	"supply_type" text NOT NULL,
	"payment_mode" text NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"discount_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"cost_paise" bigint,
	"credit_transaction_id" uuid,
	"journal_entry_id" uuid,
	"notes" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "sales_total_positive" CHECK ("sales"."total_paise" > 0),
	CONSTRAINT "sales_credit_has_customer" CHECK ("sales"."payment_mode" <> 'credit' or ("sales"."customer_id" is not null and "sales"."credit_transaction_id" is not null)),
	CONSTRAINT "sales_cash_no_udhaar" CHECK ("sales"."payment_mode" = 'credit' or "sales"."credit_transaction_id" is null),
	CONSTRAINT "sales_cgst_eq_sgst" CHECK ("sales"."cgst_paise" = "sales"."sgst_paise"),
	CONSTRAINT "sales_totals_add_up" CHECK ("sales"."taxable_paise" + "sales"."cgst_paise" + "sales"."sgst_paise" + "sales"."igst_paise" + "sales"."round_off_paise" = "sales"."total_paise"),
	CONSTRAINT "sales_round_off_range" CHECK ("sales"."round_off_paise" between -50 and 50)
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "state_code" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "invoice_prefix" text DEFAULT 'INV' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "credit_note_prefix" text DEFAULT 'CN' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "round_invoice_totals" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_credit_note_id_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."credit_notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_sale_item_id_sale_items_id_fk" FOREIGN KEY ("sale_item_id") REFERENCES "public"."sale_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_sequences" ADD CONSTRAINT "document_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_credit_transaction_id_credit_transactions_id_fk" FOREIGN KEY ("credit_transaction_id") REFERENCES "public"."credit_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_note_items_uq" ON "credit_note_items" USING btree ("credit_note_id","sale_item_id");--> statement-breakpoint
CREATE INDEX "credit_note_items_sale_item_idx" ON "credit_note_items" USING btree ("sale_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_notes_org_number_uq" ON "credit_notes" USING btree ("org_id","note_number");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_notes_org_seq_uq" ON "credit_notes" USING btree ("org_id","financial_year","sequence");--> statement-breakpoint
CREATE INDEX "credit_notes_sale_idx" ON "credit_notes" USING btree ("org_id","sale_id");--> statement-breakpoint
CREATE INDEX "credit_notes_org_date_idx" ON "credit_notes" USING btree ("org_id","note_date");--> statement-breakpoint
CREATE UNIQUE INDEX "products_org_name_uq" ON "products" USING btree ("org_id",lower("name")) WHERE "products"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "products_org_sku_uq" ON "products" USING btree ("org_id","sku") WHERE "products"."sku" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sale_items_line_uq" ON "sale_items" USING btree ("sale_id","line_no");--> statement-breakpoint
CREATE INDEX "sale_items_product_idx" ON "sale_items" USING btree ("org_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_org_invoice_uq" ON "sales" USING btree ("org_id","invoice_number");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_org_seq_uq" ON "sales" USING btree ("org_id","financial_year","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_credit_tx_uq" ON "sales" USING btree ("credit_transaction_id") WHERE "sales"."credit_transaction_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_org_date_idx" ON "sales" USING btree ("org_id","sale_date");--> statement-breakpoint
CREATE INDEX "sales_customer_idx" ON "sales" USING btree ("org_id","customer_id","sale_date");--> statement-breakpoint
-- ============================================================ Phase 4B security and integrity
GRANT SELECT, INSERT, UPDATE ON products, document_sequences, sales, sale_items, credit_notes, credit_note_items TO flowledger_app;--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products', 'document_sequences', 'sales', 'sale_items', 'credit_notes', 'credit_note_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['products', 'document_sequences', 'sales', 'sale_items', 'credit_notes', 'credit_note_items'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_delete()', t || '_no_delete', t);
  END LOOP;
END $$;--> statement-breakpoint

CREATE TRIGGER sale_items_no_update BEFORE UPDATE ON sale_items FOR EACH ROW EXECUTE FUNCTION forbid_update();--> statement-breakpoint
CREATE TRIGGER credit_note_items_no_update BEFORE UPDATE ON credit_note_items FOR EACH ROW EXECUTE FUNCTION forbid_update();--> statement-breakpoint

-- Issued invoices and credit notes are immutable. The only permitted update is attaching the journal
-- entry once, right after posting (the journal needs the document id as its source).
CREATE OR REPLACE FUNCTION documents_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.journal_entry_id IS NULL AND NEW.journal_entry_id IS NOT NULL
     AND (to_jsonb(NEW) - 'journal_entry_id') = (to_jsonb(OLD) - 'journal_entry_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Issued % are immutable; issue a credit note instead', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER sales_guard_update BEFORE UPDATE ON sales FOR EACH ROW EXECUTE FUNCTION documents_guard_update();--> statement-breakpoint
CREATE TRIGGER credit_notes_guard_update BEFORE UPDATE ON credit_notes FOR EACH ROW EXECUTE FUNCTION documents_guard_update();--> statement-breakpoint

-- Header totals must equal the sum of their lines (checked at commit, after all lines are inserted).
CREATE OR REPLACE FUNCTION sales_check_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record; l record;
BEGIN
  SELECT * INTO s FROM sales WHERE id = NEW.id;
  SELECT coalesce(sum(taxable_paise), 0) taxable, coalesce(sum(cgst_paise), 0) cgst, coalesce(sum(sgst_paise), 0) sgst,
         coalesce(sum(igst_paise), 0) igst, count(*) n
    INTO l FROM sale_items WHERE sale_id = NEW.id;
  IF l.n = 0 OR (s.taxable_paise, s.cgst_paise, s.sgst_paise, s.igst_paise) IS DISTINCT FROM (l.taxable, l.cgst, l.sgst, l.igst) THEN
    RAISE EXCEPTION 'Invoice % totals do not match its lines', s.invoice_number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_lines_match AFTER INSERT ON sales DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION sales_check_lines();--> statement-breakpoint

CREATE OR REPLACE FUNCTION credit_notes_check_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record; l record;
BEGIN
  SELECT * INTO c FROM credit_notes WHERE id = NEW.id;
  SELECT coalesce(sum(taxable_paise), 0) taxable, coalesce(sum(cgst_paise), 0) cgst, coalesce(sum(igst_paise), 0) igst, count(*) n
    INTO l FROM credit_note_items WHERE credit_note_id = NEW.id;
  IF l.n = 0 OR (c.taxable_paise, c.cgst_paise, c.igst_paise) IS DISTINCT FROM (l.taxable, l.cgst, l.igst) THEN
    RAISE EXCEPTION 'Credit note % totals do not match its lines', c.note_number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER credit_notes_lines_match AFTER INSERT ON credit_notes DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION credit_notes_check_lines();--> statement-breakpoint

-- Never return more than was sold, and only lines of the credit note's own invoice.
CREATE OR REPLACE FUNCTION credit_note_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sold bigint; returned bigint; same_sale boolean;
BEGIN
  SELECT si.quantity_milli, (si.sale_id = cn.sale_id) INTO sold, same_sale
    FROM sale_items si JOIN credit_notes cn ON cn.id = NEW.credit_note_id WHERE si.id = NEW.sale_item_id;
  IF NOT coalesce(same_sale, false) THEN
    RAISE EXCEPTION 'Credit note line does not belong to the credited invoice' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(quantity_milli), 0) INTO returned FROM credit_note_items WHERE sale_item_id = NEW.sale_item_id;
  IF returned > sold THEN
    RAISE EXCEPTION 'Returned quantity exceeds the quantity sold' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER credit_note_items_within_sold AFTER INSERT ON credit_note_items DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION credit_note_items_guard();--> statement-breakpoint

-- New system account; 4000 now covers cash and credit sales.
INSERT INTO financial_accounts (org_id, code, name, type)
SELECT o.id, '2100', 'GST output payable', 'liability' FROM organizations o
ON CONFLICT (org_id, code) DO NOTHING;--> statement-breakpoint
UPDATE financial_accounts SET name = 'Sales' WHERE code = '4000' AND name = 'Credit sales';--> statement-breakpoint

ALTER TABLE organizations ADD CONSTRAINT organizations_invoice_prefixes_valid
  CHECK (invoice_prefix ~ '^[A-Z0-9]{1,4}$' AND credit_note_prefix ~ '^[A-Z0-9]{1,4}$' AND invoice_prefix <> credit_note_prefix);--> statement-breakpoint
ALTER TABLE organizations ADD CONSTRAINT organizations_state_code_valid CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$');
