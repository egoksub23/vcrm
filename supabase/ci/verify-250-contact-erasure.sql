-- Verify migration 250. Self-contained (builds its own tenants). Ends in a deliberate
-- error so nothing is kept: "ROLLBACK-OK: ..." means every check passed.
--
-- The heart of it: one person's name, number and words are written everywhere Halo keeps
-- them, the person is erased, and then EVERY text, JSON and array column of EVERY table
-- is searched for them. A new table that copies a person's details fails here once it is
-- added to the fixtures below.
DO $verify$
DECLARE
  c_mark  CONSTANT text := 'Zq7xPerson';          -- in every name and text of the person
  c_digits CONSTANT text := '60199250250';        -- their number
  uA uuid := gen_random_uuid();  uB uuid := gen_random_uuid();  uV uuid := gen_random_uuid();
  a uuid; b uuid; ct uuid; ctDup uuid; ctLive uuid; ctOther uuid; ctB uuid;
  cv uuid; cvDup uuid; cvOther uuid; cvB uuid; m uuid; tk uuid; tkOther uuid; tg uuid; cf uuid;
  pipe uuid; stg uuid; dealA uuid; auto uuid; lg uuid; fl uuid; fr uuid; bc uuid; br uuid; brP uuid;
  post uuid; cfg uuid; sh uuid; art uuid; gap1 uuid; gap2 uuid; sd uuid; cr uuid; jc uuid; jl uuid;
  base text; res jsonb; er contact_erasures%ROWTYPE; r record; n bigint; found text := '';
BEGIN
  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup';
  END IF;
  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    (uA, 'a-' || uA || '@example.invalid', '{"full_name":"Owner A"}'),
    (uB, 'b-' || uB || '@example.invalid', '{"full_name":"Owner B"}');
  INSERT INTO auth.users (id, is_anonymous) VALUES (uV, true);
  DELETE FROM accounts WHERE owner_user_id = uV;   -- where a visitor's login was given a workspace of its own
  DELETE FROM profiles WHERE user_id = uV;
  SELECT account_id INTO a FROM profiles WHERE user_id = uA;
  SELECT account_id INTO b FROM profiles WHERE user_id = uB;
  IF a IS NULL OR b IS NULL THEN RAISE EXCEPTION 'FAIL fixtures: no workspaces'; END IF;
  base := 'https://halo.example/api/fs/chat-media/account-' || a || '/';

  -- the person, a hidden copy left by a merge, someone else, and the same number in another workspace
  INSERT INTO contacts (account_id, user_id, phone, name, email, company, widget_visitor_id, wa_user_id)
    VALUES (a, uA, '+' || c_digits, c_mark, c_mark || '@example.invalid', c_mark || ' Ltd', uV, 'wa-' || c_mark) RETURNING id INTO ct;
  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uA, '+60100000001', 'Other person') RETURNING id INTO ctOther;
  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (b, uB, '+' || c_digits, 'Same number, other workspace') RETURNING id INTO ctB;

  INSERT INTO conversations (account_id, user_id, contact_id, last_message_text, ai_handoff_summary, vircle_conversation_id)
    VALUES (a, uA, ct, c_mark || ' said', c_mark, 'vc-250') RETURNING id INTO cv;
  INSERT INTO conversations (account_id, user_id, contact_id) VALUES (a, uA, ctOther) RETURNING id INTO cvOther;
  INSERT INTO conversations (account_id, user_id, contact_id) VALUES (b, uB, ctB) RETURNING id INTO cvB;
  INSERT INTO messages (conversation_id, account_id, sender_type, content_type, content_text, channel_type, media_url, message_id)
    VALUES (cv, a, 'customer', 'image', 'I am ' || c_mark, 'whatsapp', base || 'inbound/passport.jpg', 'wamid.' || c_digits) RETURNING id INTO m;
  INSERT INTO messages (conversation_id, account_id, sender_type, content_type, content_text, channel_type, media_url, send_payload) VALUES
    (cv, a, 'agent', 'image', 'price list', 'whatsapp', base || 'pricelist.jpg', jsonb_build_object('to', c_digits)),
    (cv, a, 'agent', 'image', 'old link', 'whatsapp', 'https://x.supabase.co/storage/v1/object/public/chat-media/account-' || a || '/old.jpg', NULL),
    (cv, a, 'agent', 'image', 'elsewhere', 'whatsapp', 'https://halo.example/api/fs/chat-media/account-' || b || '/not-ours.jpg', NULL),
    (cvOther, a, 'agent', 'image', 'price list', 'whatsapp', base || 'pricelist.jpg', NULL);
  INSERT INTO messages (conversation_id, account_id, sender_type, content_type, content_text, channel_type)
    VALUES (cvB, b, 'customer', 'text', 'kept in B', 'whatsapp');
  INSERT INTO message_reactions (message_id, conversation_id, actor_type, emoji) VALUES (m, cv, 'customer', 'x');
  INSERT INTO csat_responses (account_id, conversation_id, score, comment) VALUES (a, cv, 5, c_mark);
  INSERT INTO conversation_viewers (conversation_id, user_id, account_id) VALUES (cv, uA, a);
  INSERT INTO contact_notes (contact_id, account_id, user_id, note_text) VALUES (ct, a, uA, c_mark || ' is allergic');
  INSERT INTO custom_fields (account_id, user_id, field_name) VALUES (a, uA, 'IC number') RETURNING id INTO cf;
  INSERT INTO contact_custom_values (contact_id, custom_field_id, value) VALUES (ct, cf, c_mark);

  -- the audit log keeps the name when a tag or label is put on
  INSERT INTO tags (user_id, name, account_id, for_contacts, for_conversations) VALUES (uA, 'verify-250', a, true, true) RETURNING id INTO tg;
  INSERT INTO contact_tags (contact_id, tag_id, added_by) VALUES (ct, tg, uA), (ctOther, tg, uA);
  INSERT INTO conversation_labels (conversation_id, tag_id) VALUES (cv, tg);
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE account_id = a AND entity_label = c_mark) THEN
    RAISE EXCEPTION 'FAIL fixtures: the audit log was expected to hold the name';
  END IF;

  INSERT INTO tickets (account_id, ticket_number, contact_id, conversation_id, subject, description)
    VALUES (a, 250001, ct, cv, c_mark || ' refund', c_mark) RETURNING id INTO tk;
  INSERT INTO tickets (account_id, ticket_number, contact_id, subject) VALUES (a, 250002, ctOther, 'Other') RETURNING id INTO tkOther;
  INSERT INTO ticket_comments (ticket_id, account_id, author_id, body) VALUES (tk, a, uA, 'called ' || c_mark);
  INSERT INTO ticket_attachments (ticket_id, account_id, storage_path, url, filename)
    VALUES (tk, a, 'account-' || a || '/tickets/receipt.pdf', base || 'tickets/receipt.pdf', c_mark || '.pdf');
  INSERT INTO ticket_links (account_id, from_ticket_id, to_ticket_id, link_type) VALUES (a, tk, tkOther, 'relates');
  INSERT INTO jira_connections (account_id, cloud_id, site_url) VALUES (a, gen_random_uuid()::text, 'https://x.atlassian.net') RETURNING id INTO jc;
  INSERT INTO ticket_jira_links (account_id, ticket_id, connection_id, issue_id, issue_key) VALUES (a, tk, jc, '1', 'X-1') RETURNING id INTO jl;
  INSERT INTO jira_sync_events (account_id, connection_id, link_id, kind, message) VALUES (a, jc, jl, 'push', c_mark);
  INSERT INTO jira_sync_jobs (account_id, connection_id, kind, payload)
    VALUES (a, jc, 'pull_attachments', jsonb_build_object('link_id', jl, 'text', c_mark));

  INSERT INTO pipelines (user_id, name, account_id) VALUES (uA, 'P', a) RETURNING id INTO pipe;
  INSERT INTO pipeline_stages (pipeline_id, name) VALUES (pipe, 'S') RETURNING id INTO stg;
  INSERT INTO deals (user_id, pipeline_id, stage_id, contact_id, conversation_id, title, notes, value, account_id)
    VALUES (uA, pipe, stg, ct, cv, c_mark || ' deal', c_mark, 500, a) RETURNING id INTO dealA;

  INSERT INTO automations (account_id, user_id, name, trigger_type) VALUES (a, uA, 'A', 'new_message_received') RETURNING id INTO auto;
  INSERT INTO automation_logs (automation_id, user_id, account_id, contact_id, trigger_event, status, steps_executed)
    VALUES (auto, uA, a, ct, 'x', 'success', jsonb_build_array(jsonb_build_object('text', c_mark))) RETURNING id INTO lg;
  INSERT INTO automation_pending_executions (automation_id, user_id, account_id, contact_id, log_id, next_step_position, run_at, context)
    VALUES (auto, uA, a, ct, lg, 1, now(), jsonb_build_object('phone', c_digits));
  INSERT INTO flows (account_id, user_id, name, trigger_type) VALUES (a, uA, 'F', 'manual') RETURNING id INTO fl;
  INSERT INTO flow_runs (flow_id, user_id, account_id, contact_id, conversation_id, vars)
    VALUES (fl, uA, a, ct, cv, jsonb_build_object('name', c_mark)) RETURNING id INTO fr;
  INSERT INTO flow_run_events (flow_run_id, event_type, payload) VALUES (fr, 'reply_received', jsonb_build_object('text', c_mark));

  INSERT INTO broadcasts (account_id, user_id, name, template_name) VALUES (a, uA, 'B', 't') RETURNING id INTO bc;
  INSERT INTO broadcast_recipients (broadcast_id, contact_id, status, template_params, whatsapp_message_id)
    VALUES (bc, ct, 'read', jsonb_build_object('1', c_mark), 'wamid.' || c_digits) RETURNING id INTO br;
  INSERT INTO broadcasts (account_id, user_id, name, template_name) VALUES (a, uA, 'B2', 't') RETURNING id INTO bc;
  INSERT INTO broadcast_recipients (broadcast_id, contact_id, status) VALUES (bc, ct, 'pending') RETURNING id INTO brP;

  INSERT INTO comment_posts (account_id, provider, channel_ref_id, external_post_id) VALUES (a, 'facebook', 'p', 'e') RETURNING id INTO post;
  INSERT INTO comments (account_id, post_id, provider, external_comment_id, contact_id, author_name, text)
    VALUES (a, post, 'facebook', 'c250', ct, c_mark, c_mark);
  INSERT INTO web_widget_config (account_id, user_id, widget_token) VALUES (a, uA, 'verify-250-' || uA) RETURNING id INTO cfg;
  INSERT INTO widget_visitors (id, account_id, contact_id, widget_config_id) VALUES (uV, a, ct, cfg);
  INSERT INTO widget_enquiries (account_id, contact_id, widget_visitor_id, name, phone, role, message, consent_at)
    VALUES (a, NULL, uV, c_mark, c_digits, 'parent', c_mark, now());
  INSERT INTO share_links (account_id, created_by, contact_id, title, file_name, file_size, file_path, token, token_hash)
    VALUES (a, uA, ct, 'For ' || c_mark, c_mark || '.pdf', 1, 'account-' || a || '/share/x/letter.pdf', 't250' || uA, 'h250' || uA) RETURNING id INTO sh;
  INSERT INTO notifications (account_id, user_id, type, contact_id, title, body) VALUES (a, uA, 'conversation_assigned', ct, c_mark, c_mark);
  INSERT INTO knowledge_gaps (account_id, question, norm_text, times_asked, conversation_id)
    VALUES (a, 'Where is the order of ' || c_mark, lower(c_mark), 1, cv) RETURNING id INTO gap1;
  INSERT INTO knowledge_gaps (account_id, question, norm_text, times_asked, conversation_id)
    VALUES (a, 'What are your hours', 'hours', 4, cv) RETURNING id INTO gap2;

  -- records with their own legal retention: they stay
  INSERT INTO ai_knowledge_documents (account_id, title, content, source_conversation_id) VALUES (a, 'Refund steps', 'text', cv) RETURNING id INTO art;
  INSERT INTO sign_documents (account_id, title, contact_id, created_by) VALUES (a, 'Contract', ct, uA) RETURNING id INTO sd;
  INSERT INTO compliance_requests (account_id, type_key, source, customer_name, contact_id, conversation_id)
    SELECT a, t.key, 'staff', 'Kept by law', ct, cv FROM compliance_request_types t WHERE t.account_id = a ORDER BY t.key LIMIT 1
    RETURNING id INTO cr;

  -- finished ones are locked against edits; losing the link to the contact must still work
  PERFORM set_config('session_replication_role', 'replica', true);   -- put them straight into their final state
  UPDATE sign_documents SET ticket_id = tk, status = 'completed', retain_until = now() + interval '7 years' WHERE id = sd;
  UPDATE compliance_requests SET ticket_id = tk, status = 'closed' WHERE id = cr;
  PERFORM set_config('session_replication_role', 'origin', true);

  -- ------------------------------------------------------------
  -- 1. Only a deleted contact, and only in its own workspace
  -- ------------------------------------------------------------
  BEGIN PERFORM erase_contact(a, ct, uA); RAISE EXCEPTION 'FAIL a contact in use was erased';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  DELETE FROM contacts WHERE id = ct;
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = ct AND deleted_at IS NOT NULL) THEN RAISE EXCEPTION 'FAIL delete no longer hides'; END IF;
  BEGIN PERFORM erase_contact(b, ct, uB); RAISE EXCEPTION 'FAIL another workspace erased it';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  BEGIN PERFORM contact_erasure_preview(b, ct); RAISE EXCEPTION 'FAIL another workspace could look';
  EXCEPTION WHEN no_data_found THEN NULL; END;

  -- a hidden copy with the same number and its own conversation, then a new contact in use with that number
  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uA, '+' || c_digits, c_mark || ' copy') RETURNING id INTO ctDup;
  INSERT INTO conversations (account_id, user_id, contact_id, last_message_text) VALUES (a, uA, ctDup, c_mark) RETURNING id INTO cvDup;
  DELETE FROM contacts WHERE id = ctDup;
  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uA, '+60100000009', 'In use') RETURNING id INTO ctLive;
  UPDATE contacts SET wa_user_id = 'wa-live' WHERE id = ctLive;

  -- ------------------------------------------------------------
  -- 2. The preview counts and changes nothing
  -- ------------------------------------------------------------
  res := contact_erasure_preview(a, ct);
  IF res <> jsonb_build_object('contacts', 2, 'conversations', 2, 'messages', 4, 'tickets', 1, 'shares', 1, 'deals', 1,
       'sign_records', 1, 'compliance_requests', CASE WHEN cr IS NULL THEN 0 ELSE 1 END, 'articles', 1, 'jira_issues', 1, 'vircle_chat', 1) THEN
    RAISE EXCEPTION 'FAIL preview: %', res;
  END IF;
  IF (SELECT count(*) FROM contacts WHERE id IN (ct, ctDup)) <> 2 THEN RAISE EXCEPTION 'FAIL the preview changed something'; END IF;

  -- ------------------------------------------------------------
  -- 3. Erase, then look for the person in every column of every table
  -- ------------------------------------------------------------
  res := erase_contact(a, ct, uA);

  FOR r IN SELECT c.table_schema s, c.table_name t, c.column_name col
             FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
            WHERE c.table_schema IN ('public', 'auth') AND x.table_type = 'BASE TABLE'
              AND c.data_type IN ('text', 'character varying', 'jsonb', 'json', 'ARRAY')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I WHERE (%I)::text ILIKE $1 OR ((%I)::text LIKE $2 %s)', r.s, r.t, r.col, r.col,
                   CASE WHEN r.t = 'contacts' THEN 'AND account_id <> ' || quote_literal(b) ELSE '' END)
      INTO n USING '%' || c_mark || '%', '%' || c_digits || '%';
    IF n > 0 THEN found := found || format(' %s.%s(%s)', r.t, r.col, n); END IF;
  END LOOP;
  IF found <> '' THEN RAISE EXCEPTION 'FAIL the person is still in:%', found; END IF;

  -- and no row anywhere still points at them
  FOR r IN SELECT c.table_name t, c.column_name col FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
            WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' AND c.data_type = 'uuid'
              AND c.table_name NOT IN ('audit_log', 'contact_erasures')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE %I = ANY($1)', r.t, r.col) INTO n USING ARRAY[ct, ctDup, cv, cvDup, tk, m, uV];
    IF n > 0 THEN found := found || format(' %s.%s(%s)', r.t, r.col, n); END IF;
  END LOOP;
  IF found <> '' THEN RAISE EXCEPTION 'FAIL rows still point at the person:%', found; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = uV) THEN RAISE EXCEPTION 'FAIL the visitor login is still there'; END IF;

  -- ------------------------------------------------------------
  -- 4. The files: the person's, not a shared one, not another workspace's
  -- ------------------------------------------------------------
  SELECT * INTO er FROM contact_erasures WHERE id = (res->>'id')::uuid;
  IF er.completed_at IS NOT NULL OR er.erased_by <> uA OR er.contact_id <> ct THEN RAISE EXCEPTION 'FAIL the record: %', to_jsonb(er); END IF;
  IF (SELECT array_agg((f->>'bucket') || ':' || replace(f->>'path', a::text, 'A') ORDER BY f->>'path') FROM jsonb_array_elements(er.pending_files) f)
     IS DISTINCT FROM ARRAY['chat-media:account-A/inbound/passport.jpg', 'chat-media:account-A/old.jpg',
                            'share-files:account-A/share/x/letter.pdf', 'chat-media:account-A/tickets/receipt.pdf'] THEN
    RAISE EXCEPTION 'FAIL files: %', er.pending_files;
  END IF;

  -- ------------------------------------------------------------
  -- 5. What stays
  -- ------------------------------------------------------------
  IF NOT EXISTS (SELECT 1 FROM deals WHERE id = dealA AND value = 500 AND stage_id = stg AND contact_id IS NULL AND notes IS NULL) THEN RAISE EXCEPTION 'FAIL the deal'; END IF;
  IF NOT EXISTS (SELECT 1 FROM broadcast_recipients WHERE id = br AND status = 'read' AND contact_id IS NULL) THEN RAISE EXCEPTION 'FAIL the broadcast result'; END IF;
  IF NOT EXISTS (SELECT 1 FROM broadcast_recipients WHERE id = brP AND status = 'failed' AND contact_id IS NULL) THEN RAISE EXCEPTION 'FAIL a message still waiting to be sent'; END IF;
  IF NOT EXISTS (SELECT 1 FROM sign_documents WHERE id = sd AND contact_id IS NULL AND status = 'completed' AND retain_until > now() + interval '6 years') THEN RAISE EXCEPTION 'FAIL the signed document'; END IF;
  IF cr IS NOT NULL AND NOT EXISTS (SELECT 1 FROM compliance_requests WHERE id = cr AND contact_id IS NULL AND status = 'closed' AND customer_name = 'Kept by law') THEN RAISE EXCEPTION 'FAIL the compliance request'; END IF;
  IF NOT EXISTS (SELECT 1 FROM ai_knowledge_documents WHERE id = art) THEN RAISE EXCEPTION 'FAIL the article'; END IF;
  IF EXISTS (SELECT 1 FROM knowledge_gaps WHERE id = gap1) OR NOT EXISTS (SELECT 1 FROM knowledge_gaps WHERE id = gap2) THEN RAISE EXCEPTION 'FAIL knowledge gaps'; END IF;
  IF (SELECT count(*) FROM contacts WHERE id IN (ctOther, ctLive, ctB)) <> 3
     OR NOT EXISTS (SELECT 1 FROM conversations WHERE id = cvOther) OR NOT EXISTS (SELECT 1 FROM tickets WHERE id = tkOther)
     OR NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = cvB) THEN RAISE EXCEPTION 'FAIL someone else lost something'; END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE account_id = a AND entity_label = 'Other person') THEN RAISE EXCEPTION 'FAIL another name went from the audit log'; END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE account_id = a AND entity_id = ct AND action = 'deleted' AND actor_id = uA AND summary @> '{"erased":true}') THEN RAISE EXCEPTION 'FAIL the erasure is not in the audit log'; END IF;

  -- ------------------------------------------------------------
  -- 6. The guards are back on, and nobody can call this from a browser
  -- ------------------------------------------------------------
  DELETE FROM contacts WHERE id = ctOther;
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = ctOther AND deleted_at IS NOT NULL) THEN RAISE EXCEPTION 'FAIL a delete after an erasure was not a soft delete'; END IF;
  BEGIN UPDATE audit_log SET entity_label = NULL WHERE account_id = a; RAISE EXCEPTION 'FAIL the audit log can be edited';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('vircle.erase_account', a::text, true);
  BEGIN UPDATE audit_log SET entity_label = NULL, action = 'created' WHERE account_id = a; RAISE EXCEPTION 'FAIL more than the name can be edited';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('vircle.erase_account', '', true);
  FOR r IN SELECT p.oid::regprocedure AS f, g.role FROM pg_proc p, (VALUES ('anon'), ('authenticated')) g(role)
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('erase_contact', 'contact_erasure_preview', 'contact_erasure_targets')
  LOOP
    IF has_function_privilege(r.role, r.f, 'EXECUTE') THEN RAISE EXCEPTION 'FAIL % can run %', r.role, r.f; END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.contact_erasures', 'SELECT') THEN RAISE EXCEPTION 'FAIL contact_erasures is readable'; END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: only a deleted contact of the same workspace; hidden copies with the same number go too; no trace in any text, JSON or array column and no row pointing at them; right files listed, shared and foreign files left; deals, broadcast results, signed documents, compliance requests and other people kept; compliance %; audit log and soft delete guards intact', CASE WHEN cr IS NULL THEN 'NOT SEEDED' ELSE 'seeded' END;
END
$verify$;
