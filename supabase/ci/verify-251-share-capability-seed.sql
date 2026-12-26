-- Verify migration 251 (Secure Share's permissions in the catalogue, and the AI Agents page for owner and admin only).
-- Self-contained; run against an empty database or production. Ends in a deliberate error so nothing is kept: "ROLLBACK-OK: ..." means every check passed.
--
-- Proves: in a new workspace the owner, an admin and an agent hold menu.share and share.send and a viewer does not; menu.agents is the owner's and an
-- admin's; a role that was given menu.agents by hand keeps it; a viewer cannot be given share.send; and 198's policies follow share.send for real.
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
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v251-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uOwner, uAdmin, uAgent, uViewer]) u;
  SELECT account_id INTO a FROM profiles WHERE user_id = uOwner;
  UPDATE profiles SET account_id = a, account_role = 'admin'  WHERE user_id = uAdmin;
  UPDATE profiles SET account_id = a, account_role = 'agent'  WHERE user_id = uAgent;
  UPDATE profiles SET account_id = a, account_role = 'viewer' WHERE user_id = uViewer;

  -- 1. The defaults, as each person sees them
  FOR r IN
    SELECT * FROM (VALUES
      (uOwner,  'owner',  'true',  'true',  'true'),
      (uAdmin,  'admin',  'true',  'true',  'true'),
      (uAgent,  'agent',  'true',  'true',  'false'),
      (uViewer, 'viewer', 'false', 'false', 'false')
    ) AS t(uid, who, menu_share, share_send, menu_agents)
  LOOP
    v_res := pg_temp.run(r.uid, format($q$SELECT concat_ws(',', has_capability(%1$L, 'menu.share')::text, has_capability(%1$L, 'share.send')::text, has_capability(%1$L, 'menu.agents')::text)$q$, a));
    IF v_res <> concat_ws(',', r.menu_share, r.share_send, r.menu_agents) THEN
      RAISE EXCEPTION 'FAIL menu.share, share.send, menu.agents for the % are % (expected %)', r.who, v_res, concat_ws(',', r.menu_share, r.share_send, r.menu_agents);
    END IF;
  END LOOP;

  -- 2. An agent may be given menu.agents by hand; a viewer can be given neither
  v_res := pg_temp.run(uOwner, format($q$SELECT set_role_capabilities(%L, 'agent', '{"menu.agents": true}'::jsonb)::text$q$, a));
  IF v_res LIKE 'ERR%' OR pg_temp.run(uAgent, format($q$SELECT has_capability(%L, 'menu.agents')::text$q$, a)) <> 'true' THEN
    RAISE EXCEPTION 'FAIL an agent could not be given menu.agents: %', v_res;
  END IF;
  v_res := pg_temp.run(uOwner, format($q$SELECT set_role_capabilities(%L, 'viewer', '{"share.send": true}'::jsonb)::text$q$, a));
  IF v_res NOT LIKE 'ERR 22023%' THEN RAISE EXCEPTION 'FAIL a viewer was given share.send: %', v_res; END IF;

  -- 3. The policies of 198 follow share.send: an agent creates a link, a viewer cannot
  v_res := pg_temp.run(uAgent, format($q$INSERT INTO share_links (account_id, created_by, title, file_path, file_name, file_size, token, token_hash) VALUES (%L, %L, 't', 'p', 'f.pdf', 1, 'v251-a', 'v251-a')$q$, a, uAgent));
  IF v_res <> 'OK' THEN RAISE EXCEPTION 'FAIL an agent could not create a share link: %', v_res; END IF;
  v_res := pg_temp.run(uViewer, format($q$INSERT INTO share_links (account_id, created_by, title, file_path, file_name, file_size, token, token_hash) VALUES (%L, %L, 't', 'p', 'f.pdf', 1, 'v251-v', 'v251-v')$q$, a, uViewer));
  IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a viewer created a share link: %', v_res; END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: menu.share and share.send are held by owner, admin and agent and never a viewer; menu.agents by owner and admin, and by a role given it by hand; the share link policies follow share.send';
END
$verify$;
