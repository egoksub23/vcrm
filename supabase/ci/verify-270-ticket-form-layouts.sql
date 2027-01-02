-- Verify migration 270 (ticket form layouts). Self-contained; ends in a deliberate error so nothing is kept: "ROLLBACK-OK" means every check passed.
--
-- Proves: people who may configure the form save fields and layout together, all or nothing; others in the workspace only read; nobody
-- reaches another workspace; a field's kind stays as created.
DO $verify$
DECLARE
  uOwner uuid := gen_random_uuid();
  uAgent uuid := gen_random_uuid();
  uOther uuid := gen_random_uuid();
  a      uuid;
  b      uuid;
  f1     uuid := gen_random_uuid();
  f2     uuid := gen_random_uuid();
  lay    text := '{"sections":[{"id":"s","title":"","items":[]}],"hidden":[]}';
  v_res  text;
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
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v270-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uOwner, uAgent, uOther]) u;
  SELECT account_id INTO a FROM profiles WHERE user_id = uOwner;
  SELECT account_id INTO b FROM profiles WHERE user_id = uOther;
  UPDATE profiles SET account_id = a, account_role = 'agent' WHERE user_id = uAgent;

  -- 1. Save a new field with a layout
  v_res := pg_temp.run(uOwner, format($q$SELECT save_ticket_form(%L, '', %L, %L)::text$q$, a, lay,
    jsonb_build_array(jsonb_build_object('id', f1, 'label', ' Wallet ID ', 'field_type', 'text', 'applies_to_categories', jsonb_build_array('billing')))));
  IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL the owner cannot save the form: %', v_res; END IF;
  PERFORM 1 FROM ticket_field_definitions WHERE id = f1 AND account_id = a AND label = 'Wallet ID' AND applies_to_categories = ARRAY['billing'];
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL the new field was not stored as given'; END IF;

  -- 2. A name already in use: neither the other field nor the layout is kept
  v_res := pg_temp.run(uOwner, format($q$SELECT save_ticket_form(%L, 'billing', %L, %L)::text$q$, a, lay,
    jsonb_build_array(jsonb_build_object('id', f1, 'label', 'Renamed', 'field_type', 'text'),
                      jsonb_build_object('id', f2, 'label', 'renamed', 'field_type', 'text'))));
  IF v_res NOT LIKE 'ERR 23505%' THEN RAISE EXCEPTION 'FAIL two fields with one name were accepted: %', v_res; END IF;
  PERFORM 1 FROM ticket_field_definitions WHERE id = f1 AND label = 'Wallet ID';
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL a failed save changed a field'; END IF;
  IF EXISTS (SELECT 1 FROM ticket_form_layouts WHERE account_id = a AND category = 'billing') THEN RAISE EXCEPTION 'FAIL a failed save kept the layout'; END IF;

  -- 3. The kind of a field does not change
  v_res := pg_temp.run(uOwner, format($q$SELECT save_ticket_form(%L, '', %L, %L)::text$q$, a, lay,
    jsonb_build_array(jsonb_build_object('id', f1, 'label', 'Wallet ID', 'field_type', 'number'))));
  PERFORM 1 FROM ticket_field_definitions WHERE id = f1 AND field_type = 'text';
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL the kind of a saved field changed'; END IF;

  -- 4. An agent reads the layout and cannot change it
  v_res := pg_temp.run(uAgent, 'SELECT count(*)::text FROM ticket_form_layouts');
  IF v_res <> '1' THEN RAISE EXCEPTION 'FAIL an agent reads % layouts (expected 1)', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$SELECT save_ticket_form(%L, '', %L, '[]')::text$q$, a, lay));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL an agent saved the form: %', v_res; END IF;
  v_res := pg_temp.run(uAgent, format($q$SELECT save_ticket_form(%L, '', NULL, '[]')::text$q$, a));
  IF NOT EXISTS (SELECT 1 FROM ticket_form_layouts WHERE account_id = a) THEN RAISE EXCEPTION 'FAIL an agent removed the layout'; END IF;

  -- 5. Another workspace sees and changes nothing here
  v_res := pg_temp.run(uOther, 'SELECT count(*)::text FROM ticket_form_layouts');
  IF v_res <> '0' THEN RAISE EXCEPTION 'FAIL another workspace reads % layouts', v_res; END IF;
  v_res := pg_temp.run(uOther, format($q$SELECT save_ticket_form(%L, '', %L, '[]')::text$q$, a, lay));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL another workspace saved the form here: %', v_res; END IF;
  v_res := pg_temp.run(uOther, format($q$SELECT save_ticket_form(%L, '', %L, %L)::text$q$, b, lay,
    jsonb_build_array(jsonb_build_object('id', f1, 'label', 'Stolen', 'field_type', 'text'))));
  PERFORM 1 FROM ticket_field_definitions WHERE id = f1 AND account_id = a AND label = 'Wallet ID';
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL another workspace changed a field here'; END IF;

  -- 6. Reset
  v_res := pg_temp.run(uOwner, format($q$SELECT save_ticket_form(%L, '', NULL, '[]')::text$q$, a));
  IF EXISTS (SELECT 1 FROM ticket_form_layouts WHERE account_id = a) THEN RAISE EXCEPTION 'FAIL reset kept the layout'; END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: the ticket form saves as a whole, only for people who may configure it, only in their workspace';
END
$verify$;
