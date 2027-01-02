-- ============================================================
-- 269_sembang_agents.sql
--
-- Outside AI agents in a private Sembang channel. Each has its own key, tied to one channel and to one person (its owner). Only the server reaches
-- these rows: RLS is on with no policy, and the two functions an agent's key leads to decide for themselves whether the key is still good.
-- Idempotent.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.sembang_agents (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel_id     UUID NOT NULL REFERENCES public.sembang_channels(id) ON DELETE CASCADE,
  owner_user_id  UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name           TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  key_hash       TEXT UNIQUE,
  key_prefix     TEXT,
  key_expires_at TIMESTAMPTZ,
  created_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at   TIMESTAMPTZ,
  removed_at     TIMESTAMPTZ,
  removed_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS sembang_agents_name ON public.sembang_agents (channel_id, lower(name)) WHERE removed_at IS NULL;

ALTER TABLE public.sembang_agents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sembang_agents FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.sembang_agents TO service_role;

ALTER TABLE public.sembang_messages ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES public.sembang_agents(id) ON DELETE SET NULL;

-- 233's rule, plus: nobody signed in can pass a post off as an agent's.
DROP POLICY IF EXISTS sembang_messages_insert ON public.sembang_messages;
CREATE POLICY sembang_messages_insert ON public.sembang_messages FOR INSERT WITH CHECK (
  public.has_capability(account_id, 'menu.sembang')
  AND author_id = auth.uid()
  AND sender_type = 'user'
  AND agent_id IS NULL
  AND public.is_sembang_channel_member(channel_id)
);

-- The agent a key belongs to, or no row when the key may no longer be used.
CREATE OR REPLACE FUNCTION public.sembang_agent_session(p_key_hash TEXT)
RETURNS TABLE (agent_id UUID, account_id UUID, channel_id UUID, agent_name TEXT, channel_name TEXT, owner_name TEXT, since TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT a.id, a.account_id, a.channel_id, a.name, c.name, COALESCE(NULLIF(p.full_name, ''), p.email), a.created_at
    FROM public.sembang_agents a
    JOIN public.sembang_channels c ON c.id = a.channel_id AND c.account_id = a.account_id
    JOIN public.sembang_channel_members m ON m.channel_id = a.channel_id AND m.user_id = a.owner_user_id
    JOIN public.profiles p ON p.user_id = a.owner_user_id AND p.account_id = a.account_id
    LEFT JOIN public.account_platform ap ON ap.account_id = a.account_id
   WHERE a.key_hash = p_key_hash
     AND a.removed_at IS NULL
     AND a.key_expires_at > now()
     AND c.is_private AND NOT c.is_dm AND c.archived_at IS NULL
     AND COALESCE(ap.status, 'active') <> 'suspended'
     AND public.person_has_capability(a.account_id, a.owner_user_id, 'menu.sembang');
$$;

-- Post as the agent. result: 'ok', 'unauthorized', or 'needs_person' (p_max_run agent posts since a person last wrote).
CREATE OR REPLACE FUNCTION public.sembang_agent_post(p_key_hash TEXT, p_body TEXT, p_max_run INT DEFAULT 6)
RETURNS TABLE (result TEXT, message_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  s   RECORD;
  run INT;
  new_id UUID;
BEGIN
  SELECT * INTO s FROM public.sembang_agent_session(p_key_hash);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unauthorized'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  -- one agent post at a time in a channel, so two cannot both be the last allowed one
  PERFORM pg_advisory_xact_lock(hashtextextended(s.channel_id::TEXT, 269));
  SELECT count(*) INTO run
    FROM public.sembang_messages x
   WHERE x.channel_id = s.channel_id AND x.agent_id IS NOT NULL
     AND x.created_at > COALESCE(
           (SELECT max(h.created_at) FROM public.sembang_messages h
             WHERE h.channel_id = s.channel_id AND h.author_id IS NOT NULL AND h.deleted_at IS NULL),
           '-infinity'::TIMESTAMPTZ);
  IF run >= p_max_run THEN
    RETURN QUERY SELECT 'needs_person'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  INSERT INTO public.sembang_messages (channel_id, account_id, author_id, body, mentions, agent_id, bot_name, created_at)
  VALUES (s.channel_id, s.account_id, NULL, p_body, '[]'::JSONB, s.agent_id, s.agent_name, clock_timestamp())
  RETURNING id INTO new_id;
  RETURN QUERY SELECT 'ok'::TEXT, new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sembang_agent_session(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sembang_agent_post(TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sembang_agent_session(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.sembang_agent_post(TEXT, TEXT, INT) TO service_role;

-- A workspace export never carries agent keys. 257's list plus this table.
CREATE OR REPLACE FUNCTION public.workspace_export_excluded()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT ARRAY[
    'jira_connection_secrets', 'oauth_pending_connections', 'tiktok_oauth_states',
    'widget_verification_codes', 'vircle_chat_events', 'ai_knowledge_chunks',
    'account_usage_daily',
    'share_link_secrets', 'data_room_secrets', 'user_totp', 'mfa_trusted_devices',
    'sembang_agents'
  ];
$$;

-- A post with no signed-in author (an agent's, a webhook's, Halo AI's) counts as unread. 235's function with that one line changed.
CREATE OR REPLACE FUNCTION public.list_sembang_channels_for_current_user(p_account_id UUID)
RETURNS TABLE (
  id UUID, name TEXT, topic TEXT, is_private BOOLEAN, is_dm BOOLEAN,
  created_by UUID, created_at TIMESTAMPTZ,
  member_role TEXT, last_read_at TIMESTAMPTZ, unread_count BIGINT,
  last_message_body TEXT, last_message_at TIMESTAMPTZ, last_message_author_id UUID,
  dm_participant_names TEXT[], dm_participant_avatar_urls TEXT[],
  muted BOOLEAN, unread_mention_count BIGINT,
  icon TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT
    c.id, c.name, c.topic, c.is_private, c.is_dm, c.created_by, c.created_at,
    cm.role, cm.last_read_at,
    (
      SELECT count(*) FROM public.sembang_messages msg
      WHERE msg.channel_id = c.id AND msg.deleted_at IS NULL
        AND msg.created_at > cm.last_read_at AND msg.author_id IS DISTINCT FROM auth.uid()
    ) AS unread_count,
    lm.body, lm.created_at, lm.author_id,
    dp.names, dp.avatar_urls, cm.muted,
    (
      SELECT count(*) FROM public.notifications n
      WHERE n.user_id = auth.uid() AND n.sembang_channel_id = c.id
        AND n.type IN ('sembang_mention', 'sembang_dm_message')
        AND n.read_at IS NULL
    ) AS unread_mention_count,
    c.icon
  FROM public.sembang_channels c
  JOIN public.sembang_channel_members cm ON cm.channel_id = c.id AND cm.user_id = auth.uid()
  LEFT JOIN LATERAL (
    SELECT body, created_at, author_id FROM public.sembang_messages
    WHERE channel_id = c.id AND deleted_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  ) lm ON true
  LEFT JOIN LATERAL (
    SELECT
      array_agg(p.full_name ORDER BY p.full_name) AS names,
      array_agg(p.avatar_url ORDER BY p.full_name) AS avatar_urls
    FROM public.sembang_channel_members ocm
    JOIN public.profiles p ON p.user_id = ocm.user_id
    WHERE ocm.channel_id = c.id AND ocm.user_id <> auth.uid()
  ) dp ON c.is_dm
  WHERE c.account_id = p_account_id
    AND c.archived_at IS NULL
    AND public.has_capability(p_account_id, 'menu.sembang')
    AND (cm.hidden_at IS NULL OR COALESCE(lm.created_at, c.created_at) > cm.hidden_at)
  ORDER BY COALESCE(lm.created_at, c.created_at) DESC;
$$;
