-- ============================================================
-- 238_data_rooms.sql
--
-- Data Rooms: a folder of multiple documents under one link.
-- A data room is a curated collection of share_links accessible
-- via a single token-gated URL.
--
-- data_rooms       — one record per room, holds the token hash,
--                    gate type, download toggle and view counter.
-- data_room_items  — ordered list of share_links in a room.
-- data_room_views  — one row per visitor session.
-- ============================================================

-- ============================================================
-- 1. Tables
-- ============================================================

CREATE TABLE public.data_rooms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  created_by       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title            text NOT NULL,
  description      text,
  token            text NOT NULL UNIQUE,   -- raw token, readable by account members only (RLS)
  token_hash       text NOT NULL UNIQUE,   -- SHA-256 of token, used for public lookup
  status           text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'revoked')),
  gate_type        text NOT NULL DEFAULT 'none'
                     CHECK (gate_type IN ('none', 'email', 'otp')),
  download_enabled boolean NOT NULL DEFAULT true,
  expires_at       timestamptz,
  first_opened_at  timestamptz,
  view_count       integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.data_room_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_room_id uuid NOT NULL REFERENCES public.data_rooms(id) ON DELETE CASCADE,
  share_link_id uuid NOT NULL REFERENCES public.share_links(id) ON DELETE CASCADE,
  sort_order   integer NOT NULL DEFAULT 0,
  added_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (data_room_id, share_link_id)
);

CREATE TABLE public.data_room_secrets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_room_id    uuid NOT NULL UNIQUE REFERENCES public.data_rooms(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL,
  otp_hash        text,
  otp_expires_at  timestamptz,
  otp_attempts    integer NOT NULL DEFAULT 0,
  gate_email      text,
  gate_email_at   timestamptz
);

CREATE TABLE public.data_room_views (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_room_id    uuid NOT NULL REFERENCES public.data_rooms(id) ON DELETE CASCADE,
  viewer_email    text,
  ip              text,
  user_agent      text,
  viewed_at       timestamptz NOT NULL DEFAULT now(),
  duration_ms     integer,
  items_opened    jsonb   -- array of share_link_ids opened during the session
);

-- ============================================================
-- 2. Indexes
-- ============================================================

CREATE INDEX data_rooms_account_id_idx    ON public.data_rooms(account_id);
CREATE INDEX data_rooms_token_hash_idx    ON public.data_rooms(token_hash);
CREATE INDEX data_room_items_room_id_idx  ON public.data_room_items(data_room_id);
CREATE INDEX data_room_views_room_id_idx  ON public.data_room_views(data_room_id);

-- ============================================================
-- 3. updated_at trigger
-- ============================================================

CREATE OR REPLACE FUNCTION public.data_rooms_set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER data_rooms_updated_at
  BEFORE UPDATE ON public.data_rooms
  FOR EACH ROW EXECUTE FUNCTION public.data_rooms_set_updated_at();

-- ============================================================
-- 4. Token issuance function
-- ============================================================

CREATE OR REPLACE FUNCTION public.data_room_issue_token(
  p_account_id       uuid,
  p_created_by       uuid,
  p_title            text,
  p_description      text    DEFAULT NULL,
  p_gate_type        text    DEFAULT 'none',
  p_download_enabled boolean DEFAULT true,
  p_expires_at       timestamptz DEFAULT NULL
)
RETURNS TABLE (id uuid, token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_token      text;
  v_token_hash text;
  v_id         uuid;
BEGIN
  v_token      := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(sha256(v_token::bytea), 'hex');

  INSERT INTO public.data_rooms (
    account_id, created_by, title, description,
    token, token_hash, gate_type, download_enabled, expires_at
  )
  VALUES (
    p_account_id, p_created_by, p_title, p_description,
    v_token, v_token_hash, p_gate_type, p_download_enabled, p_expires_at
  )
  RETURNING data_rooms.id INTO v_id;

  INSERT INTO public.data_room_secrets (data_room_id, account_id)
  VALUES (v_id, p_account_id);

  id    := v_id;
  token := v_token;
  RETURN NEXT;
END;
$$;

-- ============================================================
-- 5. RLS
-- ============================================================

ALTER TABLE public.data_rooms        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_room_items   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_room_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_room_views   ENABLE ROW LEVEL SECURITY;

-- data_rooms: members SELECT their account's rooms
CREATE POLICY data_rooms_select ON public.data_rooms
  FOR SELECT TO authenticated
  USING (is_account_member(account_id));

CREATE POLICY data_rooms_insert ON public.data_rooms
  FOR INSERT TO authenticated
  WITH CHECK (has_capability(account_id, 'share.send'));

CREATE POLICY data_rooms_update ON public.data_rooms
  FOR UPDATE TO authenticated
  USING  (has_capability(account_id, 'share.send'))
  WITH CHECK (has_capability(account_id, 'share.send'));

-- data_room_items: members can manage items for their rooms
CREATE POLICY data_room_items_all ON public.data_room_items
  FOR ALL TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.data_rooms dr
    WHERE dr.id = data_room_id AND is_account_member(dr.account_id)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.data_rooms dr
    WHERE dr.id = data_room_id AND has_capability(dr.account_id, 'share.send')
  ));

-- secrets and views: service role only
CREATE POLICY data_room_secrets_service ON public.data_room_secrets
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY data_room_views_service ON public.data_room_views
  FOR ALL TO service_role USING (true) WITH CHECK (true);
