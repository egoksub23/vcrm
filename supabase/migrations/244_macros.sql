-- Migration 244: Macros + conversation viewers

-- Macros: saved multi-step action sequences for inbox agents
create table macros (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  name        text not null check (char_length(name) <= 80),
  description text check (char_length(description) <= 300),
  steps       jsonb not null default '[]'::jsonb,
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index macros_account_id_idx on macros(account_id);

alter table macros enable row level security;

create policy "account members can manage macros"
  on macros for all
  using (
    account_id = (
      select account_id from profiles where id = auth.uid() limit 1
    )
  )
  with check (
    account_id = (
      select account_id from profiles where id = auth.uid() limit 1
    )
  );

-- Conversation viewers: lightweight presence for collision detection
-- A row means user_id is currently viewing conversation_id.
-- last_seen_at is updated via heartbeat every 30s.
-- Rows older than 60s are considered stale.
create table conversation_viewers (
  conversation_id uuid     not null,
  user_id         uuid     not null references auth.users(id) on delete cascade,
  account_id      uuid     not null references accounts(id) on delete cascade,
  last_seen_at    timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create index conversation_viewers_conv_idx
  on conversation_viewers(conversation_id, account_id);

alter table conversation_viewers enable row level security;

create policy "account members can manage viewers"
  on conversation_viewers for all
  using (
    account_id = (
      select account_id from profiles where id = auth.uid() limit 1
    )
  )
  with check (
    account_id = (
      select account_id from profiles where id = auth.uid() limit 1
    )
  );
