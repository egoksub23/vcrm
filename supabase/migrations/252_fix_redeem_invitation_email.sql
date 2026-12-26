-- ============================================================
-- 252_fix_redeem_invitation_email.sql
--
-- redeem_invitation's email check queried auth.users.email, which
-- is set once at account creation and never updated when an OAuth
-- provider returns a different email on a later sign-in. This meant
-- a user invited by email could be blocked from accepting even when
-- their current session email matched perfectly.
--
-- Fix: add an optional p_email parameter. When the route passes the
-- session email (always fresh from the OAuth provider / password
-- login), the RPC uses that for the check. Falls back to
-- auth.users.email for any old caller that doesn't pass it.
-- ============================================================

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

ALTER FUNCTION public.redeem_invitation(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT, TEXT) TO authenticated;
