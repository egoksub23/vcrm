-- ============================================================
-- 272_sembang_admin_view_and_agent_alerts.sql
--
-- 1. Workspace admins and platform admins can see which private
--    channels their workspace has, who is in them, and join one.
-- 2. The channel is told when an admin puts themselves into it,
--    whichever way they do it.
-- 3. Writing "@<agent name>" notifies the agent's owner.
-- 4. A private channel, and a direct message, is read by the people in
--    it. Until now (111) admins and "sembang.manage" holders could read
--    them without joining, so nothing was announced.
--
-- Direct messages are never listed, and only their creator adds people.
-- ============================================================

CREATE OR REPLACE FUNCTION public.list_sembang_private_channels_for_admin(p_account_id UUID)
RETURNS TABLE (id UUID, name TEXT, topic TEXT, member_count BIGINT, members JSONB)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT c.id, c.name, c.topic,
         (SELECT count(*) FROM public.sembang_channel_members m WHERE m.channel_id = c.id),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'name', COALESCE(NULLIF(p.full_name, ''), p.email),
                    'email', CASE WHEN public.has_capability(p_account_id, 'members.view') THEN p.email END)
                  ORDER BY p.full_name, p.email)
             FROM public.sembang_channel_members m
             JOIN public.profiles p ON p.user_id = m.user_id AND p.account_id = c.account_id
            WHERE m.channel_id = c.id
         ), '[]'::JSONB)
    FROM public.sembang_channels c
   WHERE c.account_id = p_account_id
     AND c.is_private AND NOT c.is_dm AND c.archived_at IS NULL
     AND (public.is_account_member(p_account_id, 'admin')
          OR EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid()))
     AND public.has_capability(p_account_id, 'menu.sembang')
     AND NOT public.is_sembang_channel_member(c.id)
   ORDER BY c.name;
$$;
REVOKE ALL ON FUNCTION public.list_sembang_private_channels_for_admin(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_sembang_private_channels_for_admin(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.join_sembang_channel_as_admin(p_channel_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT account_id INTO v_account FROM sembang_channels
   WHERE id = p_channel_id AND is_private AND NOT is_dm AND archived_at IS NULL;

  IF v_account IS NULL
     OR NOT (is_account_member(v_account, 'admin') OR EXISTS (SELECT 1 FROM platform_admins WHERE user_id = auth.uid()))
     OR NOT has_capability(v_account, 'menu.sembang') THEN
    RAISE EXCEPTION 'Not allowed to join this channel' USING ERRCODE = '42501';
  END IF;

  INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role)
  VALUES (p_channel_id, v_account, auth.uid(), 'member')
  ON CONFLICT DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.join_sembang_channel_as_admin(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_sembang_channel_as_admin(UUID) TO authenticated;

-- Only an admin can put themselves into a private channel, so "added yourself to a private channel that already has
-- people or messages in it" is exactly the case to announce (messages too: they could remove everyone first). A trigger
-- covers the join function and the members list alike.
-- The notice has no author, so it does not count as a person writing for the agents' six-post limit.
ALTER TABLE public.sembang_messages ADD COLUMN IF NOT EXISTS system_notice BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.announce_sembang_admin_join()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_name TEXT;
BEGIN
  IF auth.uid() IS NULL OR NEW.user_id <> auth.uid() THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sembang_channels c WHERE c.id = NEW.channel_id AND c.is_private AND NOT c.is_dm)
     OR NOT (
       EXISTS (SELECT 1 FROM public.sembang_channel_members m WHERE m.channel_id = NEW.channel_id AND m.user_id <> NEW.user_id)
       OR EXISTS (SELECT 1 FROM public.sembang_messages m WHERE m.channel_id = NEW.channel_id)
     ) THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(full_name, ''), email) INTO v_name FROM public.profiles WHERE user_id = NEW.user_id;

  INSERT INTO public.sembang_messages (channel_id, account_id, author_id, body, bot_name, system_notice, created_at)
  VALUES (NEW.channel_id, NEW.account_id, NULL, COALESCE(v_name, 'An admin') || ' joined this private channel as an admin.', 'Halo', true, clock_timestamp());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sembang_admin_join ON public.sembang_channel_members;
CREATE TRIGGER trg_sembang_admin_join
  AFTER INSERT ON public.sembang_channel_members
  FOR EACH ROW EXECUTE FUNCTION public.announce_sembang_admin_join();

-- Agents are not in the @ list, so their names are matched in the text. Phones turn ' into ’, so both count.
-- Same rules as a person's mention: a member, not muted; no second notice if the owner is mentioned as well.
CREATE OR REPLACE FUNCTION public.notify_sembang_agent_mentions()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_channel TEXT;
  v_actor   TEXT;
  v_body    TEXT := lower(replace(NEW.body, '’', ''''));
  r         RECORD;
BEGIN
  IF position('@' IN v_body) = 0 THEN
    RETURN NEW;
  END IF;

  FOR r IN
    SELECT DISTINCT ON (a.owner_user_id) a.owner_user_id, a.name
      FROM public.sembang_agents a
      JOIN public.sembang_channel_members m
        ON m.channel_id = a.channel_id AND m.user_id = a.owner_user_id AND NOT m.muted
     WHERE a.channel_id = NEW.channel_id
       AND a.removed_at IS NULL
       AND a.id IS DISTINCT FROM NEW.agent_id
       AND a.owner_user_id IS DISTINCT FROM NEW.author_id
       AND NOT COALESCE(NEW.mentions, '[]'::JSONB) ? a.owner_user_id::TEXT
       AND v_body ~ ('(^|[^[:alnum:]_])@'
                     || regexp_replace(lower(replace(a.name, '’', '''')), '([^[:alnum:][:space:]])', '\\\1', 'g')
                     || '($|[^[:alnum:]_])')
       AND public.person_has_capability(a.account_id, a.owner_user_id, 'menu.sembang')
     ORDER BY a.owner_user_id, a.created_at
  LOOP
    SELECT name INTO v_channel FROM public.sembang_channels WHERE id = NEW.channel_id;
    v_actor := COALESCE(
      (SELECT NULLIF(full_name, '') FROM public.profiles WHERE user_id = NEW.author_id),
      NEW.bot_name, 'Someone');

    INSERT INTO public.notifications (
      account_id, user_id, type, title, body, actor_user_id, sembang_channel_id, sembang_message_id
    ) VALUES (
      NEW.account_id, r.owner_user_id, 'sembang_mention',
      r.name || ' was mentioned in #' || COALESCE(v_channel, 'a channel'),
      v_actor || ' wrote: ' || left(NEW.body, 140),
      NEW.author_id, NEW.channel_id, NEW.id
    );
  END LOOP;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Failed to notify agent owner(s) for message %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sembang_agent_mentions ON public.sembang_messages;
CREATE TRIGGER trg_sembang_agent_mentions
  AFTER INSERT ON public.sembang_messages
  FOR EACH ROW EXECUTE FUNCTION public.notify_sembang_agent_mentions();

-- Moderators and managers may soft-delete other people's messages, which must not cover the record of an admin joining.
CREATE OR REPLACE FUNCTION public.keep_sembang_system_notice()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND (NEW.body, NEW.bot_name, NEW.deleted_at, NEW.system_notice)
         IS DISTINCT FROM (OLD.body, OLD.bot_name, OLD.deleted_at, OLD.system_notice) THEN
    RAISE EXCEPTION 'This notice cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sembang_system_notice ON public.sembang_messages;
CREATE TRIGGER trg_sembang_system_notice
  BEFORE UPDATE ON public.sembang_messages
  FOR EACH ROW WHEN (OLD.system_notice AND OLD.author_id IS NULL)
  EXECUTE FUNCTION public.keep_sembang_system_notice();

-- ------------------------------------------------------------
-- 4. Who reads what. One definition, used by the row rules below and by the live feed.
--    Not SECURITY DEFINER: the channel's own rule (workspace, menu) still applies.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sembang_content_readable(p_channel_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sembang_channels c
     WHERE c.id = p_channel_id AND (NOT c.is_private OR public.is_sembang_channel_member(c.id))
  );
$$;
REVOKE ALL ON FUNCTION public.sembang_content_readable(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sembang_content_readable(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS sembang_messages_select ON public.sembang_messages;
CREATE POLICY sembang_messages_select ON public.sembang_messages FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang') AND public.sembang_content_readable(channel_id)
);

DROP POLICY IF EXISTS sembang_messages_moderate ON public.sembang_messages;
CREATE POLICY sembang_messages_moderate ON public.sembang_messages FOR UPDATE USING (
  public.has_capability(account_id, 'menu.sembang')
  AND (
    (
      public.is_sembang_channel_moderator(channel_id)
      AND NOT EXISTS (SELECT 1 FROM public.sembang_channels c WHERE c.id = channel_id AND c.is_dm)
    )
    OR (public.is_sembang_manager(account_id) AND public.sembang_content_readable(channel_id))
  )
);

DROP POLICY IF EXISTS sembang_attachments_select ON public.sembang_attachments;
CREATE POLICY sembang_attachments_select ON public.sembang_attachments FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang')
  AND EXISTS (SELECT 1 FROM public.sembang_messages m WHERE m.id = message_id AND public.sembang_content_readable(m.channel_id))
);

DROP POLICY IF EXISTS sembang_reactions_select ON public.sembang_reactions;
CREATE POLICY sembang_reactions_select ON public.sembang_reactions FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang')
  AND EXISTS (SELECT 1 FROM public.sembang_messages m WHERE m.id = message_id AND public.sembang_content_readable(m.channel_id))
);

DROP POLICY IF EXISTS sembang_link_previews_select ON public.sembang_link_previews;
CREATE POLICY sembang_link_previews_select ON public.sembang_link_previews FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang')
  AND EXISTS (SELECT 1 FROM public.sembang_messages m WHERE m.id = message_id AND public.sembang_content_readable(m.channel_id))
);

DROP POLICY IF EXISTS sembang_stars_insert ON public.sembang_stars;
CREATE POLICY sembang_stars_insert ON public.sembang_stars FOR INSERT WITH CHECK (
  public.has_capability(account_id, 'menu.sembang')
  AND user_id = auth.uid()
  AND EXISTS (
    SELECT 1 FROM public.sembang_messages m
    WHERE m.id = message_id AND m.account_id = account_id AND m.deleted_at IS NULL
      AND public.sembang_content_readable(m.channel_id)
  )
);

DROP POLICY IF EXISTS sembang_pins_select ON public.sembang_pins;
CREATE POLICY sembang_pins_select ON public.sembang_pins FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang') AND public.sembang_content_readable(channel_id)
);

DROP POLICY IF EXISTS sembang_tasks_select ON public.sembang_tasks;
CREATE POLICY sembang_tasks_select ON public.sembang_tasks FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang') AND public.sembang_content_readable(channel_id)
);

DROP POLICY IF EXISTS sembang_bookmarks_select ON public.sembang_bookmarks;
CREATE POLICY sembang_bookmarks_select ON public.sembang_bookmarks FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang') AND public.sembang_content_readable(channel_id)
);

DROP POLICY IF EXISTS sembang_task_assignees_select ON public.sembang_task_assignees;
CREATE POLICY sembang_task_assignees_select ON public.sembang_task_assignees FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM public.sembang_tasks t
     WHERE t.id = task_id AND public.has_capability(t.account_id, 'menu.sembang') AND public.sembang_content_readable(t.channel_id)
  )
);

DROP POLICY IF EXISTS sembang_subtasks_select ON public.sembang_subtasks;
CREATE POLICY sembang_subtasks_select ON public.sembang_subtasks FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM public.sembang_tasks t
     WHERE t.id = task_id AND public.has_capability(t.account_id, 'menu.sembang') AND public.sembang_content_readable(t.channel_id)
  )
);

DROP POLICY IF EXISTS sembang_task_activity_select ON public.sembang_task_activity;
CREATE POLICY sembang_task_activity_select ON public.sembang_task_activity FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM public.sembang_tasks t
     WHERE t.id = task_id AND public.has_capability(t.account_id, 'menu.sembang') AND public.sembang_content_readable(t.channel_id)
  )
);

DROP POLICY IF EXISTS sembang_task_comments_select ON public.sembang_task_comments;
CREATE POLICY sembang_task_comments_select ON public.sembang_task_comments FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM public.sembang_tasks t
     WHERE t.id = task_id AND public.has_capability(t.account_id, 'menu.sembang') AND public.sembang_content_readable(t.channel_id)
  )
);

-- Nobody but its creator adds people to a direct message: a manager adding themselves would read it unannounced.
DROP POLICY IF EXISTS sembang_channel_members_insert ON public.sembang_channel_members;
CREATE POLICY sembang_channel_members_insert ON public.sembang_channel_members FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.sembang_channels c WHERE c.id = channel_id AND c.account_id = account_id)
  AND public.has_capability(account_id, 'menu.sembang')
  AND (
    (
      user_id = auth.uid()
      AND EXISTS (SELECT 1 FROM public.sembang_channels c WHERE c.id = channel_id AND NOT c.is_private)
    )
    OR public.is_sembang_channel_moderator(channel_id)
    OR (
      public.is_sembang_manager(account_id)
      AND NOT EXISTS (SELECT 1 FROM public.sembang_channels c WHERE c.id = channel_id AND c.is_dm)
    )
  )
);

-- Making a private channel public shows everyone its history, so only someone in it may.
CREATE OR REPLACE FUNCTION public.keep_sembang_channel_private()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_sembang_channel_member(OLD.id) THEN
    RAISE EXCEPTION 'Join the channel before making it public' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sembang_keep_private ON public.sembang_channels;
CREATE TRIGGER trg_sembang_keep_private
  BEFORE UPDATE OF is_private ON public.sembang_channels
  FOR EACH ROW WHEN (OLD.is_private AND NOT NEW.is_private)
  EXECUTE FUNCTION public.keep_sembang_channel_private();
