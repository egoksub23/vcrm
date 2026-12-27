-- Verify migration 260 (the operator's backup screen). Self-contained; run against an empty database or production. Ends in a deliberate error so
-- nothing is kept: "ROLLBACK-OK: ..." means every check passed. The script that does the work, scripts/halo-backup.sh, is not run here.
DO $verify$
DECLARE
  uOp   uuid := gen_random_uuid();
  uB    uuid := gen_random_uuid();
  old   text := repeat('a', 64);
  new   text := repeat('b', 64);
  v_res text;
  r     record;
  q     text;
  v_id  uuid;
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
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'v260-' || u || '@example.invalid', '{"full_name":"V"}', now()
    FROM unnest(ARRAY[uOp, uB]) u;
  INSERT INTO platform_admins (user_id) VALUES (uOp);
  DELETE FROM backup_requests;
  DELETE FROM backup_snapshots;
  UPDATE backup_settings SET run_at = '02:30', timezone = 'Asia/Kuala_Lumpur', keep_days = 30, alerts_enabled = true, schedule_from = now(), overdue_alerted_at = NULL;

  -- 1. An ordinary owner reaches nothing; the operator reaches the three functions of the screen and nothing else.
  FOREACH q IN ARRAY ARRAY['SELECT platform_backup_overview()::text', 'SELECT platform_backup_request(''manual'')::text',
                           'SELECT platform_backup_configure(''01:00'', 30, true)::text'] LOOP
    v_res := pg_temp.run(uB, q);
    IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a workspace owner ran %: %', q, v_res; END IF;
    v_res := pg_temp.run(NULL, q, 'anon');
    IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL a signed-out caller ran %: %', q, v_res; END IF;
  END LOOP;
  FOREACH q IN ARRAY ARRAY['SELECT count(*)::text FROM backup_requests', 'SELECT count(*)::text FROM backup_settings', 'SELECT count(*)::text FROM backup_snapshots',
                           'SELECT backup_agent_ping()::text', 'SELECT backup_agent_next()::text', 'SELECT backup_alerts_due()::text',
                           'SELECT backup_begin(''manual'')::text', 'SELECT backup_report_snapshots(''[]'', 0)::text'] LOOP
    v_res := pg_temp.run(uOp, q);
    IF v_res NOT LIKE 'ERR 42501%' THEN RAISE EXCEPTION 'FAIL an operator reached % directly: %', q, v_res; END IF;
  END LOOP;

  -- 2. The list of backups follows the store.
  PERFORM backup_report_snapshots(jsonb_build_array(jsonb_build_object('id', old, 'time', now() - interval '1 day'), jsonb_build_object('id', new, 'time', now())), 5);
  IF (SELECT count(*) FROM backup_snapshots) <> 2 THEN RAISE EXCEPTION 'FAIL the list was not taken over'; END IF;

  -- 3. Limits: at most 30 days, the newest stays, no unknown kind, no doubles.
  FOREACH q IN ARRAY ARRAY['SELECT platform_backup_configure(''01:00'', 31, true)::text', 'SELECT platform_backup_configure(''01:00'', 6, true)::text',
                           format('SELECT platform_backup_request(''remove'', %L)::text', new), 'SELECT platform_backup_request(''remove'', ''nope'')::text',
                           format('SELECT platform_backup_request(''restore'', %L)::text', old), 'SELECT platform_backup_request(''scheduled'')::text',
                           'SELECT platform_backup_request(''keep_newest'', NULL, 0)::text'] LOOP
    v_res := pg_temp.run(uOp, q);
    IF v_res NOT LIKE 'ERR 22023%' THEN RAISE EXCEPTION 'FAIL % was not refused: %', q, v_res; END IF;
  END LOOP;
  v_res := pg_temp.run(uOp, format('SELECT platform_backup_request(''remove'', %L)::text', old));
  IF v_res LIKE 'ERR%' THEN RAISE EXCEPTION 'FAIL an older backup could not be removed: %', v_res; END IF;
  v_res := pg_temp.run(uOp, format('SELECT platform_backup_request(''remove'', %L)::text', old));
  IF v_res NOT LIKE 'ERR 23505%' THEN RAISE EXCEPTION 'FAIL the same request twice: %', v_res; END IF;

  -- 4. The server takes it, does it, and the backup is gone from the list.
  SELECT * INTO r FROM backup_agent_next();
  IF r.kind IS DISTINCT FROM 'remove' OR r.snapshot_id IS DISTINCT FROM old THEN RAISE EXCEPTION 'FAIL the request was not handed out: %', r; END IF;
  PERFORM backup_report_snapshots(jsonb_build_array(jsonb_build_object('id', new, 'time', now())), 4);
  PERFORM backup_finish(r.id, true, 'removed');
  IF EXISTS (SELECT 1 FROM backup_snapshots WHERE id = old) THEN RAISE EXCEPTION 'FAIL a removed backup is still listed'; END IF;

  -- 5. The schedule: nothing at once after a change, one run per night, and something cut off is a failure.
  IF EXISTS (SELECT 1 FROM backup_agent_next()) THEN RAISE EXCEPTION 'FAIL a backup started before its time'; END IF;
  UPDATE backup_settings SET schedule_from = now() - interval '3 days';
  SELECT * INTO r FROM backup_agent_next();
  IF r.kind IS DISTINCT FROM 'scheduled' THEN RAISE EXCEPTION 'FAIL the night was not run'; END IF;
  IF EXISTS (SELECT 1 FROM backup_agent_next()) THEN RAISE EXCEPTION 'FAIL the same night ran twice'; END IF;
  IF (SELECT status FROM backup_requests WHERE id = r.id) <> 'failed' THEN RAISE EXCEPTION 'FAIL a job that was cut off is not marked'; END IF;

  -- 6. Emails: the failure is due once, only to operators, and not while emails are off.
  IF jsonb_array_length(backup_alerts_due() -> 'failures') <> 1 THEN RAISE EXCEPTION 'FAIL the failure is not due: %', backup_alerts_due(); END IF;
  IF NOT backup_alerts_due() -> 'recipients' ? ('v260-' || uOp || '@example.invalid') OR backup_alerts_due() -> 'recipients' ? ('v260-' || uB || '@example.invalid') THEN
    RAISE EXCEPTION 'FAIL wrong recipients: %', backup_alerts_due();
  END IF;
  UPDATE backup_settings SET alerts_enabled = false;
  IF jsonb_array_length(backup_alerts_due() -> 'failures') <> 0 THEN RAISE EXCEPTION 'FAIL emails are off but one is due'; END IF;
  UPDATE backup_settings SET alerts_enabled = true;
  PERFORM backup_alerts_sent(ARRAY[r.id], false);
  IF jsonb_array_length(backup_alerts_due() -> 'failures') <> 0 THEN RAISE EXCEPTION 'FAIL the same failure would be emailed twice'; END IF;
  UPDATE backup_snapshots SET taken_at = now() - interval '27 hours';
  IF NOT (backup_alerts_due() ->> 'overdue')::boolean THEN RAISE EXCEPTION 'FAIL a missing backup is not noticed'; END IF;
  PERFORM backup_alerts_sent('{}', true);
  IF (backup_alerts_due() ->> 'overdue')::boolean THEN RAISE EXCEPTION 'FAIL a missing backup would be emailed every hour'; END IF;

  -- 7. A finished backup records which workspaces it holds, and the overview counts them.
  v_id := backup_begin('manual');
  PERFORM backup_finish(v_id, true, 'ok', new, jsonb_build_object('contacts', 1, 'workspace_ids', (SELECT jsonb_agg(account_id) FROM profiles WHERE user_id = uB)));
  v_res := pg_temp.run(uOp, format('SELECT (SELECT w ->> ''backups'' FROM jsonb_array_elements(platform_backup_overview() -> ''workspaces'') w WHERE w ->> ''id'' = %L)',
                                   (SELECT account_id FROM profiles WHERE user_id = uB)));
  IF v_res <> '1' THEN RAISE EXCEPTION 'FAIL the workspace is not counted in its backup: %', v_res; END IF;

  RAISE EXCEPTION 'ROLLBACK-OK: only a platform operator reads or asks, and only through the screen''s functions; at most 30 days; the newest backup stays; one run a night; failures and missing backups are due an email once; workspaces are counted';
END
$verify$;
