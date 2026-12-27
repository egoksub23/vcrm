-- Email routing rules: AI-evaluated conditions that assign teams and labels
-- to incoming emails automatically.
CREATE TABLE IF NOT EXISTS public.email_routing_rules (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  condition_prompt TEXT NOT NULL,
  team_id          UUID REFERENCES public.teams(id) ON DELETE SET NULL,
  tag_ids          UUID[] NOT NULL DEFAULT '{}',
  priority         INT NOT NULL DEFAULT 0,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.email_routing_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant_isolation" ON public.email_routing_rules
  USING (account_id = (
    SELECT account_id FROM public.profiles WHERE user_id = auth.uid() LIMIT 1
  ));

CREATE INDEX ON public.email_routing_rules (account_id, priority, is_active);
