-- ============================================================
-- 270_ticket_form_layouts
--
-- Where each field sits on the New ticket form, designed in Settings > Ticket form. One row per ticket type; category '' is the
-- layout for every type without its own. No row = the original form, so nothing changes until an admin saves one.
--
-- The layout names built-in fields by key ("summary") and the workspace's own by id ("custom:<uuid>"). The own fields stay in
-- ticket_field_definitions (066), so ticket answers and the Jira mapping are untouched.
--
-- save_ticket_form writes the fields and the layout together: all of it or none. It runs as the caller, so row level security
-- decides who may save. Idempotent.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.ticket_form_layouts (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  category   TEXT NOT NULL DEFAULT '' CHECK (category ~ '^([a-z][a-z0-9_]{0,39})?$'),
  layout     JSONB NOT NULL CHECK (jsonb_typeof(layout -> 'sections') = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, category)
);

DROP TRIGGER IF EXISTS set_updated_at ON public.ticket_form_layouts;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ticket_form_layouts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.ticket_form_layouts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ticket_form_layouts_select ON public.ticket_form_layouts;
CREATE POLICY ticket_form_layouts_select ON public.ticket_form_layouts
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS ticket_form_layouts_insert ON public.ticket_form_layouts;
CREATE POLICY ticket_form_layouts_insert ON public.ticket_form_layouts
  FOR INSERT
  WITH CHECK (account_id = ANY ((SELECT public.capability_account_ids('tickets.configure-form'))::uuid[]));
DROP POLICY IF EXISTS ticket_form_layouts_update ON public.ticket_form_layouts;
CREATE POLICY ticket_form_layouts_update ON public.ticket_form_layouts
  FOR UPDATE
  USING (account_id = ANY ((SELECT public.capability_account_ids('tickets.configure-form'))::uuid[]))
  WITH CHECK (account_id = ANY ((SELECT public.capability_account_ids('tickets.configure-form'))::uuid[]));
DROP POLICY IF EXISTS ticket_form_layouts_delete ON public.ticket_form_layouts;
CREATE POLICY ticket_form_layouts_delete ON public.ticket_form_layouts
  FOR DELETE
  USING (account_id = ANY ((SELECT public.capability_account_ids('tickets.configure-form'))::uuid[]));

REVOKE ALL ON public.ticket_form_layouts FROM PUBLIC, anon;
REVOKE TRUNCATE ON public.ticket_form_layouts FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ticket_form_layouts TO authenticated;
GRANT ALL ON public.ticket_form_layouts TO service_role;

-- p_fields: the own fields that are new or changed, each with its id. A field's kind is set when it is created and never changed.
-- p_layout NULL: forget this type's layout.
CREATE OR REPLACE FUNCTION public.save_ticket_form(p_account_id uuid, p_category text, p_layout jsonb, p_fields jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  f     jsonb;
  v_pos integer;
  v_id  uuid;
BEGIN
  SELECT COALESCE(max(position), 0) INTO v_pos FROM ticket_field_definitions WHERE account_id = p_account_id;

  FOR f IN SELECT * FROM jsonb_array_elements(COALESCE(p_fields, '[]'::jsonb)) LOOP
    v_id := (f ->> 'id')::uuid;
    UPDATE ticket_field_definitions
       SET label = btrim(f ->> 'label'),
           options = COALESCE(f -> 'options', '[]'::jsonb),
           is_required = COALESCE((f ->> 'is_required')::boolean, false),
           applies_to_categories = ARRAY(SELECT jsonb_array_elements_text(COALESCE(f -> 'applies_to_categories', '[]'::jsonb))),
           is_active = COALESCE((f ->> 'is_active')::boolean, true)
     WHERE id = v_id AND account_id = p_account_id;
    IF NOT FOUND THEN
      v_pos := v_pos + 1;
      INSERT INTO ticket_field_definitions (id, account_id, label, field_type, options, is_required, applies_to_categories, is_active, position)
      VALUES (
        v_id, p_account_id, btrim(f ->> 'label'), f ->> 'field_type', COALESCE(f -> 'options', '[]'::jsonb),
        COALESCE((f ->> 'is_required')::boolean, false),
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(f -> 'applies_to_categories', '[]'::jsonb))),
        COALESCE((f ->> 'is_active')::boolean, true), v_pos
      );
    END IF;
  END LOOP;

  IF p_layout IS NULL THEN
    DELETE FROM ticket_form_layouts WHERE account_id = p_account_id AND category = p_category;
  ELSE
    INSERT INTO ticket_form_layouts (account_id, category, layout) VALUES (p_account_id, p_category, p_layout)
    ON CONFLICT (account_id, category) DO UPDATE SET layout = EXCLUDED.layout;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.save_ticket_form(uuid, text, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_ticket_form(uuid, text, jsonb, jsonb) TO authenticated, service_role;
