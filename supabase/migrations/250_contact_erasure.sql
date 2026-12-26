-- ============================================================
-- 250_contact_erasure
--
-- Deleting a contact only hides it (125): the row, its conversations and its
-- tickets all stay, and it can be restored. This adds the second step a person
-- can ask for by law: erase one contact for good.
--
-- contact_erasure_preview()  what would go, and what would stay (no change)
-- erase_contact()            does it, in one transaction
--
-- Rules
--   * Only a contact that is already deleted (hidden) can be erased.
--   * Other DELETED contacts of the same workspace that are the same person
--     (same phone number or channel identity) go with it: merging two contacts
--     (142) leaves the folded one behind as a hidden copy. A contact in use is
--     never swept up.
--   * Gone: contact, conversations, messages, tickets, notes, tags, public
--     comments, website enquiries, files shared with them, automation and flow
--     history, notifications.
--   * Kept without the person: deals (value and stage; title and notes emptied),
--     broadcast results, AI usage counts, the audit log (name removed).
--   * Kept as they are, because they are legal records with their own retention:
--     Doc Sign documents and registrations, Compliance requests. Only the link
--     to the contact is emptied.
--
-- Stored files live outside the database, so erase_contact() writes the list to
-- contact_erasures and lib/contacts/erase.ts removes them. A run that stops half
-- way is finished by the hourly deletion job. The list is emptied when it is done:
-- what remains is a record that an erasure happened, with no personal data in it.
--
-- Idempotent: safe to run more than once.
-- ============================================================

-- ------------------------------------------------------------
-- 1. The record of an erasure
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contact_erasures (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id    UUID NOT NULL,                      -- no foreign key: the contact is gone
  erased_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  erased_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  counts        JSONB NOT NULL DEFAULT '{}'::jsonb,
  pending_files JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{bucket, path}] still to remove
  files_removed INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  completed_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS contact_erasures_account_idx ON public.contact_erasures (account_id, erased_at DESC);
CREATE INDEX IF NOT EXISTS contact_erasures_open_idx ON public.contact_erasures (erased_at) WHERE completed_at IS NULL;

ALTER TABLE public.contact_erasures ENABLE ROW LEVEL SECURITY;
-- No policies: only the server (service role) reads or writes it.
REVOKE ALL ON public.contact_erasures FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.contact_erasures TO service_role;

-- ------------------------------------------------------------
-- 2. The audit log stays append-only, with one more narrow exception:
--    erase_contact() may empty entity_label (the person's name), nothing else.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_log_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW'
     AND current_user NOT IN ('anon', 'authenticated', 'service_role')
     AND current_setting('vircle.purge_account', true) = OLD.account_id::text THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND TG_LEVEL = 'ROW'
     AND current_user NOT IN ('anon', 'authenticated', 'service_role')
     AND current_setting('vircle.erase_account', true) = OLD.account_id::text
     AND NEW.entity_label IS NULL
     AND (to_jsonb(NEW) - 'entity_label') = (to_jsonb(OLD) - 'entity_label') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501';
END;
$$;

-- ------------------------------------------------------------
-- 3. Which contacts are this person: the one asked for, plus other deleted
--    contacts with the same number or channel identity. Email is left out on
--    purpose: a family or an office can share one.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contact_erasure_targets(p_account UUID, p_contact UUID)
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT array_agg(DISTINCT c.id)
    FROM contacts t
    JOIN contacts c ON c.account_id = t.account_id AND c.deleted_at IS NOT NULL
     AND (c.id = t.id
       OR (NULLIF(t.phone_normalized, '') IS NOT NULL AND c.phone_normalized = t.phone_normalized)
       OR c.wa_user_id        = NULLIF(t.wa_user_id, '')
       OR c.messenger_psid    = NULLIF(t.messenger_psid, '')
       OR c.instagram_igsid   = NULLIF(t.instagram_igsid, '')
       OR c.telegram_chat_id  = NULLIF(t.telegram_chat_id, '')
       OR c.line_uid          = NULLIF(t.line_uid, '')
       OR c.wallet_id         = NULLIF(t.wallet_id, '')
       OR c.widget_visitor_id = t.widget_visitor_id)
   WHERE t.id = p_contact AND t.account_id = p_account AND t.deleted_at IS NOT NULL;
$$;

-- ------------------------------------------------------------
-- 4. Preview: counts only
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contact_erasure_preview(p_account UUID, p_contact UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ids     UUID[] := contact_erasure_targets(p_account, p_contact);
  v_convs   UUID[];
  v_tickets UUID[];
BEGIN
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'contact_not_deleted' USING ERRCODE = 'P0002';
  END IF;
  SELECT COALESCE(array_agg(id), '{}') INTO v_convs   FROM conversations WHERE contact_id = ANY(v_ids);
  SELECT COALESCE(array_agg(id), '{}') INTO v_tickets FROM tickets       WHERE contact_id = ANY(v_ids);

  RETURN jsonb_build_object(
    'contacts',      cardinality(v_ids),
    'conversations', cardinality(v_convs),
    'messages',      (SELECT count(*) FROM messages WHERE conversation_id = ANY(v_convs)),
    'tickets',       cardinality(v_tickets),
    'shares',        (SELECT count(*) FROM share_links WHERE contact_id = ANY(v_ids)),
    -- kept, without the person
    'deals',         (SELECT count(*) FROM deals WHERE contact_id = ANY(v_ids)),
    -- kept as they are
    'sign_records',  (SELECT count(*) FROM sign_documents WHERE contact_id = ANY(v_ids) OR ticket_id = ANY(v_tickets))
                     + (SELECT count(*) FROM sign_registrations WHERE contact_id = ANY(v_ids)),
    'compliance_requests', (SELECT count(*) FROM compliance_requests
                             WHERE contact_id = ANY(v_ids) OR conversation_id = ANY(v_convs) OR ticket_id = ANY(v_tickets)),
    'articles',      (SELECT count(*) FROM ai_knowledge_documents WHERE source_conversation_id = ANY(v_convs)),
    -- copies this function cannot reach
    'jira_issues',   (SELECT count(*) FROM ticket_jira_links WHERE ticket_id = ANY(v_tickets)),
    'vircle_chat',   (SELECT count(*) FROM conversations WHERE id = ANY(v_convs) AND vircle_conversation_id IS NOT NULL)
  );
END;
$$;

-- ------------------------------------------------------------
-- 5. Erase
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erase_contact(p_account UUID, p_contact UUID, p_actor UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- a stored link in any of the forms we have used: .../<bucket>/account-<id>/<file>
  c_path    CONSTANT TEXT := '(account-[0-9a-f-]{36}/[^?#]+)';
  c_bucket  CONSTANT TEXT := '([^/]+)/account-[0-9a-f-]{36}/';
  v_ids      UUID[];
  v_convs    UUID[];
  v_tickets  UUID[];
  v_links    UUID[];
  v_visitors UUID[];
  v_counts   JSONB;
  v_files    JSONB;
  v_id       UUID;
BEGIN
  -- Lock first: a message arriving now waits, then finds no contact and starts a new one.
  PERFORM 1 FROM contacts WHERE id = p_contact AND account_id = p_account AND deleted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'contact_not_deleted' USING ERRCODE = 'P0002';
  END IF;
  v_ids := contact_erasure_targets(p_account, p_contact);
  PERFORM 1 FROM contacts WHERE id = ANY(v_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM conversations WHERE contact_id = ANY(v_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM tickets WHERE contact_id = ANY(v_ids) ORDER BY id FOR UPDATE;

  v_counts := contact_erasure_preview(p_account, p_contact);
  SELECT COALESCE(array_agg(id), '{}') INTO v_convs    FROM conversations     WHERE contact_id = ANY(v_ids);
  SELECT COALESCE(array_agg(id), '{}') INTO v_tickets  FROM tickets           WHERE contact_id = ANY(v_ids);
  SELECT COALESCE(array_agg(id), '{}') INTO v_links    FROM ticket_jira_links WHERE ticket_id  = ANY(v_tickets);
  SELECT COALESCE(array_agg(x), '{}')  INTO v_visitors FROM (
    SELECT id AS x FROM widget_visitors WHERE contact_id = ANY(v_ids)
    UNION SELECT widget_visitor_id FROM contacts WHERE id = ANY(v_ids) AND widget_visitor_id IS NOT NULL) v;

  -- Every private file these rows point at, before the rows go.
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('bucket', f.bucket, 'path', f.path)), '[]') INTO v_files
    FROM (
      SELECT substring(u.url FROM c_bucket) AS bucket, substring(u.url FROM c_path) AS path
        FROM (SELECT media_url AS url FROM messages WHERE conversation_id = ANY(v_convs)
              UNION ALL SELECT attachment_url FROM comments WHERE contact_id = ANY(v_ids)
              UNION ALL SELECT avatar_url FROM contacts WHERE id = ANY(v_ids)) u
      UNION ALL SELECT 'chat-media', storage_path FROM ticket_attachments WHERE ticket_id = ANY(v_tickets)
      UNION ALL SELECT 'share-files', file_path FROM share_links WHERE contact_id = ANY(v_ids)
    ) f
   WHERE f.bucket IN ('chat-media', 'share-files') AND f.path LIKE 'account-' || p_account::text || '/%';

  PERFORM set_config('vircle.hard_delete', 'on', true);               -- 125's soft delete steps aside
  PERFORM set_config('vircle.erase_account', p_account::text, true);  -- section 2

  -- The name in the audit log (tags and labels put on this contact).
  UPDATE audit_log SET entity_label = NULL
   WHERE account_id = p_account AND entity_label IS NOT NULL
     AND ((entity_type = 'contact'      AND entity_id = ANY(v_ids))
       OR (entity_type = 'conversation' AND entity_id = ANY(v_convs)));

  -- Copies that a foreign key would only unlink.
  DELETE FROM notifications WHERE contact_id = ANY(v_ids) OR conversation_id = ANY(v_convs) OR ticket_id = ANY(v_tickets);
  DELETE FROM automation_pending_executions WHERE contact_id = ANY(v_ids);
  DELETE FROM automation_logs   WHERE contact_id = ANY(v_ids);
  DELETE FROM flow_runs         WHERE contact_id = ANY(v_ids) OR conversation_id = ANY(v_convs);
  DELETE FROM comments          WHERE contact_id = ANY(v_ids);
  DELETE FROM widget_enquiries  WHERE contact_id = ANY(v_ids) OR conversation_id = ANY(v_convs) OR widget_visitor_id = ANY(v_visitors);
  DELETE FROM share_links       WHERE contact_id = ANY(v_ids);
  DELETE FROM conversation_viewers WHERE conversation_id = ANY(v_convs);
  DELETE FROM jira_sync_events  WHERE link_id = ANY(v_links);
  DELETE FROM jira_sync_jobs    WHERE account_id = p_account AND payload->>'link_id' = ANY(v_links::text[]);
  -- A question only this person asked is their own words; one that others asked too is a general question.
  DELETE FROM knowledge_gaps    WHERE conversation_id = ANY(v_convs) AND COALESCE(times_asked, 1) <= 1;

  -- Results that stay, without the person. (A WhatsApp message id contains the phone number.)
  UPDATE broadcast_recipients
     SET template_params = NULL, whatsapp_message_id = NULL,
         status        = CASE WHEN status = 'pending' THEN 'failed' ELSE status END,
         error_message = CASE WHEN status = 'pending' THEN 'Contact erased' ELSE NULL END,
         contact_id    = NULL
   WHERE contact_id = ANY(v_ids);
  UPDATE deals SET title = 'Erased contact', notes = NULL, contact_id = NULL, conversation_id = NULL
   WHERE contact_id = ANY(v_ids);
  UPDATE deals SET conversation_id = NULL WHERE conversation_id = ANY(v_convs);

  -- Tickets, conversations and messages, notes, tags, custom values, visitors all follow by cascade.
  DELETE FROM tickets       WHERE id = ANY(v_tickets);
  DELETE FROM conversations WHERE id = ANY(v_convs);
  DELETE FROM contacts      WHERE id = ANY(v_ids);
  -- The anonymous login of a website visitor; never a real person's account.
  DELETE FROM auth.users u WHERE u.id = ANY(v_visitors) AND u.email IS NULL
     AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = u.id);

  IF EXISTS (SELECT 1 FROM contacts WHERE id = ANY(v_ids)) THEN
    RAISE EXCEPTION 'erase_contact: the contact is still there';
  END IF;

  -- A file someone else's record still uses (the same picture sent to several people) stays.
  SELECT COALESCE(jsonb_agg(f), '[]') INTO v_files
    FROM jsonb_array_elements(v_files) f
   WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.account_id = p_account AND m.media_url LIKE '%account-%'
                        AND substring(m.media_url FROM c_path) = f->>'path')
     AND NOT EXISTS (SELECT 1 FROM ticket_attachments a WHERE a.account_id = p_account AND a.storage_path = f->>'path')
     AND NOT EXISTS (SELECT 1 FROM incident_attachments i WHERE i.storage_path = f->>'path')
     AND NOT EXISTS (SELECT 1 FROM share_links s WHERE s.account_id = p_account AND s.file_path = f->>'path');

  INSERT INTO contact_erasures (account_id, contact_id, erased_by, counts, pending_files)
  VALUES (p_account, p_contact, p_actor, v_counts, v_files)
  RETURNING id INTO v_id;

  PERFORM log_audit(p_account, 'deleted', 'contact', p_contact, NULL, jsonb_build_object('erased', true), p_actor);

  PERFORM set_config('vircle.hard_delete', 'off', true);
  PERFORM set_config('vircle.erase_account', '', true);
  RETURN jsonb_build_object('id', v_id, 'counts', v_counts, 'files', jsonb_array_length(v_files));
END;
$$;

REVOKE ALL ON FUNCTION public.contact_erasure_targets(UUID, UUID)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contact_erasure_preview(UUID, UUID)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erase_contact(UUID, UUID, UUID)       FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contact_erasure_targets(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.contact_erasure_preview(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.erase_contact(UUID, UUID, UUID)     TO service_role;

NOTIFY pgrst, 'reload schema';
