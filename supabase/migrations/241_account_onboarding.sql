-- migration 241: account onboarding tracking
-- Adds onboarding_completed_at to account_platform so the app can redirect a
-- freshly-created tenant admin through a first-login onboarding wizard and
-- then never show it again once completed.

ALTER TABLE account_platform
  ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ;

-- Index to quickly find accounts that still need onboarding.
CREATE INDEX IF NOT EXISTS idx_ap_onboarding_null
  ON account_platform(account_id)
  WHERE onboarding_completed_at IS NULL;

-- RPC: mark onboarding complete (SECURITY DEFINER so any authenticated member
-- of the account can call it, not just owners with direct table write access).
CREATE OR REPLACE FUNCTION complete_account_onboarding(p_account_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Caller must be owner or admin of the account.
  IF NOT EXISTS (
    SELECT 1 FROM profiles
     WHERE user_id   = auth.uid()
       AND account_id = p_account_id
       AND account_role IN ('owner', 'admin')
  ) THEN
    RAISE EXCEPTION 'Insufficient permissions' USING ERRCODE = '42501';
  END IF;

  UPDATE account_platform
     SET onboarding_completed_at = NOW()
   WHERE account_id = p_account_id
     AND onboarding_completed_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION complete_account_onboarding(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION complete_account_onboarding(UUID) TO authenticated;
