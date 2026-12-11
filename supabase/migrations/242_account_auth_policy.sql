-- ============================================================
-- 242 — Per-workspace authentication policy
--
-- Adds an `auth_policy` column to accounts so a platform admin
-- can lock a workspace to SSO-only or to a specific provider.
-- The join-page UI and the credentials sign-in callback enforce it.
--
-- Policy values:
--   any            — password + Google + Microsoft all allowed (default)
--   sso_only       — Google or Microsoft; no password
--   microsoft_only — Microsoft SSO only
--   google_only    — Google SSO only
-- ============================================================

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS auth_policy text NOT NULL DEFAULT 'any'
  CHECK (auth_policy IN ('any', 'sso_only', 'microsoft_only', 'google_only'));

-- ── peek_invitation: include auth_policy so the join page can ────────────────
-- render only the buttons allowed by the workspace.
CREATE OR REPLACE FUNCTION public.peek_invitation(
  p_token_hash TEXT
) RETURNS JSON
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv          account_invitations%ROWTYPE;
  v_account_name TEXT;
  v_auth_policy  TEXT;
BEGIN
  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_inv.accepted_at IS NOT NULL THEN
    RETURN json_build_object('ok', false, 'reason', 'used');
  END IF;

  IF v_inv.expires_at <= NOW() THEN
    RETURN json_build_object('ok', false, 'reason', 'expired');
  END IF;

  SELECT name, COALESCE(auth_policy, 'any')
    INTO v_account_name, v_auth_policy
  FROM accounts
  WHERE id = v_inv.account_id;

  RETURN json_build_object(
    'ok',          true,
    'account_name', v_account_name,
    'role',         v_inv.role,
    'expires_at',   v_inv.expires_at,
    'email',        v_inv.email,
    'auth_policy',  v_auth_policy
  );
END;
$$;

ALTER FUNCTION public.peek_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.peek_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.peek_invitation(TEXT) TO anon, authenticated;

-- ── platform_list_accounts: include auth_policy so the edit form ─────────────
-- can show and change the policy without a separate fetch.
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
ALTER FUNCTION public.platform_list_accounts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.platform_list_accounts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_list_accounts() TO authenticated, service_role;
