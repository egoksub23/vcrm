-- Making and unmaking channel moderators.
--
-- sembang_channel_members has no UPDATE policy, on purpose: a role change goes through
-- this function, which checks the caller and never leaves a channel without a moderator.
--
-- Errors: 42501 not allowed, 22023 bad role or a direct message, P0002 not a member,
-- 23514 the last moderator.
CREATE OR REPLACE FUNCTION public.set_sembang_member_role(p_channel_id UUID, p_user_id UUID, p_role TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_is_dm BOOLEAN;
  v_current TEXT;
BEGIN
  -- Locking the channel stops two demotions at once from both seeing "another moderator".
  SELECT account_id, is_dm INTO v_account, v_is_dm FROM sembang_channels WHERE id = p_channel_id FOR UPDATE;

  IF v_account IS NULL
     OR NOT has_capability(v_account, 'menu.sembang')
     OR NOT (is_sembang_channel_moderator(p_channel_id) OR is_sembang_manager(v_account)) THEN
    RAISE EXCEPTION 'Not allowed to change roles in this channel' USING ERRCODE = '42501';
  END IF;
  IF p_role IS NULL OR p_role NOT IN ('member', 'moderator') THEN
    RAISE EXCEPTION 'Role must be member or moderator' USING ERRCODE = '22023';
  END IF;
  IF v_is_dm THEN
    RAISE EXCEPTION 'Direct messages have no moderators' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_current FROM sembang_channel_members WHERE channel_id = p_channel_id AND user_id = p_user_id;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'That person is not in this channel' USING ERRCODE = 'P0002';
  END IF;
  IF v_current = 'moderator' AND p_role = 'member' AND NOT EXISTS (
    SELECT 1 FROM sembang_channel_members
    WHERE channel_id = p_channel_id AND role = 'moderator' AND user_id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'A channel needs at least one moderator' USING ERRCODE = '23514';
  END IF;

  UPDATE sembang_channel_members SET role = p_role WHERE channel_id = p_channel_id AND user_id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_sembang_member_role(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_sembang_member_role(UUID, UUID, TEXT) TO authenticated;

-- A platform admin can find private channels in a workspace they belong to, and join one.
-- Row rules are not widened: reading still takes membership, and joining shows in the member list.
-- Direct messages are never listed or joinable.
CREATE OR REPLACE FUNCTION public.list_sembang_private_channels_for_platform_admin(p_account_id UUID)
RETURNS TABLE (id UUID, name TEXT, topic TEXT, member_count BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT c.id, c.name, c.topic, (SELECT count(*) FROM public.sembang_channel_members m WHERE m.channel_id = c.id)
    FROM public.sembang_channels c
   WHERE c.account_id = p_account_id
     AND c.is_private AND NOT c.is_dm AND c.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid())
     AND public.has_capability(p_account_id, 'menu.sembang')
     AND NOT public.is_sembang_channel_member(c.id)
   ORDER BY c.name;
$$;
REVOKE ALL ON FUNCTION public.list_sembang_private_channels_for_platform_admin(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_sembang_private_channels_for_platform_admin(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.join_sembang_channel_as_platform_admin(p_channel_id UUID)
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
     OR NOT EXISTS (SELECT 1 FROM platform_admins WHERE user_id = auth.uid())
     OR NOT has_capability(v_account, 'menu.sembang') THEN
    RAISE EXCEPTION 'Not allowed to join this channel' USING ERRCODE = '42501';
  END IF;

  INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role)
  VALUES (p_channel_id, v_account, auth.uid(), 'member')
  ON CONFLICT DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.join_sembang_channel_as_platform_admin(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_sembang_channel_as_platform_admin(UUID) TO authenticated;
