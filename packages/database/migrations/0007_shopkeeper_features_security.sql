-- Shopkeeper feature pack: RLS, immutability and token lookup for statements and voice entry.

GRANT SELECT, INSERT, UPDATE ON customer_statements, statement_access_tokens, voice_entry_sessions TO flowledger_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_statements', 'statement_access_tokens', 'voice_entry_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_delete()', t || '_no_delete', t);
  END LOOP;
END $$;

-- A generated statement is a fixed document: never edited.
CREATE TRIGGER customer_statements_no_update BEFORE UPDATE ON customer_statements
  FOR EACH ROW EXECUTE FUNCTION forbid_update();

-- Statement tokens: only revocation and view tracking may change.
CREATE OR REPLACE FUNCTION statement_tokens_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.statement_id, NEW.token_hash, NEW.expires_at, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.org_id, OLD.statement_id, OLD.token_hash, OLD.expires_at, OLD.created_by, OLD.created_at)
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'Statement links can only be revoked' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER statement_tokens_guard_update BEFORE UPDATE ON statement_access_tokens
  FOR EACH ROW EXECUTE FUNCTION statement_tokens_guard_update();

-- Voice sessions: transcript and draft are fixed; status moves draft -> confirmed | cancelled exactly once.
CREATE OR REPLACE FUNCTION voice_sessions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.user_id, NEW.language, NEW.source, NEW.transcript, NEW.draft, NEW.created_at, NEW.expires_at)
     IS DISTINCT FROM (OLD.org_id, OLD.user_id, OLD.language, OLD.source, OLD.transcript, OLD.draft, OLD.created_at, OLD.expires_at)
     OR OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'Voice drafts can only be confirmed or cancelled once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voice_sessions_guard_update BEFORE UPDATE ON voice_entry_sessions
  FOR EACH ROW EXECUTE FUNCTION voice_sessions_guard_update();

-- Resolve a public statement token (hash) to its organization. Returns nothing for unknown tokens.
CREATE OR REPLACE FUNCTION statement_token_lookup(p_token_hash text)
  RETURNS TABLE (org_id uuid, token_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT t.org_id, t.id FROM statement_access_tokens t WHERE t.token_hash = p_token_hash LIMIT 1
  $$;
REVOKE ALL ON FUNCTION statement_token_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION statement_token_lookup(text) TO flowledger_app;

-- Validate reminder offsets at the database level too (range and count).
ALTER TABLE organizations ADD CONSTRAINT organizations_reminder_offsets_valid
  CHECK (cardinality(reminder_offsets) BETWEEN 1 AND 10 AND -30 <= ALL (reminder_offsets) AND 90 >= ALL (reminder_offsets));
ALTER TABLE customers ADD CONSTRAINT customers_reminder_offsets_valid
  CHECK (reminder_offsets IS NULL OR (cardinality(reminder_offsets) BETWEEN 1 AND 10
         AND -30 <= ALL (reminder_offsets) AND 90 >= ALL (reminder_offsets)));
ALTER TABLE organizations ADD CONSTRAINT organizations_credit_thresholds_valid
  CHECK (credit_warn_pct BETWEEN 1 AND 99 AND credit_near_pct BETWEEN 1 AND 99 AND credit_warn_pct < credit_near_pct);
