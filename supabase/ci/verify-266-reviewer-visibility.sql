-- Verify migration 266 (members.view and channels.view-all).
-- Self-contained; run against an empty database or production. Ends in a deliberate error so nothing is kept: "ROLLBACK-OK: ..." means every check passed.
--
-- Proves: every role holds both by default, so nobody loses anything; and an owner can switch both off for one role without touching the others.
DO $verify$
DECLARE
  uOwner  uuid := gen_random_uuid();
  uAdmin  uuid := gen_random_uuid();
  uAgent  uuid := gen_random_uuid();
  uViewer uuid := gen_random_uuid();
  a       uuid;
  v_res   text;
  r       record;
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
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v266-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uOwner, uAdmin, uAgent, uViewer]) u;
  SELECT account_id INTO a FROM profiles WHERE user_id = uOwner;
  UPDATE profiles SET account_id = a, account_role = 'admin'  WHERE user_id = uAdmin;
  UPDATE profiles SET account_id = a, account_role = 'agent'  WHERE user_id = uAgent;
  UPDATE profiles SET account_id = a, account_role = 'viewer' WHERE user_id = uViewer;

  -- 1. Everyone holds both
  FOR r IN SELECT * FROM (VALUES (uOwner, 'owner'), (uAdmin, 'admin'), (uAgent, 'agent'), (uViewer, 'viewer')) AS t(uid, who) LOOP
    v_res := pg_temp.run(r.uid, format($q$SELECT concat_ws(',', has_capability(%1$L, 'members.view')::text, has_capability(%1$L, 'channels.view-all')::text)$q$, a));
    IF v_res <> 'true,true' THEN RAISE EXCEPTION 'FAIL the % holds members.view, channels.view-all: %', r.who, v_res; END IF;
  END LOOP;

  -- 2. Off for one role only
  v_res := pg_temp.run(uOwner, format($q$SELECT set_role_capabilities(%L, 'agent', '{"members.view": false, "channels.view-all": false}'::jsonb)::text$q$, a));
  IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL could not switch them off for agents: %', v_res; END IF;
  FOR r IN SELECT * FROM (VALUES (uAdmin, 'admin', 'true,true'), (uAgent, 'agent', 'false,false'), (uViewer, 'viewer', 'true,true')) AS t(uid, who, want) LOOP
    v_res := pg_temp.run(r.uid, format($q$SELECT concat_ws(',', has_capability(%1$L, 'members.view')::text, has_capability(%1$L, 'channels.view-all')::text)$q$, a));
    IF v_res <> r.want THEN RAISE EXCEPTION 'FAIL after switching agents off, the % holds % (expected %)', r.who, v_res, r.want; END IF;
  END LOOP;

  RAISE EXCEPTION 'ROLLBACK-OK: every role holds members.view and channels.view-all by default, and both can be switched off for one role alone';
END
$verify$;
