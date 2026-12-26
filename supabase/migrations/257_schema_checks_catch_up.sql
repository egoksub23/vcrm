-- ============================================================
-- 257_schema_checks_catch_up.sql
--
-- What the checks in supabase/ci found once they could run past migration 205 again. No table or column changes, no data changes.
--
--   1. redeem_invitation: 252 added a version with an email and left the one-argument version beside it, so a call that passes only the
--      token matches both and Postgres refuses it as ambiguous. The old version goes. 253 then wrote the join out again from 019, without
--      what was added since: the purge setting (190), without which the empty personal workspace cannot be deleted and every accept fails,
--      and the teams, custom role and add-on roles of the invitation (083, 114, 191). The join is attach_user_to_invited_account() again,
--      which has all of it and which sign-up uses too. This is 252's function, unchanged.
--   2. user_account_memberships: the platform admin policy of 240, for a database where that statement was refused.
--   3. platform_list_accounts: 242 rewrote it and dropped seed_ok (133), so the operator console no longer showed which workspaces miss
--      their starting data. Same function as 242 with that column back.
--   4. The two-factor tables of 249, the link functions of 203 and 238 and bootstrap_user_profile (256) follow the same rules as the rest
--      of the schema. Only the server uses them, over its own connection. The same goes for writing csat_responses (245): the survey page's route does it.
--   5. A workspace's export and its deletion check (153) learn the tables added since: add-on role permissions, share and data room views,
--      data room items and the parts of a workspace's own incident standard are exported; one-time codes and device secrets are not.
--   6. close_conversation_with_note: 239's optional note together with 088's 'conversations.manage', the same as reopen_conversation.
--
-- Idempotent. Works with the code before and after it.
-- ============================================================

-- 1. One redeem_invitation.
DROP FUNCTION IF EXISTS public.redeem_invitation(TEXT);

CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT,
  p_email      TEXT DEFAULT NULL   -- session email from the app layer
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id    UUID := auth.uid();
  v_caller_email TEXT;
  v_inv          account_invitations%ROWTYPE;
  v_reason       TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  IF v_inv.email IS NOT NULL THEN
    -- Prefer the session email supplied by the route (always current);
    -- fall back to auth.users for callers that don't pass it.
    IF p_email IS NOT NULL THEN
      v_caller_email := p_email;
    ELSE
      SELECT email INTO v_caller_email FROM auth.users WHERE id = v_caller_id;
    END IF;

    IF v_caller_email IS NULL OR lower(v_caller_email) <> lower(v_inv.email) THEN
      RAISE EXCEPTION 'This invitation was sent to a different email address — sign in with % to accept it.', v_inv.email
        USING ERRCODE = '42501';
    END IF;
  END IF;

  v_reason := public.attach_user_to_invited_account(v_caller_id, v_inv.id);

  IF v_reason = 'already_member' THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  ELSIF v_reason = 'not_sole_owner' THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  ELSIF v_reason = 'has_data' THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  ELSIF v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Unable to join this account' USING ERRCODE = '23505';
  END IF;

  RETURN v_inv.account_id;
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT, TEXT) TO authenticated;

-- 2. The platform admin policy.
DROP POLICY IF EXISTS "uam_platform_admin" ON public.user_account_memberships;
CREATE POLICY "uam_platform_admin" ON public.user_account_memberships
  FOR ALL USING (public.is_platform_admin());

-- 3. seed_ok, back in the operator's list.
CREATE OR REPLACE FUNCTION public.platform_list_accounts()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.platform_require_admin();
  RETURN COALESCE((
    SELECT jsonb_agg(row_to_json(t) ORDER BY t.created_at DESC)
      FROM (
        SELECT a.id,
               a.name,
               a.legal_name,
               a.auth_policy,
               a.created_at,
               u.email                              AS owner_email,
               COALESCE(ap.status, 'active')        AS status,
               COALESCE(ap.plan, 'standard')        AS plan,
               COALESCE(ap.limits, '{}'::jsonb)     AS limits,
               COALESCE(ap.features, '{}'::jsonb)   AS features,
               ap.suspended_at,
               ap.suspended_reason,
               (ap.account_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM public.ticket_types       x WHERE x.account_id = a.id)
                  AND EXISTS (SELECT 1 FROM public.ticket_resolutions x WHERE x.account_id = a.id)) AS seed_ok,
               (SELECT count(*) FROM public.profiles p WHERE p.account_id = a.id)       AS members,
               (SELECT count(*) FROM public.contacts c WHERE c.account_id = a.id)       AS contacts,
               (SELECT count(*) FROM public.conversations v WHERE v.account_id = a.id)  AS conversations
          FROM public.accounts a
          LEFT JOIN auth.users u ON u.id = a.owner_user_id
          LEFT JOIN public.account_platform ap ON ap.account_id = a.id
      ) t
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_list_accounts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_list_accounts() TO authenticated, service_role;

-- 4. Server-only tables and functions.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['workspace_mfa_config', 'user_totp', 'mfa_otp_codes', 'mfa_trusted_devices', 'security_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END
$$;

DROP POLICY IF EXISTS "csat insert open" ON public.csat_responses;

ALTER FUNCTION public.share_issue_token(uuid, uuid, text, text, text, bigint, uuid, text, boolean, timestamptz)
  SET search_path = public, extensions;
REVOKE ALL ON FUNCTION public.share_issue_token(uuid, uuid, text, text, text, bigint, uuid, text, boolean, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.share_issue_token(uuid, uuid, text, text, text, bigint, uuid, text, boolean, timestamptz)
  TO service_role;

REVOKE ALL ON FUNCTION public.list_sembang_channels_for_current_user(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_sembang_channels_for_current_user(UUID) TO authenticated;

ALTER FUNCTION public.data_room_issue_token(uuid, uuid, text, text, text, boolean, timestamptz)
  SET search_path = public, extensions;
REVOKE ALL ON FUNCTION public.data_room_issue_token(uuid, uuid, text, text, text, boolean, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_room_issue_token(uuid, uuid, text, text, text, boolean, timestamptz)
  TO service_role;

ALTER FUNCTION public.bootstrap_user_profile(uuid, text) SET search_path = public;
REVOKE ALL ON FUNCTION public.bootstrap_user_profile(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_user_profile(uuid, text) TO service_role;

-- 5. The export's child tables and the tables it leaves out: 153's lists, plus what came after.
CREATE OR REPLACE FUNCTION public.workspace_export_children()
RETURNS TABLE (child TEXT, parent TEXT, fk TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  VALUES
    ('account_role_capabilities', 'account_roles',  'account_role_id'),
    ('automation_steps',          'automations',    'automation_id'),
    ('broadcast_recipients',      'broadcasts',     'broadcast_id'),
    ('contact_custom_values',     'contacts',       'contact_id'),
    ('contact_tags',              'contacts',       'contact_id'),
    ('conversation_events',       'conversations',  'conversation_id'),
    ('conversation_labels',       'conversations',  'conversation_id'),
    ('flow_nodes',                'flows',          'flow_id'),
    ('flow_run_events',           'flow_runs',      'flow_run_id'),
    ('jira_webhook_events',       'jira_connections', 'connection_id'),
    ('message_reactions',         'conversations',  'conversation_id'),
    ('pipeline_stages',           'pipelines',      'pipeline_id'),
    ('team_members',              'teams',          'team_id'),
    ('account_addon_role_capabilities', 'account_addon_roles', 'addon_role_id'),
    ('data_room_items',           'data_rooms',     'data_room_id'),
    ('data_room_views',           'data_rooms',     'data_room_id'),
    ('share_views',               'share_links',    'share_id'),
    -- the shared standards have no account_id, so only a workspace's own standard is exported
    ('incident_type_catalogue',   'incident_standards', 'standard_id'),
    ('incident_severity_levels',  'incident_standards', 'standard_id'),
    ('incident_obligation_rules', 'incident_standards', 'standard_id');
$$;
REVOKE ALL ON FUNCTION public.workspace_export_children() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_export_children() TO service_role;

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
    'share_link_secrets', 'data_room_secrets', 'user_totp', 'mfa_trusted_devices'
  ];
$$;
REVOKE ALL ON FUNCTION public.workspace_export_excluded() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_export_excluded() TO service_role;

-- 6. Closing a conversation.
CREATE OR REPLACE FUNCTION public.close_conversation_with_note(p_conversation_id UUID, p_note TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
BEGIN
  SELECT account_id INTO v_account_id FROM conversations WHERE id = p_conversation_id;
  IF v_account_id IS NULL THEN
    RAISE EXCEPTION 'Conversation % not found', p_conversation_id;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT has_capability(v_account_id, 'conversations.manage') THEN
    RAISE EXCEPTION 'This action requires the ''conversations.manage'' permission'
      USING ERRCODE = '42501';
  END IF;

  UPDATE conversations SET status = 'closed', closed_at = NOW() WHERE id = p_conversation_id;

  -- an empty note is no note
  INSERT INTO conversation_events (conversation_id, event_type, actor_user_id, note)
  VALUES (p_conversation_id, 'closed', auth.uid(), NULLIF(trim(p_note), ''));
END;
$$;
REVOKE ALL ON FUNCTION public.close_conversation_with_note(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_conversation_with_note(UUID, TEXT) TO authenticated, service_role;
