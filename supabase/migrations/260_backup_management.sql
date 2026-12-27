-- ============================================================
-- 260_backup_management.sql
--
-- Settings > Platform > Backups: a platform operator sees the backups, sets the schedule, and asks for a backup, a restore check or a removal.
--
-- The web app never runs anything on the server. It writes a REQUEST here; scripts/halo-backup.sh, started every minute by the server's cron
-- ("agent"), takes the request, does it and writes back what happened. The backup password and the backups themselves stay out of reach of the
-- app and of this database.
--
--   backup_settings    one row: when, how long to keep, emails on or off, when the agent was last seen
--   backup_requests    what was asked for or ran, by whom, and the outcome
--   backup_snapshots   the backups that exist, as the agent last listed them (counts and workspace ids, no customer data)
--
-- The three tables are platform wide, not a workspace's. Nobody reaches them directly: the platform_backup_* functions check for a platform
-- admin, and the backup_* ones are for the server only.
--
-- Rules kept here, whatever the screen sends: kept 7 to 30 days (the privacy page promises removal within 45, and the hosting provider's own
-- copies add about two weeks), and the newest backup cannot be removed (the script checks that again against the store itself).
--
-- Idempotent.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.backup_settings (
  id                  BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  run_at              TIME NOT NULL DEFAULT '02:30',
  timezone            TEXT NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
  keep_days           INTEGER NOT NULL DEFAULT 30 CHECK (keep_days BETWEEN 7 AND 30),
  alerts_enabled      BOOLEAN NOT NULL DEFAULT true,
  -- a scheduled moment before this is not caught up on: set when the time changes, so a new time never starts a backup at once
  schedule_from       TIMESTAMPTZ NOT NULL DEFAULT now(),
  agent_seen_at       TIMESTAMPTZ,
  store_mb            INTEGER,
  overdue_alerted_at  TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL
);
INSERT INTO public.backup_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.backup_requests (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          TEXT NOT NULL CHECK (kind IN ('scheduled', 'manual', 'check', 'remove', 'keep_newest')),
  snapshot_id   TEXT CHECK (snapshot_id ~ '^[0-9a-f]{64}$'),
  keep_count    INTEGER CHECK (keep_count BETWEEN 1 AND 30),
  slot          TIMESTAMPTZ UNIQUE,   -- the scheduled moment, so one night never runs twice
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ok', 'failed')),
  message       TEXT,
  requested_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  alerted_at    TIMESTAMPTZ,
  CHECK (kind <> 'remove' OR snapshot_id IS NOT NULL),
  CHECK (kind <> 'keep_newest' OR keep_count IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS backup_requests_recent ON public.backup_requests (requested_at DESC);
CREATE INDEX IF NOT EXISTS backup_requests_open ON public.backup_requests (requested_at) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS public.backup_snapshots (
  id             TEXT PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  taken_at       TIMESTAMPTZ NOT NULL,
  kind           TEXT CHECK (kind IN ('scheduled', 'manual')),
  facts          JSONB,      -- {"workspaces":2,"contacts":136,...}
  workspace_ids  UUID[],     -- NULL: not known (made before this migration and not checked since)
  checked_at     TIMESTAMPTZ,
  check_ok       BOOLEAN
);

ALTER TABLE public.backup_settings  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_requests  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_snapshots ENABLE ROW LEVEL SECURITY;
-- No policies: only the functions below touch them.
REVOKE ALL ON public.backup_settings, public.backup_requests, public.backup_snapshots FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- For the operator's screen
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_backup_overview()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.platform_require_admin();
  RETURN jsonb_build_object(
    'settings', (SELECT jsonb_build_object('run_at', to_char(run_at, 'HH24:MI'), 'timezone', timezone, 'keep_days', keep_days,
                                           'alerts_enabled', alerts_enabled, 'agent_seen_at', agent_seen_at, 'store_mb', store_mb)
                   FROM backup_settings WHERE id),
    'snapshots', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'taken_at', s.taken_at, 'kind', s.kind, 'facts', s.facts,
                                                               'checked_at', s.checked_at, 'check_ok', s.check_ok) ORDER BY s.taken_at DESC)
                             FROM backup_snapshots s), '[]'::jsonb),
    'requests', COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.requested_at DESC)
                            FROM (SELECT r.id, r.kind, r.snapshot_id, r.keep_count, r.status, r.message, r.requested_at, r.started_at, r.finished_at,
                                         u.email AS requested_by
                                    FROM backup_requests r LEFT JOIN auth.users u ON u.id = r.requested_by
                                   ORDER BY r.requested_at DESC LIMIT 20) q), '[]'::jsonb),
    'workspaces', COALESCE((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.name)
                              FROM (SELECT a.id, a.name,
                                           (SELECT count(*) FROM backup_snapshots s WHERE a.id = ANY (s.workspace_ids)) AS backups,
                                           (SELECT max(s.taken_at) FROM backup_snapshots s WHERE a.id = ANY (s.workspace_ids)) AS newest,
                                           (SELECT min(s.taken_at) FROM backup_snapshots s WHERE a.id = ANY (s.workspace_ids)) AS oldest
                                      FROM accounts a) w), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.platform_backup_configure(p_run_at TIME, p_keep_days INTEGER, p_alerts BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.platform_require_admin();
  IF p_run_at IS NULL OR p_keep_days IS NULL OR p_alerts IS NULL OR p_keep_days NOT BETWEEN 7 AND 30 THEN
    RAISE EXCEPTION 'A time, 7 to 30 days and an email choice are required' USING ERRCODE = '22023';
  END IF;
  UPDATE backup_settings
     SET schedule_from = CASE WHEN run_at IS DISTINCT FROM p_run_at THEN now() ELSE schedule_from END,
         run_at = p_run_at, keep_days = p_keep_days, alerts_enabled = p_alerts, updated_at = now(), updated_by = auth.uid()
   WHERE id;
END;
$$;

CREATE OR REPLACE FUNCTION public.platform_backup_request(p_kind TEXT, p_snapshot TEXT DEFAULT NULL, p_keep INTEGER DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM public.platform_require_admin();
  IF p_kind IS NULL OR p_kind NOT IN ('manual', 'check', 'remove', 'keep_newest') THEN
    RAISE EXCEPTION 'Unknown request' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'keep_newest' AND (p_keep IS NULL OR p_keep NOT BETWEEN 1 AND 30) THEN
    RAISE EXCEPTION 'Keep between 1 and 30 backups' USING ERRCODE = '22023';
  END IF;
  -- one at a time: the same button pressed twice, or by two people, is one request
  PERFORM 1 FROM backup_settings WHERE id FOR UPDATE;
  IF p_kind IN ('check', 'remove') THEN
    IF NOT EXISTS (SELECT 1 FROM backup_snapshots WHERE id = p_snapshot) THEN
      RAISE EXCEPTION 'That backup no longer exists' USING ERRCODE = '22023';
    END IF;
    IF p_kind = 'remove' AND p_snapshot = (SELECT id FROM backup_snapshots ORDER BY taken_at DESC LIMIT 1) THEN
      RAISE EXCEPTION 'The newest backup is always kept' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM backup_requests
              WHERE status IN ('queued', 'running') AND kind = p_kind
                AND (p_kind NOT IN ('check', 'remove') OR snapshot_id = p_snapshot)) THEN
    RAISE EXCEPTION 'This is already waiting or running' USING ERRCODE = '23505';
  END IF;
  INSERT INTO backup_requests (kind, snapshot_id, keep_count, requested_by)
  VALUES (p_kind, CASE WHEN p_kind IN ('check', 'remove') THEN p_snapshot END, CASE WHEN p_kind = 'keep_newest' THEN p_keep END, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_backup_overview() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.platform_backup_configure(TIME, INTEGER, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.platform_backup_request(TEXT, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_backup_overview() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_backup_configure(TIME, INTEGER, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_backup_request(TEXT, TEXT, INTEGER) TO authenticated, service_role;

-- ------------------------------------------------------------
-- For scripts/halo-backup.sh, which connects as the database's owner
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backup_agent_ping()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE backup_settings SET agent_seen_at = now() WHERE id;
$$;

-- The next thing to do, or no row. The caller holds the script's lock, so whatever is still "running" was cut off (a restart, a full disk).
CREATE OR REPLACE FUNCTION public.backup_agent_next()
RETURNS TABLE (id UUID, kind TEXT, snapshot_id TEXT, keep_count INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  s      backup_settings%ROWTYPE;
  v_slot TIMESTAMPTZ;
BEGIN
  SELECT * INTO s FROM backup_settings b WHERE b.id FOR UPDATE;
  UPDATE backup_requests r SET status = 'failed', finished_at = now(), message = 'It was cut off before it finished' WHERE r.status = 'running';

  -- the last scheduled moment that has passed
  v_slot := ((now() AT TIME ZONE s.timezone)::date + s.run_at) AT TIME ZONE s.timezone;
  IF v_slot > now() THEN
    v_slot := (((now() AT TIME ZONE s.timezone)::date - 1) + s.run_at) AT TIME ZONE s.timezone;
  END IF;
  IF v_slot > s.schedule_from AND NOT EXISTS (SELECT 1 FROM backup_requests r WHERE r.slot >= v_slot) THEN
    INSERT INTO backup_requests (kind, slot) VALUES ('scheduled', v_slot);
  END IF;

  RETURN QUERY
    UPDATE backup_requests r SET status = 'running', started_at = now()
     WHERE r.id = (SELECT q.id FROM backup_requests q WHERE q.status = 'queued' ORDER BY (q.kind = 'scheduled') DESC, q.requested_at LIMIT 1)
    RETURNING r.id, r.kind, r.snapshot_id, r.keep_count;
END;
$$;

-- A backup or check started by hand on the server, so that it shows on the screen too.
CREATE OR REPLACE FUNCTION public.backup_begin(p_kind TEXT, p_snapshot TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO backup_requests (kind, snapshot_id, status, started_at) VALUES (p_kind, p_snapshot, 'running', now()) RETURNING id;
$$;

-- What the store holds now: restic's own list. A backup that is not in it is gone.
CREATE OR REPLACE FUNCTION public.backup_report_snapshots(p_list JSONB, p_store_mb INTEGER)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF jsonb_typeof(p_list) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'not a list of backups' USING ERRCODE = '22023';
  END IF;
  INSERT INTO backup_snapshots (id, taken_at)
  SELECT e ->> 'id', (e ->> 'time')::timestamptz FROM jsonb_array_elements(p_list) e
  ON CONFLICT (id) DO UPDATE SET taken_at = EXCLUDED.taken_at;
  DELETE FROM backup_snapshots s WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_list) e WHERE e ->> 'id' = s.id);
  UPDATE backup_settings SET store_mb = p_store_mb WHERE id;
END;
$$;

CREATE OR REPLACE FUNCTION public.backup_finish(p_id UUID, p_ok BOOLEAN, p_message TEXT, p_snapshot TEXT DEFAULT NULL, p_facts JSONB DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r backup_requests%ROWTYPE;
  v_ids UUID[];
BEGIN
  UPDATE backup_requests q
     SET status = CASE WHEN p_ok THEN 'ok' ELSE 'failed' END, finished_at = now(), message = left(p_message, 500),
         snapshot_id = COALESCE(q.snapshot_id, p_snapshot)
   WHERE q.id = p_id RETURNING * INTO r;
  IF NOT FOUND THEN RETURN; END IF;

  IF p_facts IS NOT NULL THEN
    SELECT COALESCE(array_agg(e::uuid), '{}') INTO v_ids FROM jsonb_array_elements_text(p_facts -> 'workspace_ids') e;
  END IF;
  IF r.kind IN ('scheduled', 'manual') AND p_ok THEN
    UPDATE backup_snapshots s SET kind = r.kind, facts = p_facts - 'workspace_ids', workspace_ids = v_ids WHERE s.id = r.snapshot_id;
  ELSIF r.kind = 'check' THEN
    UPDATE backup_snapshots s
       SET checked_at = now(), check_ok = p_ok, facts = COALESCE(p_facts - 'workspace_ids', s.facts), workspace_ids = COALESCE(v_ids, s.workspace_ids)
     WHERE s.id = r.snapshot_id;
  END IF;

  -- Once a week, prove that the night's backup loads.
  IF r.kind = 'scheduled' AND p_ok AND r.snapshot_id IS NOT NULL
     AND extract(dow FROM r.slot AT TIME ZONE (SELECT timezone FROM backup_settings WHERE id)) = 0 THEN
    INSERT INTO backup_requests (kind, snapshot_id) VALUES ('check', r.snapshot_id);
  END IF;
  DELETE FROM backup_requests WHERE requested_at < now() - interval '90 days';
END;
$$;

-- ------------------------------------------------------------
-- For the app's hourly job that sends the emails
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backup_alerts_due()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'failures', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'message', r.message, 'finished_at', r.finished_at) ORDER BY r.finished_at)
                            FROM backup_requests r
                           WHERE s.alerts_enabled AND r.status = 'failed' AND r.kind IN ('scheduled', 'check') AND r.alerted_at IS NULL), '[]'::jsonb),
    -- A night that never happened leaves no failed row: say so when the newest backup is over 26 hours old, at most once a day.
    'overdue', s.alerts_enabled AND n.newest < now() - interval '26 hours'
               AND (s.overdue_alerted_at IS NULL OR s.overdue_alerted_at < now() - interval '23 hours'),
    'newest', (SELECT max(taken_at) FROM backup_snapshots),
    'timezone', s.timezone,
    'recipients', COALESCE((SELECT jsonb_agg(u.email) FROM platform_admins p JOIN auth.users u ON u.id = p.user_id WHERE u.email IS NOT NULL), '[]'::jsonb))
  FROM backup_settings s,
       LATERAL (SELECT GREATEST((SELECT max(taken_at) FROM backup_snapshots), s.schedule_from) AS newest) n
  WHERE s.id;
$$;

CREATE OR REPLACE FUNCTION public.backup_alerts_sent(p_ids UUID[], p_overdue BOOLEAN)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE backup_requests SET alerted_at = now() WHERE id = ANY (p_ids);
  UPDATE backup_settings SET overdue_alerted_at = now() WHERE id AND p_overdue;
$$;

REVOKE ALL ON FUNCTION public.backup_agent_ping() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_agent_next() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_begin(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_report_snapshots(JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_finish(UUID, BOOLEAN, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_alerts_due() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_alerts_sent(UUID[], BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backup_alerts_due() TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_alerts_sent(UUID[], BOOLEAN) TO service_role;
