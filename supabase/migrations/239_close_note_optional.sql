-- ============================================================
-- 239_close_note_optional
--
-- The closure note is now optional.  The old design required a non-empty
-- note on every 'closed' conversation_event (enforced by both a table
-- CHECK and the close_conversation_with_note RPC).  Agents may now close
-- without leaving a note — the dialog still offers an AI-drafted summary
-- but no longer blocks them from closing if they skip it.
--
-- Changes:
--   1. Drop the old mandatory-note CHECK on conversation_events.
--   2. Add a weaker constraint: if a note IS supplied it must be non-empty
--      (guards against an accidental empty-string insert).
--   3. Update close_conversation_with_note() to coerce empty/whitespace
--      note → NULL instead of raising an exception.
-- ============================================================

-- 1. Drop old constraint
ALTER TABLE conversation_events
  DROP CONSTRAINT IF EXISTS conversation_events_close_requires_note;

-- 2. When a note is present it still must have content
ALTER TABLE conversation_events
  ADD CONSTRAINT conversation_events_note_nonempty_when_present
    CHECK (note IS NULL OR length(trim(note)) > 0);

-- 3. Update the RPC
CREATE OR REPLACE FUNCTION close_conversation_with_note(p_conversation_id UUID, p_note TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_note TEXT;
BEGIN
  SELECT account_id INTO v_account_id FROM conversations WHERE id = p_conversation_id;
  IF v_account_id IS NULL THEN
    RAISE EXCEPTION 'Conversation % not found', p_conversation_id;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT is_account_member(v_account_id, 'agent') THEN
    RAISE EXCEPTION 'Not a member of account %', v_account_id;
  END IF;
  -- Normalise: treat empty / whitespace as "no note" so the new constraint
  -- (note must be non-empty when present) is never violated.
  v_note := NULLIF(trim(p_note), '');

  UPDATE conversations SET status = 'closed', closed_at = NOW() WHERE id = p_conversation_id;

  INSERT INTO conversation_events (conversation_id, event_type, actor_user_id, note)
  VALUES (p_conversation_id, 'closed', auth.uid(), v_note);
END;
$$;

ALTER FUNCTION close_conversation_with_note(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION close_conversation_with_note(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION close_conversation_with_note(UUID, TEXT) TO authenticated, service_role;
