-- ============================================================
-- 274_platform_delete_login.sql
--
-- The platform console's "delete login" never worked: it called remove_account_member with no signed-in user, and that function only
-- serves a workspace's own owner or admin. platform_delete_login() does the removal and the deletion in one step, for a platform
-- administrator.
--
--   * A member of the workspace is removed as remove_account_member does it (the steps now shared), then their login is deleted.
--   * Someone removed earlier owns a workspace of their own. Their login can go if nobody else is in it and it holds no data.
--   * Anyone who can still get into another workspace is refused, as are the caller and other platform operators.
--
-- Needs 273. Idempotent.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Does a workspace hold anything? (one list, for invitations and for deleting a login)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_has_data(p_account UUID)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = p_account
    UNION ALL SELECT 1 FROM conversations WHERE account_id = p_account
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = p_account
    UNION ALL SELECT 1 FROM automations WHERE account_id = p_account
    UNION ALL SELECT 1 FROM flows WHERE account_id = p_account
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = p_account
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = p_account
    UNION ALL SELECT 1 FROM tags WHERE account_id = p_account
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = p_account
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = p_account
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = p_account
    -- records that are kept on purpose (190): a Compliance case is retained for seven years, a Secure Sign document is only voided never deleted,
    -- and the KYC access log is append-only. Accepting an invitation deletes the invitee's empty workspace with those guards lifted, so they
    -- must be counted HERE, never destroyed: an empty personal workspace has none of them.
    UNION ALL SELECT 1 FROM compliance_requests WHERE account_id = p_account
    UNION ALL SELECT 1 FROM sign_documents WHERE account_id = p_account
    UNION ALL SELECT 1 FROM kyc_access_log WHERE account_id = p_account
  );
$$;

REVOKE ALL ON FUNCTION public.account_has_data(UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2. attach_user_to_invited_account: 191's function, asking account_has_data()
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.attach_user_to_invited_account(
  p_user_id UUID,
  p_invitation_id UUID
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_team_ids UUID[];
BEGIN
  IF p_invitation_id IS NULL THEN
    RETURN 'not_found';
  END IF;

  SELECT * INTO v_inv FROM account_invitations WHERE id = p_invitation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_inv.accepted_at IS NOT NULL THEN RETURN 'already_redeemed'; END IF;
  IF v_inv.expires_at <= NOW() THEN RETURN 'expired'; END IF;

  SELECT p.account_id, a.owner_user_id INTO v_old_account_id, v_old_account_owner
  FROM profiles p JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = p_user_id;

  IF v_old_account_id IS NULL THEN RETURN 'no_profile'; END IF;
  IF v_old_account_id = v_inv.account_id THEN RETURN 'already_member'; END IF;
  IF v_old_account_owner <> p_user_id THEN RETURN 'not_sole_owner'; END IF;

  IF public.account_has_data(v_old_account_id) THEN RETURN 'has_data'; END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id, account_role = v_inv.role, custom_role_id = v_inv.custom_role_id
  WHERE user_id = p_user_id;

  UPDATE account_invitations
  SET accepted_at = NOW(), accepted_by_user_id = p_user_id
  WHERE id = v_inv.id;

  IF cardinality(v_inv.team_ids) > 0 THEN
    SELECT COALESCE(array_agg(t.id), '{}') INTO v_team_ids
      FROM teams t
     WHERE t.account_id = v_inv.account_id
       AND t.id = ANY(v_inv.team_ids);

    IF cardinality(v_team_ids) > 0 THEN
      INSERT INTO team_members (team_id, user_id)
      SELECT unnest(v_team_ids), p_user_id
      ON CONFLICT (team_id, user_id) DO NOTHING;

      IF v_inv.created_by_user_id IS NOT NULL THEN
        UPDATE team_members
           SET added_by = v_inv.created_by_user_id
         WHERE user_id = p_user_id
           AND team_id = ANY(v_team_ids);
      END IF;
    END IF;
  END IF;

  -- The add-on roles the invitation carried (191): only ones that still exist in the inviter's workspace, recorded as given by whoever invited.
  IF cardinality(v_inv.addon_role_ids) > 0 THEN
    INSERT INTO member_addon_roles (user_id, addon_role_id, account_id, assigned_by)
    SELECT p_user_id, r.id, v_inv.account_id, v_inv.created_by_user_id
      FROM account_addon_roles r
     WHERE r.account_id = v_inv.account_id
       AND r.id = ANY (v_inv.addon_role_ids)
    ON CONFLICT (user_id, addon_role_id) DO NOTHING;
  END IF;

  -- The empty personal workspace the invitee got at signup is deleted now. Its seeded Compliance request types are system types, which a guard
  -- (183) lets go only while that workspace is being purged (`vircle.purge_account` = its id, and only a database owner role). This function is
  -- SECURITY DEFINER and owned by postgres, and has just checked the workspace holds no data, so it names THIS workspace and nothing else, for this
  -- one delete, and clears the setting straight after.
  PERFORM set_config('vircle.purge_account', v_old_account_id::text, true);
  DELETE FROM accounts WHERE id = v_old_account_id;
  PERFORM set_config('vircle.purge_account', '', true);

  RETURN NULL;
END;
$$;

-- ------------------------------------------------------------
-- 3. The removal itself. The caller has already decided this person may be removed from this workspace.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_member_from_account(
  p_account_id  UUID,
  p_user_id     UUID,
  p_reassign_to UUID
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_name TEXT;
  v_target_email TEXT;
  v_new_account_id UUID;
  v_heir_account_id UUID;
  v_heir_role account_role_enum;
  v_convs INTEGER;
  v_tickets INTEGER;
BEGIN
  SELECT full_name, email INTO v_target_name, v_target_email FROM profiles WHERE user_id = p_user_id;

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
    IF v_heir_account_id IS NULL OR v_heir_account_id <> p_account_id THEN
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
     AND t.account_id = p_account_id
     AND tm.user_id = p_user_id;

  -- Sembang channels, push and agents, and any secondary membership.
  PERFORM sembang_leave_workspace(p_account_id, p_user_id);
  DELETE FROM user_account_memberships WHERE account_id = p_account_id AND user_id = p_user_id;

  -- Open work: reassign to the heir, or unassign (NULL) when none given.
  UPDATE conversations
     SET assigned_agent_id = p_reassign_to
   WHERE account_id = p_account_id
     AND assigned_agent_id = p_user_id
     AND status IN ('open', 'pending');
  GET DIAGNOSTICS v_convs = ROW_COUNT;

  UPDATE tickets
     SET assigned_agent_id = p_reassign_to
   WHERE account_id = p_account_id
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

REVOKE ALL ON FUNCTION public.remove_member_from_account(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 4. remove_account_member: the same checks as before, then the shared steps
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

  SELECT account_id, account_role
    INTO v_target_account_id, v_target_role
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

  RETURN remove_member_from_account(v_caller_account_id, p_user_id, p_reassign_to);
END;
$$;

REVOKE ALL ON FUNCTION public.remove_account_member(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_account_member(UUID, UUID) TO authenticated;

-- ------------------------------------------------------------
-- 5. Delete a login, for a platform administrator
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_delete_login(
  p_account_id  UUID,
  p_user_id     UUID,
  p_reassign_to UUID DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_role account_role_enum;
BEGIN
  PERFORM platform_require_admin();

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot delete your own login' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM platform_admins WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'A platform operator''s login cannot be deleted' USING ERRCODE = '22023';
  END IF;

  SELECT account_id, account_role INTO v_account, v_role FROM profiles WHERE user_id = p_user_id FOR UPDATE;
  IF v_account IS DISTINCT FROM p_account_id THEN
    RAISE EXCEPTION 'User not found in this workspace' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'This login has already been deleted' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM user_account_memberships WHERE user_id = p_user_id AND account_id <> p_account_id) THEN
    RAISE EXCEPTION 'This person still has access to another workspace. Remove that access first.' USING ERRCODE = '22023';
  END IF;

  IF v_role <> 'owner' THEN
    PERFORM remove_member_from_account(p_account_id, p_user_id, p_reassign_to);
  ELSE
    -- An owner's login can only go with an empty workspace they were left with, not one that is somebody's to run.
    IF EXISTS (SELECT 1 FROM profiles WHERE account_id = p_account_id AND user_id <> p_user_id)
       OR EXISTS (SELECT 1 FROM user_account_memberships WHERE account_id = p_account_id AND user_id <> p_user_id) THEN
      RAISE EXCEPTION 'Cannot delete the workspace owner. Transfer ownership first.' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM audit_log
       WHERE entity_type = 'member' AND action = 'member_removed' AND entity_id = p_user_id AND account_id <> p_account_id
    ) THEN
      RAISE EXCEPTION 'This person was never removed from another workspace. Delete the workspace instead.' USING ERRCODE = '22023';
    END IF;
    IF account_has_data(p_account_id) THEN
      RAISE EXCEPTION 'Their workspace holds data, so its only login cannot be deleted. Delete the workspace instead.' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE auth.users SET deleted_at = now() WHERE id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_delete_login(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_delete_login(UUID, UUID, UUID) TO authenticated;
