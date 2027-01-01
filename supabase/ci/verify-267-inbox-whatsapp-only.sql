-- Verify migration 267 (the Inbox follows channels.view-all).
-- Self-contained; run against an empty database or production. Ends in a deliberate error so nothing is kept: "ROLLBACK-OK: ..." means every check passed.
--
-- Proves: with the permission everybody reads what they did before; without it a person reads and changes WhatsApp only; switching it back restores everything.
DO $verify$
DECLARE
  uOwner  uuid := gen_random_uuid();
  uAdmin  uuid := gen_random_uuid();
  uAgent  uuid := gen_random_uuid();
  uViewer uuid := gen_random_uuid();
  a       uuid;
  v_res   text;
  r       record;
  ct      uuid;
  ct2     uuid;
  wa      uuid;
  em      uuid;
  po      uuid;
  counts  text := $q$SELECT concat_ws(',', (SELECT count(*) FROM conversations), (SELECT count(*) FROM messages), (SELECT count(*) FROM comments), (SELECT count(*) FROM comment_posts), (SELECT count(*) FROM notifications), (SELECT count(*) FROM conversation_events))$q$;
BEGIN
  EXECUTE $f$
    CREATE FUNCTION pg_temp.run(u UUID, q TEXT) RETURNS TEXT
    LANGUAGE plpgsql AS $b$
    DECLARE res TEXT;
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', u::text, true);
      SET LOCAL ROLE authenticated;
      BEGIN
        EXECUTE q INTO res;
        res := COALESCE(res, 'OK');
      EXCEPTION WHEN OTHERS THEN
        res := 'ERR ' || SQLSTATE || ': ' || SQLERRM;
      END;
      RESET ROLE;
      PERFORM set_config('request.jwt.claims', '', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      RETURN res;
    END $b$;
  $f$;

  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    UPDATE public.platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup';
  END IF;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at)
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v267-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uOwner, uAdmin, uAgent, uViewer]) u;
  SELECT account_id INTO a FROM profiles WHERE user_id = uOwner;
  UPDATE profiles SET account_id = a, account_role = 'admin'  WHERE user_id = uAdmin;
  UPDATE profiles SET account_id = a, account_role = 'agent'  WHERE user_id = uAgent;
  UPDATE profiles SET account_id = a, account_role = 'viewer' WHERE user_id = uViewer;


  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uOwner, '60100000001', 'Wa') RETURNING id INTO ct;
  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uOwner, '60100000002', 'Mail') RETURNING id INTO ct2;
  INSERT INTO conversations (account_id, user_id, contact_id, last_channel_type) VALUES (a, uOwner, ct, 'whatsapp') RETURNING id INTO wa;
  INSERT INTO conversations (account_id, user_id, contact_id, last_channel_type) VALUES (a, uOwner, ct2, 'email') RETURNING id INTO em;
  INSERT INTO messages (conversation_id, account_id, sender_type, content_text, channel_type) VALUES
    (wa, a, 'customer', 'on whatsapp', 'whatsapp'), (wa, a, 'customer', 'by email, same customer', 'email'), (em, a, 'customer', 'by email', 'email');
  UPDATE conversations SET last_channel_type = 'whatsapp' WHERE id = wa;
  UPDATE conversations SET last_channel_type = 'email' WHERE id = em;
  DELETE FROM conversation_events WHERE conversation_id IN (wa, em);
  INSERT INTO conversation_events (conversation_id, event_type) VALUES (wa, 'closed'), (em, 'closed');
  INSERT INTO comment_posts (account_id, provider, source, channel_ref_id, external_post_id) VALUES (a, 'facebook', 'organic', gen_random_uuid()::text, 'p1') RETURNING id INTO po;
  INSERT INTO comments (account_id, post_id, provider, external_comment_id, text) VALUES (a, po, 'facebook', 'c1', 'hi');
  DELETE FROM notifications WHERE account_id = a;
  INSERT INTO notifications (account_id, user_id, title, conversation_id)
  SELECT a, u, t, c FROM unnest(ARRAY[uOwner, uAdmin, uAgent, uViewer]) u,
    (VALUES ('plain', NULL::uuid), ('wa', wa), ('mail', em)) AS v(t, c);

  -- 1. Nobody is limited by default
  FOR r IN SELECT * FROM (VALUES (uOwner, 'owner'), (uAdmin, 'admin'), (uAgent, 'agent'), (uViewer, 'viewer')) AS t(uid, who) LOOP
    v_res := pg_temp.run(r.uid, counts);
    IF v_res <> '2,3,1,1,3,2' THEN RAISE EXCEPTION 'FAIL the % does not read everything: %', r.who, v_res; END IF;
  END LOOP;

  -- 2. Off for agents: WhatsApp only, and nobody else loses anything
  v_res := pg_temp.run(uOwner, format($q$SELECT set_role_capabilities(%L, 'agent', '{"channels.view-all": false}'::jsonb)::text$q$, a));
  IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL could not switch it off for agents: %', v_res; END IF;
  FOR r IN SELECT * FROM (VALUES (uOwner, 'owner', '2,3,1,1,3,2'), (uAdmin, 'admin', '2,3,1,1,3,2'), (uAgent, 'agent', '1,1,0,0,2,1'), (uViewer, 'viewer', '2,3,1,1,3,2')) AS t(uid, who, want) LOOP
    v_res := pg_temp.run(r.uid, counts);
    IF v_res <> r.want THEN RAISE EXCEPTION 'FAIL after switching agents off, the % reads % (expected %)', r.who, v_res, r.want; END IF;
  END LOOP;

  -- 3. They work on WhatsApp as before, and cannot change or write to the rest
  v_res := pg_temp.run(uAgent, format($q$WITH u AS (UPDATE conversations SET unread_count = 0 WHERE id IN (%L, %L) RETURNING 1) SELECT count(*)::text FROM u$q$, wa, em));
  IF v_res <> '1' THEN RAISE EXCEPTION 'FAIL a limited agent changed % conversations (expected 1)', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$INSERT INTO messages (conversation_id, account_id, sender_type, content_text, channel_type) VALUES (%L, %L, 'agent', 'hello', 'whatsapp') RETURNING 'OK'$q$, wa, a));
  IF v_res <> 'OK' THEN RAISE EXCEPTION 'FAIL a limited agent cannot write on WhatsApp: %', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$INSERT INTO messages (conversation_id, account_id, sender_type, content_text, channel_type) VALUES (%L, %L, 'agent', 'hello', 'email') RETURNING 'OK'$q$, wa, a));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a limited agent wrote an email: %', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$SELECT close_conversation_with_note(%L, 'x')::text$q$, em));
  IF v_res NOT LIKE 'ERR%not found%' THEN RAISE EXCEPTION 'FAIL a limited agent closed an email conversation: %', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$SELECT reopen_conversation(%L)::text$q$, em));
  IF v_res NOT LIKE 'ERR%not found%' THEN RAISE EXCEPTION 'FAIL a limited agent reopened an email conversation: %', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$SELECT close_conversation_with_note(%L, 'x')::text$q$, wa));
  IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL a limited agent cannot close a WhatsApp conversation: %', v_res; END IF;
  v_res := pg_temp.run(uAdmin, format($q$SELECT close_conversation_with_note(%L, 'x')::text$q$, em));
  IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL an admin cannot close an email conversation: %', v_res; END IF;

  -- 4. Back on: everything returns
  v_res := pg_temp.run(uOwner, format($q$SELECT set_role_capabilities(%L, 'agent', '{"channels.view-all": true}'::jsonb)::text$q$, a));
  v_res := pg_temp.run(uAgent, $q$SELECT concat_ws(',', (SELECT count(*) FROM conversations), (SELECT count(*) FROM comments))$q$);
  IF v_res <> '2,1' THEN RAISE EXCEPTION 'FAIL after switching it back on, agents read %', v_res; END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: without channels.view-all a person reads and changes WhatsApp only; everybody else reads everything';
END
$verify$;
