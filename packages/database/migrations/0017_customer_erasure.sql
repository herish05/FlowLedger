-- Right to erasure for a customer's PERSONAL data, while financial records (amounts, dates, references)
-- are retained in anonymised form. Several tables are deliberately immutable, so redaction runs here, in
-- one narrow owner-privileged function, never by relaxing those protections. Callers must check the
-- business rules (no balance, no open dispute) and audit the action.
CREATE OR REPLACE FUNCTION erase_customer_pii(p_org uuid, p_customer uuid, p_label text)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name text; v_phone text; n_notifications int; n_voice int; n_audit int; n_messages int;
BEGIN
  SELECT name, phone INTO v_name, v_phone FROM customers WHERE org_id = p_org AND id = p_customer;
  IF v_name IS NULL THEN RAISE EXCEPTION 'customer not found'; END IF;
  PERFORM set_config('session_replication_role', 'replica', true);

  UPDATE customers SET name = p_label, phone = NULL, email = NULL, address = NULL, notes = NULL, customer_reference = NULL,
    contact_consent = false, phone_verified_at = NULL, reminders_enabled = false,
    reminders_opted_out_at = coalesce(reminders_opted_out_at, now()), archived_at = coalesce(archived_at, now()), updated_at = now()
  WHERE org_id = p_org AND id = p_customer;

  UPDATE notification_logs SET body = '[erased]', recipient_masked = NULL WHERE org_id = p_org AND customer_id = p_customer;
  GET DIAGNOSTICS n_notifications = ROW_COUNT;

  UPDATE voice_entry_sessions SET transcript = '[erased]' WHERE org_id = p_org AND id IN (
    SELECT v.id FROM voice_entry_sessions v WHERE v.org_id = p_org AND (v.credit_transaction_id IN (SELECT id FROM credit_transactions WHERE customer_id = p_customer)
      OR v.transcript ILIKE '%' || v_name || '%'));
  GET DIAGNOSTICS n_voice = ROW_COUNT;

  UPDATE dispute_messages SET message = '[erased]' WHERE org_id = p_org AND author_type = 'customer'
    AND dispute_id IN (SELECT id FROM customer_disputes WHERE customer_id = p_customer);
  GET DIAGNOSTICS n_messages = ROW_COUNT;

  UPDATE audit_logs SET summary = replace(summary, v_name, p_label) WHERE org_id = p_org AND summary LIKE '%' || v_name || '%';
  GET DIAGNOSTICS n_audit = ROW_COUNT;

  PERFORM set_config('session_replication_role', 'origin', true);
  RETURN jsonb_build_object('notifications', n_notifications, 'voiceTranscripts', n_voice, 'customerMessages', n_messages, 'auditSummaries', n_audit);
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION erase_customer_pii(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION erase_customer_pii(uuid, uuid, text) TO flowledger_app;
