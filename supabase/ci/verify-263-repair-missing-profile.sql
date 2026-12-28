-- Verify migration 263. Self-contained; run against an empty database or production. Ends in a deliberate error so nothing is kept:
-- "ROLLBACK-OK: ..." means every check passed.
--
-- Proves: a login whose profile could not be created gets a workspace it owns and a profile with its name and email; a second call changes
-- nothing; that person can then accept an invitation; a workspace the login already owns is used again; a profile that exists is left alone;
-- a visitor without an email, a deleted login and an unknown one are refused and get nothing; only the server may call the function.
DO $verify$
DECLARE
  uOwner uuid := gen_random_uuid();   -- invites the others
  uLost  uuid := gen_random_uuid();   -- signed up, but the profile was not created
  uNoNam uuid := gen_random_uuid();   -- the same, without a name, and with a workspace that was left behind
  uVisit uuid := gen_random_uuid();   -- a chat widget visitor
  uGone  uuid := gen_random_uuid();   -- a deleted login
  u      uuid;
  acctO  uuid;
  acctL  uuid;
  v_res  uuid;
  p      public.profiles%ROWTYPE;
BEGIN
  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    UPDATE public.platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup';
  END IF;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at)
  VALUES (uOwner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v263-o-' || uOwner || '@example.invalid', '{"full_name":"Inviter"}', now());
  SELECT account_id INTO acctO FROM profiles WHERE user_id = uOwner;

  -- Make handle_new_user fail the way it can in real life: something under it raises, and only the login is kept.
  CREATE FUNCTION pg_temp.refuse() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'verify-263'; END $f$;
  CREATE TRIGGER verify_263_refuse BEFORE INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse();
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at, deleted_at, is_anonymous)
  VALUES
    (uLost,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v263-l-' || uLost  || '@example.invalid', '{"full_name":"Lost Person"}', now(), NULL, false),
    (uNoNam, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v263-n-' || uNoNam || '@example.invalid', '{}', NULL, NULL, false),
    (uVisit, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, '{}', NULL, NULL, true),
    (uGone,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v263-g-' || uGone  || '@example.invalid', '{}', now(), now(), false);
  DROP TRIGGER verify_263_refuse ON public.profiles;
  IF EXISTS (SELECT 1 FROM profiles WHERE user_id IN (uLost, uNoNam, uVisit, uGone)) THEN
    RAISE EXCEPTION 'FAIL a login has a profile already, so this test would prove nothing';
  END IF;

  -- 1. The profile and workspace are created; the login's own name wins; a second call changes nothing
  PERFORM public.bootstrap_user_profile(uLost, 'Name from the caller');
  SELECT * INTO p FROM profiles WHERE user_id = uLost;
  IF p.full_name IS DISTINCT FROM 'Lost Person' OR p.email IS DISTINCT FROM 'v263-l-' || uLost || '@example.invalid' OR p.account_role <> 'owner' THEN
    RAISE EXCEPTION 'FAIL the repaired profile is wrong: %', to_jsonb(p);
  END IF;
  acctL := p.account_id;
  IF NOT EXISTS (SELECT 1 FROM accounts WHERE id = acctL AND owner_user_id = uLost AND name = 'Lost Person') THEN
    RAISE EXCEPTION 'FAIL the person does not own the new workspace';
  END IF;
  PERFORM public.bootstrap_user_profile(uLost, 'Again');
  IF (SELECT count(*) FROM profiles WHERE user_id = uLost AND account_id = acctL AND full_name = 'Lost Person') <> 1
     OR (SELECT count(*) FROM accounts WHERE owner_user_id = uLost) <> 1 THEN
    RAISE EXCEPTION 'FAIL a second call changed something';
  END IF;

  -- 2. That person accepts an invitation
  INSERT INTO account_invitations (account_id, token_hash, role, created_by_user_id, expires_at, email)
  VALUES (acctO, 'verify-263', 'agent', uOwner, now() + interval '7 days', 'v263-l-' || uLost || '@example.invalid');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', uLost, 'role', 'authenticated')::text, true);
  v_res := public.redeem_invitation('verify-263');
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_res IS DISTINCT FROM acctO OR NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = uLost AND account_id = acctO AND account_role = 'agent') THEN
    RAISE EXCEPTION 'FAIL the repaired login could not join the workspace that invited it';
  END IF;
  -- ...and a repair after joining leaves the membership alone
  PERFORM public.bootstrap_user_profile(uLost);
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = uLost AND account_id = acctO AND account_role = 'agent') OR EXISTS (SELECT 1 FROM accounts WHERE owner_user_id = uLost) THEN
    RAISE EXCEPTION 'FAIL a member was moved or given a second workspace';
  END IF;

  -- 3. No name, email passed as the name, workspace left behind: that workspace is used, and the name stays empty
  INSERT INTO accounts (name, owner_user_id) VALUES ('Left behind', uNoNam) RETURNING id INTO acctL;
  PERFORM public.bootstrap_user_profile(uNoNam, 'V263-n-' || uNoNam || '@example.invalid');
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = uNoNam AND account_id = acctL AND full_name = '') THEN
    RAISE EXCEPTION 'FAIL the workspace the login owns was not used, or the email became its name';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = uNoNam AND email_confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'FAIL the repair confirmed an email';
  END IF;

  -- 4. Refused, with nothing created
  FOREACH u IN ARRAY ARRAY[uVisit, uGone, gen_random_uuid()] LOOP
    BEGIN
      PERFORM public.bootstrap_user_profile(u, 'Nobody');
      RAISE EXCEPTION 'FAIL a visitor, deleted or unknown login was given a profile';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    IF EXISTS (SELECT 1 FROM accounts WHERE owner_user_id = u) THEN RAISE EXCEPTION 'FAIL a refused login has a workspace'; END IF;
  END LOOP;

  -- 5. Privileges and search path as 257 set them
  IF has_function_privilege('anon', 'public.bootstrap_user_profile(uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bootstrap_user_profile(uuid, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.bootstrap_user_profile(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL bootstrap_user_profile is not callable by exactly the server';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.bootstrap_user_profile(uuid, text)'::regprocedure AND prosecdef AND proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION 'FAIL bootstrap_user_profile has no pinned search path';
  END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: a login without a profile gets its own workspace and profile once, and can accept an invitation; a workspace it already owns is used; members are left alone; visitors, deleted and unknown logins are refused; only the server may call it';
END
$verify$;
