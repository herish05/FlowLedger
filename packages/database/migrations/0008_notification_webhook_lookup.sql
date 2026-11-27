-- Delivery webhooks arrive without a tenant context; resolve the organization from the provider's message id.
CREATE INDEX IF NOT EXISTS notification_logs_provider_msg_idx ON notification_logs (provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE OR REPLACE FUNCTION notification_lookup_by_provider_message(p_provider text, p_message_id text)
  RETURNS TABLE (org_id uuid, log_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT n.org_id, n.id FROM notification_logs n
    WHERE n.provider = p_provider AND n.provider_message_id = p_message_id
    LIMIT 1
  $$;
REVOKE ALL ON FUNCTION notification_lookup_by_provider_message(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notification_lookup_by_provider_message(text, text) TO flowledger_app;
