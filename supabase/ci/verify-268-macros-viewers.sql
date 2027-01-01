-- Verify migration 268 (macros and "Also viewing" rules).
-- Self-contained; run against an empty database or production. Ends in a deliberate error so nothing is kept: "ROLLBACK-OK: ..." means every check passed.
--
-- Proves: people who may manage conversations can save, edit and delete macros, others only read them; a person records only themself as viewing, and only
-- on a chat they can read; nobody reaches another workspace.
DO $verify$
DECLARE
  uOwner  uuid := gen_random_uuid();
  uAdmin  uuid := gen_random_uuid();
  uAgent  uuid := gen_random_uuid();
  uViewer uuid := gen_random_uuid();
  uOther  uuid := gen_random_uuid();
  a       uuid;
  b       uuid;
  m       uuid;
  ct      uuid;
  wa      uuid;
  em      uuid;
  v_res   text;
  r       record;
  seen    text := $q$INSERT INTO conversation_viewers (conversation_id, user_id, account_id, last_seen_at) VALUES (%L, %L, %L, now()) ON CONFLICT (conversation_id, user_id) DO UPDATE SET account_id = EXCLUDED.account_id, last_seen_at = EXCLUDED.last_seen_at RETURNING 'OK'$q$;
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
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v268-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uOwner, uAdmin, uAgent, uViewer, uOther]) u;
  SELECT account_id INTO a FROM profiles WHERE user_id = uOwner;
  SELECT account_id INTO b FROM profiles WHERE user_id = uOther;
  UPDATE profiles SET account_id = a, account_role = 'admin'  WHERE user_id = uAdmin;
  UPDATE profiles SET account_id = a, account_role = 'agent'  WHERE user_id = uAgent;
  UPDATE profiles SET account_id = a, account_role = 'viewer' WHERE user_id = uViewer;


  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uOwner, '60100000001', 'P') RETURNING id INTO ct;
  INSERT INTO conversations (account_id, user_id, contact_id, last_channel_type) VALUES (a, uOwner, ct, 'whatsapp') RETURNING id INTO wa;
  INSERT INTO contacts (account_id, user_id, phone, name) VALUES (a, uOwner, '60100000002', 'Q') RETURNING id INTO ct;
  INSERT INTO conversations (account_id, user_id, contact_id, last_channel_type) VALUES (a, uOwner, ct, 'email') RETURNING id INTO em;

  -- 1. Macros
  FOR r IN SELECT * FROM (VALUES (uOwner, 'owner'), (uAdmin, 'admin'), (uAgent, 'agent')) AS t(uid, who) LOOP
    v_res := pg_temp.run(r.uid, format($q$INSERT INTO macros (account_id, name, steps, created_by) VALUES (%L, 'M', '[]', %L) RETURNING id::text$q$, a, r.uid));
    IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL the % cannot save a macro: %', r.who, v_res; END IF;
    m := v_res::uuid;
    v_res := pg_temp.run(r.uid, format($q$UPDATE macros SET name = 'N' WHERE id = %L RETURNING name$q$, m));
    IF v_res <> 'N' THEN RAISE EXCEPTION 'FAIL the % cannot edit a macro: %', r.who, v_res; END IF;
    v_res := pg_temp.run(r.uid, format($q$DELETE FROM macros WHERE id = %L RETURNING 'GONE'$q$, m));
    IF v_res <> 'GONE' THEN RAISE EXCEPTION 'FAIL the % cannot delete a macro: %', r.who, v_res; END IF;
  END LOOP;
  INSERT INTO macros (account_id, name) VALUES (a, 'Keep') RETURNING id INTO m;
  v_res := pg_temp.run(uAgent, 'SELECT count(*)::text FROM macros');
  IF v_res <> '1' THEN RAISE EXCEPTION 'FAIL an agent reads % macros (expected 1)', v_res; END IF;
  v_res := pg_temp.run(uViewer, format($q$INSERT INTO macros (account_id, name) VALUES (%L, 'X') RETURNING 'OK'$q$, a));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a viewer saved a macro: %', v_res; END IF;
  v_res := pg_temp.run(uOther, 'SELECT count(*)::text FROM macros');
  IF v_res <> '0' THEN RAISE EXCEPTION 'FAIL another workspace reads % macros', v_res; END IF;
  v_res := pg_temp.run(uOther, format($q$INSERT INTO macros (account_id, name) VALUES (%L, 'X') RETURNING 'OK'$q$, a));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL another workspace saved a macro here: %', v_res; END IF;
  v_res := pg_temp.run(uOther, format($q$WITH x AS (DELETE FROM macros WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x$q$, m));
  IF v_res <> '0' THEN RAISE EXCEPTION 'FAIL another workspace deleted a macro here'; END IF;

  -- 2. Viewing a chat: the first time and every refresh after it, then leaving
  FOR i IN 1..2 LOOP
    v_res := pg_temp.run(uAgent, format(seen, wa, uAgent, a));
    IF v_res <> 'OK' THEN RAISE EXCEPTION 'FAIL an agent cannot be recorded as viewing (time %): %', i, v_res; END IF;
  END LOOP;
  v_res := pg_temp.run(uAgent, format(seen, wa, uOwner, a));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL an agent recorded somebody else as viewing: %', v_res; END IF;
  v_res := pg_temp.run(uOther, format(seen, wa, uOther, a));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL another workspace recorded itself on this one''s chat: %', v_res; END IF;
  v_res := pg_temp.run(uOther, format(seen, wa, uOther, b));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a chat was recorded under the wrong workspace: %', v_res; END IF;
  v_res := pg_temp.run(uOwner, format($q$WITH x AS (DELETE FROM conversation_viewers WHERE conversation_id = %L RETURNING 1) SELECT count(*)::text FROM x$q$, wa));
  IF v_res <> '0' THEN RAISE EXCEPTION 'FAIL the owner removed an agent''s row'; END IF;
  v_res := pg_temp.run(uAgent, format($q$WITH x AS (DELETE FROM conversation_viewers WHERE conversation_id = %L RETURNING 1) SELECT count(*)::text FROM x$q$, wa));
  IF v_res <> '1' THEN RAISE EXCEPTION 'FAIL an agent cannot leave a chat: %', v_res; END IF;

  -- 3. Without "See all channels": WhatsApp chats only
  v_res := pg_temp.run(uOwner, format($q$SELECT set_role_capabilities(%L, 'agent', '{"channels.view-all": false}'::jsonb)::text$q$, a));
  v_res := pg_temp.run(uAgent, format(seen, wa, uAgent, a));
  IF v_res <> 'OK' THEN RAISE EXCEPTION 'FAIL a limited agent cannot be recorded on a WhatsApp chat: %', v_res; END IF;
  v_res := pg_temp.run(uAgent, format(seen, em, uAgent, a));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a limited agent was recorded on an email chat: %', v_res; END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: macros can be managed again, and people record only themselves, on chats they can read';
END
$verify$;
