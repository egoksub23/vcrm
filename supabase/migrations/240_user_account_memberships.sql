-- migration 240: user_account_memberships
-- A user may belong to more than one account (workspace). Their primary account
-- is still stored in profiles.account_id (the account created when they signed up
-- or were provisioned). This table adds secondary memberships — e.g. an admin
-- who was invited to manage a second tenant's workspace.
--
-- Gap 1 of the multi-tenancy work: the JWT will carry active_account_id; when a
-- user has rows here the login flow shows an account-picker modal.

CREATE TABLE IF NOT EXISTS user_account_memberships (
  user_id    UUID         NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID         NOT NULL REFERENCES accounts(id)   ON DELETE CASCADE,
  role       TEXT         NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, account_id)
);

CREATE INDEX IF NOT EXISTS idx_uam_user_id    ON user_account_memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_uam_account_id ON user_account_memberships(account_id);

ALTER TABLE user_account_memberships ENABLE ROW LEVEL SECURITY;

-- A user can see their own memberships (needed by the account picker).
CREATE POLICY "uam_own_select" ON user_account_memberships
  FOR SELECT USING (user_id = auth.uid());

-- Platform admins have full access. (is_platform_admin() takes no argument, it answers for auth.uid(). This line first passed one and was
-- refused; 257 adds the policy to a database where that happened.)
CREATE POLICY "uam_platform_admin" ON user_account_memberships
  FOR ALL USING (is_platform_admin());

-- Workspace owners/admins can INSERT/DELETE memberships for their workspace.
CREATE POLICY "uam_workspace_admin_write" ON user_account_memberships
  FOR ALL USING (
    account_id IN (
      SELECT p.account_id FROM profiles p
       WHERE p.user_id = auth.uid()
         AND p.account_role IN ('owner', 'admin')
    )
  );
