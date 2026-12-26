-- ============================================================
-- 251_share_capability_seed.sql
--
-- Brings the database's copy of the permission catalogue back in line with src/lib/auth/capabilities.ts:
--
--   1. Secure Share. Migration 198 used 'share.send' in its policies, and the app added 'menu.share' and 'share.send', but neither was ever added to
--      capability_catalogue or role_capability_defaults. Defaults: Owner, Admin and Agent, never a viewer.
--   2. menu.agents (the AI Agents page) became Owner and Admin by default in the app; the defaults here still gave it to every role. A role that was
--      given it on the Roles & permissions screen keeps it: role_capabilities is not touched.
--
-- Idempotent. Works with the code before and after it.
-- ============================================================

INSERT INTO public.capability_catalogue (capability, min_grant_role, enforced_by) VALUES
  ('menu.share', 'agent', 'app'),
  ('share.send', 'agent', 'database'),
  ('menu.agents', 'agent', 'app')
ON CONFLICT (capability) DO UPDATE
  SET min_grant_role = EXCLUDED.min_grant_role,
      enforced_by    = EXCLUDED.enforced_by;

INSERT INTO public.role_capability_defaults (role, capability) VALUES
  ('owner', 'menu.share'),
  ('admin', 'menu.share'),
  ('agent', 'menu.share'),
  ('owner', 'share.send'),
  ('admin', 'share.send'),
  ('agent', 'share.send')
ON CONFLICT (role, capability) DO NOTHING;

DELETE FROM public.role_capability_defaults WHERE capability = 'menu.agents' AND role IN ('agent', 'viewer');
