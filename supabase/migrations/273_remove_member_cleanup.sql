-- ============================================================
-- 273_remove_member_cleanup.sql
--
-- Removing a member (083) moved their profile to a workspace of their own but left them in this workspace's Sembang channels, and left any
-- user_account_memberships row that still let them switch back into it.
--
--   * Channels: they leave every channel. A channel left without a moderator goes to its longest-standing member who can use Sembang, then
--     to its longest-standing member, and with nobody left to the workspace owner.
--   * Direct messages: their membership row is KEPT. It is what names the conversation for the other person, and it opens it again if they
--     are invited back. They cannot read it, and they are no longer notified about it.
--   * Their push subscriptions for the workspace are deleted, their channel agents are turned off, and their secondary membership is deleted.
--   * Rows that earlier removals left behind are cleaned the same way.
--
-- Needs 269. Idempotent.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Take one person out of one workspace's Sembang
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sembang_leave_workspace(p_account_id UUID, p_user_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_channel UUID;
  v_heir UUID;
BEGIN
  -- Locking each channel stops two departures at once from both seeing "another moderator".
  FOR v_channel IN
    SELECT c.id FROM sembang_channels c
     WHERE c.account_id = p_account_id AND NOT c.is_dm
       AND EXISTS (SELECT 1 FROM sembang_channel_members m WHERE m.channel_id = c.id AND m.user_id = p_user_id)
     ORDER BY c.id
       FOR UPDATE OF c
  LOOP
    DELETE FROM sembang_channel_members WHERE channel_id = v_channel AND user_id = p_user_id;
    CONTINUE WHEN EXISTS (SELECT 1 FROM sembang_channel_members WHERE channel_id = v_channel AND role = 'moderator');

    SELECT m.user_id INTO v_heir
      FROM sembang_channel_members m
      JOIN profiles p ON p.user_id = m.user_id AND p.account_id = p_account_id
     WHERE m.channel_id = v_channel
     ORDER BY person_has_capability(p_account_id, m.user_id, 'menu.sembang') DESC, m.joined_at, m.user_id
     LIMIT 1;
    IF v_heir IS NULL THEN
      SELECT owner_user_id INTO v_heir FROM accounts WHERE id = p_account_id;
    END IF;

    IF v_heir IS DISTINCT FROM p_user_id THEN
      INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role)
      VALUES (v_channel, p_account_id, v_heir, 'moderator')
      ON CONFLICT (channel_id, user_id) DO UPDATE SET role = 'moderator';
    END IF;
  END LOOP;

  DELETE FROM sembang_push_subscriptions WHERE account_id = p_account_id AND user_id = p_user_id;

  UPDATE sembang_agents
     SET removed_at = now(), removed_by = auth.uid(), key_hash = NULL, key_prefix = NULL, key_expires_at = NULL
   WHERE account_id = p_account_id AND owner_user_id = p_user_id AND removed_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sembang_leave_workspace(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2. Nobody outside a workspace is notified about its Sembang
--    (the kept direct-message rows would otherwise still be)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.notifications_skip_outsiders()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM profiles WHERE user_id = NEW.user_id AND account_id = NEW.account_id)
     OR EXISTS (SELECT 1 FROM user_account_memberships WHERE user_id = NEW.user_id AND account_id = NEW.account_id) THEN
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notifications_skip_outsiders() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS notifications_skip_outsiders ON public.notifications;
CREATE TRIGGER notifications_skip_outsiders
  BEFORE INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.sembang_channel_id IS NOT NULL)
  EXECUTE FUNCTION public.notifications_skip_outsiders();

-- ------------------------------------------------------------
-- 3. remove_account_member: 083's function, plus the two lines marked 273
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_account_member(
  p_user_id     UUID,
  p_reassign_to UUID DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_account_id UUID;
  v_caller_role account_role_enum;
  v_target_account_id UUID;
  v_target_role account_role_enum;
  v_target_name TEXT;
  v_target_email TEXT;
  v_new_account_id UUID;
  v_heir_account_id UUID;
  v_heir_role account_role_enum;
  v_convs INTEGER;
  v_tickets INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT account_id, account_role
    INTO v_caller_account_id, v_caller_role
    FROM profiles
   WHERE user_id = auth.uid();

  IF v_caller_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no account' USING ERRCODE = '42501';
  END IF;

  IF v_caller_role NOT IN ('owner', 'admin')
     OR NOT has_capability(v_caller_account_id, 'members.remove') THEN
    RAISE EXCEPTION 'This action requires the admin role or higher'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Cannot remove yourself; transfer ownership or leave the account instead'
      USING ERRCODE = '22023';
  END IF;

  SELECT account_id, account_role, full_name, email
    INTO v_target_account_id, v_target_role, v_target_name, v_target_email
    FROM profiles
   WHERE user_id = p_user_id;

  IF v_target_account_id IS NULL THEN
    RAISE EXCEPTION 'Target user not found' USING ERRCODE = '22023';
  END IF;

  IF v_target_account_id <> v_caller_account_id THEN
    RAISE EXCEPTION 'Target user is not a member of your account'
      USING ERRCODE = '42501';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'Cannot remove the account owner; transfer ownership first'
      USING ERRCODE = '22023';
  END IF;

  IF role_rank(v_target_role) >= role_rank(v_caller_role) THEN
    RAISE EXCEPTION 'You can only remove members whose role is below your own'
      USING ERRCODE = '42501';
  END IF;

  -- Optional heir for their open work: a different member of this
  -- account who can actually work on it (not a viewer).
  IF p_reassign_to IS NOT NULL THEN
    IF p_reassign_to = p_user_id THEN
      RAISE EXCEPTION 'Cannot reassign work to the member being removed'
        USING ERRCODE = '22023';
    END IF;
    SELECT account_id, account_role
      INTO v_heir_account_id, v_heir_role
      FROM profiles
     WHERE user_id = p_reassign_to;
    IF v_heir_account_id IS NULL OR v_heir_account_id <> v_caller_account_id THEN
      RAISE EXCEPTION 'The person to reassign to is not a member of your account'
        USING ERRCODE = '22023';
    END IF;
    IF role_rank(v_heir_role) < role_rank('agent') THEN
      RAISE EXCEPTION 'Work can only be reassigned to an agent or above'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Team memberships go first (each delete is logged by the 082 trigger).
  DELETE FROM team_members tm
   USING teams t
   WHERE tm.team_id = t.id
     AND t.account_id = v_caller_account_id
     AND tm.user_id = p_user_id;

  -- 273: Sembang channels, push and agents, and any secondary membership.
  PERFORM sembang_leave_workspace(v_caller_account_id, p_user_id);
  DELETE FROM user_account_memberships WHERE account_id = v_caller_account_id AND user_id = p_user_id;

  -- Open work: reassign to the heir, or unassign (NULL) when none given.
  UPDATE conversations
     SET assigned_agent_id = p_reassign_to
   WHERE account_id = v_caller_account_id
     AND assigned_agent_id = p_user_id
     AND status IN ('open', 'pending');
  GET DIAGNOSTICS v_convs = ROW_COUNT;

  UPDATE tickets
     SET assigned_agent_id = p_reassign_to
   WHERE account_id = v_caller_account_id
     AND assigned_agent_id = p_user_id
     AND status IN ('open', 'in_progress', 'pending');
  GET DIAGNOSTICS v_tickets = ROW_COUNT;

  -- Spin up a fresh personal account for the removed user (as 018/079).
  INSERT INTO accounts (name, owner_user_id)
  VALUES (
    COALESCE(NULLIF(v_target_name, ''), v_target_email, 'My account'),
    p_user_id
  )
  RETURNING id INTO v_new_account_id;

  UPDATE profiles
     SET account_id = v_new_account_id,
         account_role = 'owner'
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'removed', true,
    'unassigned_conversations', CASE WHEN p_reassign_to IS NULL THEN v_convs ELSE 0 END,
    'unassigned_tickets',       CASE WHEN p_reassign_to IS NULL THEN v_tickets ELSE 0 END,
    'reassigned_conversations', CASE WHEN p_reassign_to IS NULL THEN 0 ELSE v_convs END,
    'reassigned_tickets',       CASE WHEN p_reassign_to IS NULL THEN 0 ELSE v_tickets END,
    'reassigned_to',            p_reassign_to,
    'new_account_id',           v_new_account_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.remove_account_member(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_account_member(UUID, UUID) TO authenticated;

-- ------------------------------------------------------------
-- 4. What earlier removals left behind
-- ------------------------------------------------------------
-- Secondary memberships: only those the audit log shows a removal after. One without that may be access given on purpose.
DELETE FROM public.user_account_memberships u
 WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = u.user_id AND p.account_id = u.account_id)
   AND EXISTS (
     SELECT 1 FROM public.audit_log l
      WHERE l.account_id = u.account_id AND l.entity_type = 'member' AND l.entity_id = u.user_id
        AND l.action = 'member_removed' AND l.created_at >= u.created_at
   );

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT s.account_id, s.user_id
      FROM (
        SELECT c.account_id, m.user_id
          FROM public.sembang_channel_members m
          JOIN public.sembang_channels c ON c.id = m.channel_id
         WHERE NOT c.is_dm
        UNION
        SELECT account_id, user_id FROM public.sembang_push_subscriptions
        UNION
        SELECT account_id, owner_user_id FROM public.sembang_agents WHERE removed_at IS NULL
      ) s
     WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = s.user_id AND p.account_id = s.account_id)
       AND NOT EXISTS (SELECT 1 FROM public.user_account_memberships u WHERE u.user_id = s.user_id AND u.account_id = s.account_id)
     ORDER BY s.account_id, s.user_id
  LOOP
    PERFORM public.sembang_leave_workspace(r.account_id, r.user_id);
  END LOOP;
END $$;
