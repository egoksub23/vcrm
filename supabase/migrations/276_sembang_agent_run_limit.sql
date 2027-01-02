-- ============================================================
-- 276: how many messages outside agents may post in a row, per channel
-- (follows 269, which allowed six). NULL means the default, now twenty. A
-- channel can set 1 to 50; the stop cannot be removed, as it is what ends a
-- loop between two agents.
-- ============================================================

ALTER TABLE public.sembang_channels ADD COLUMN IF NOT EXISTS agent_run_limit INT;
ALTER TABLE public.sembang_channels DROP CONSTRAINT IF EXISTS sembang_channels_agent_run_limit_check;
ALTER TABLE public.sembang_channels ADD CONSTRAINT sembang_channels_agent_run_limit_check
  CHECK (agent_run_limit BETWEEN 1 AND 50);

-- Where a channel stands: its limit, and the agent posts since a person last wrote.
CREATE OR REPLACE FUNCTION public.sembang_agent_run(p_channel_id UUID, p_default INT DEFAULT 20)
RETURNS TABLE (run_limit INT, used INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE(c.agent_run_limit, p_default),
         (SELECT count(*)::INT
            FROM public.sembang_messages x
           WHERE x.channel_id = c.id AND x.agent_id IS NOT NULL
             AND x.created_at > COALESCE(
                   (SELECT max(h.created_at) FROM public.sembang_messages h
                     WHERE h.channel_id = c.id AND h.author_id IS NOT NULL AND h.deleted_at IS NULL),
                   '-infinity'::TIMESTAMPTZ))
    FROM public.sembang_channels c
   WHERE c.id = p_channel_id;
$$;

-- 269's function, now asking the channel for its limit. p_max_run is the default where a channel has none.
CREATE OR REPLACE FUNCTION public.sembang_agent_post(p_key_hash TEXT, p_body TEXT, p_max_run INT DEFAULT 20)
RETURNS TABLE (result TEXT, message_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  s   RECORD;
  r   RECORD;
  new_id UUID;
BEGIN
  SELECT * INTO s FROM public.sembang_agent_session(p_key_hash);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unauthorized'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  -- one agent post at a time in a channel, so two cannot both be the last allowed one
  PERFORM pg_advisory_xact_lock(hashtextextended(s.channel_id::TEXT, 269));
  SELECT * INTO r FROM public.sembang_agent_run(s.channel_id, p_max_run);
  IF r.used >= r.run_limit THEN
    RETURN QUERY SELECT 'needs_person'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  INSERT INTO public.sembang_messages (channel_id, account_id, author_id, body, mentions, agent_id, bot_name, created_at)
  VALUES (s.channel_id, s.account_id, NULL, p_body, '[]'::JSONB, s.agent_id, s.agent_name, clock_timestamp())
  RETURNING id INTO new_id;
  RETURN QUERY SELECT 'ok'::TEXT, new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sembang_agent_run(UUID, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sembang_agent_post(TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sembang_agent_run(UUID, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.sembang_agent_post(TEXT, TEXT, INT) TO service_role;
