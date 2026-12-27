-- Verify migration 257. Self-contained; run against an empty database or production. Ends in a deliberate error so nothing is kept:
-- "ROLLBACK-OK: ..." means every check passed.
--
-- What other scripts already cover is not repeated: accepting an invitation with and without an email (108, 190, 191), seed_ok (133), closing a
-- conversation (088), the export's table list (153), and the callable functions, policies and row level security of the whole schema (guard-catalog).
DO $verify$
DECLARE
  uA    uuid := gen_random_uuid();
  uB    uuid := gen_random_uuid();
  a     uuid;
  b     uuid;
  v_res text;
  v_n   integer;
  k     text;
BEGIN
  EXECUTE $f$
    CREATE FUNCTION pg_temp.run(u UUID, q TEXT, r TEXT DEFAULT 'authenticated') RETURNS TEXT
    LANGUAGE plpgsql AS $b$
    DECLARE res TEXT;
    BEGIN
      PERFORM set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', u, 'role', r)::text END, true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true);
      EXECUTE format('SET LOCAL ROLE %I', r);
      BEGIN
        IF q ~* '^\s*(select|with)' THEN
          EXECUTE q INTO res;
        ELSE
          EXECUTE q;
        END IF;
        res := COALESCE(res, 'OK');
      EXCEPTION WHEN OTHERS THEN
        res := 'ERR ' || SQLSTATE || ': ' || SQLERRM;
      END;
      EXECUTE 'RESET ROLE';
      PERFORM set_config('request.jwt.claims', '', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      RETURN res;
    END $b$;
  $f$;

  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    UPDATE public.platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup';
  END IF;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at)
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v257-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uA, uB]) u;
  SELECT account_id INTO a FROM profiles WHERE user_id = uA;
  SELECT account_id INTO b FROM profiles WHERE user_id = uB;

  -- 1. One redeem_invitation, whatever the caller passes
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'redeem_invitation';
  IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL there are % versions of redeem_invitation', v_n; END IF;
  v_res := pg_temp.run(uA, $q$SELECT public.redeem_invitation(p_token_hash => 'verify-257-none')::text$q$);
  IF v_res NOT LIKE 'ERR 22023%' THEN RAISE EXCEPTION 'FAIL a call without an email did not reach the function: %', v_res; END IF;

  -- 2. A platform admin sees every membership, anyone else only their own
  INSERT INTO user_account_memberships (user_id, account_id, role) VALUES (uB, a, 'agent');
  v_res := pg_temp.run(uA, format('SELECT count(*)::text FROM user_account_memberships WHERE account_id = %L AND user_id = %L', b, uB));
  IF v_res <> '0' THEN RAISE EXCEPTION 'FAIL a membership shows in the wrong workspace: %', v_res; END IF;
  INSERT INTO platform_admins (user_id, note) VALUES (uA, 'verify-257');
  INSERT INTO user_account_memberships (user_id, account_id, role) VALUES (uB, b, 'agent');
  v_res := pg_temp.run(uA, format('SELECT count(*)::text FROM user_account_memberships WHERE user_id = %L', uB));
  IF v_res <> '2' THEN RAISE EXCEPTION 'FAIL a platform admin should see both memberships (saw %)', v_res; END IF;

  -- 3. The server's own tables and functions are the server's
  FOREACH k IN ARRAY ARRAY['workspace_mfa_config', 'user_totp', 'mfa_otp_codes', 'mfa_trusted_devices', 'security_events'] LOOP
    v_res := pg_temp.run(uA, format('SELECT count(*)::text FROM %I', k));
    IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a signed-in person could read % (saw %)', k, v_res; END IF;
    v_res := pg_temp.run(NULL, format('SELECT count(*)::text FROM %I', k), 'service_role');
    IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL the server cannot read %: %', k, v_res; END IF;
  END LOOP;
  v_res := pg_temp.run(uA, format($q$SELECT id::text FROM share_issue_token(%L, %L, 't', 'p', 'f.pdf', 1)$q$, a, uA));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a signed-in person called share_issue_token: %', v_res; END IF;
  v_res := pg_temp.run(uA, format($q$SELECT id::text FROM data_room_issue_token(%L, %L, 't')$q$, a, uA));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a signed-in person called data_room_issue_token: %', v_res; END IF;

  v_res := pg_temp.run(uA, format('SELECT public.bootstrap_user_profile(%L)::text', uA));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a signed-in person called bootstrap_user_profile: %', v_res; END IF;
  IF NOT has_function_privilege('service_role', 'public.bootstrap_user_profile(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL the server may not call bootstrap_user_profile';
  END IF;

  -- 4. ...and still work for it, with their search path pinned (they need pgcrypto)
  v_res := pg_temp.run(NULL, format($q$SELECT length(token)::text FROM share_issue_token(%L, %L, 't', 'p', 'f.pdf', 1)$q$, a, uA), 'service_role');
  IF v_res <> '64' THEN RAISE EXCEPTION 'FAIL the server could not issue a share link: %', v_res; END IF;
  v_res := pg_temp.run(NULL, format($q$SELECT length(token)::text FROM data_room_issue_token(%L, %L, 't')$q$, a, uA), 'service_role');
  IF v_res <> '64' THEN RAISE EXCEPTION 'FAIL the server could not issue a data room link: %', v_res; END IF;

  -- 5. The export carries a workspace's own data rooms, and no one-time codes
  IF jsonb_array_length(public.workspace_export_rows(a, 'data_rooms', NULL, 100) -> 'rows') <> 1 THEN RAISE EXCEPTION 'FAIL the export missed the data room'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.workspace_export_manifest()) e
              WHERE e ->> 'table' IN ('share_link_secrets', 'data_room_secrets', 'user_totp', 'mfa_trusted_devices')) THEN
    RAISE EXCEPTION 'FAIL the export lists a table of codes or device secrets';
  END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: one redeem_invitation that takes calls with and without an email; platform admins read every membership and others only their own; the two-factor tables, the link functions and bootstrap_user_profile answer only the server; the export carries data rooms and leaves the codes out';
END
$verify$;
