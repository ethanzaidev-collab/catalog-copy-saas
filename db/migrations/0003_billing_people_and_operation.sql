-- Credits and subscriptions, invitations, pausing, deliveries to a shop, API keys, deleting a team,
-- and a read-only role for whoever runs the service.

-- ---------------------------------------------------------------------------
-- Billing. The payment provider is the source of truth; app.subscriptions is the last state read from it.
-- ---------------------------------------------------------------------------

create table app.subscriptions (
  team_id uuid primary key references app.teams (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'studio', 'catalog')),
  -- the provider's own word for it, or 'none' before the first payment
  status text not null default 'none',
  customer_id text unique,
  subscription_id text unique,
  checkout_id text,
  period_start timestamptz,
  period_end timestamptz,
  ends_with_period boolean not null default false,
  synced_at timestamptz,
  created_at timestamptz not null default now(),
  check ((period_start is null) = (period_end is null))
);

-- One row per team and billing period. "used" can never pass "allowance", whatever the code does.
create table app.usage_periods (
  team_id uuid not null references app.teams (id) on delete cascade,
  period_start timestamptz not null,
  allowance integer not null check (allowance >= 0),
  used integer not null default 0 check (used >= 0),
  primary key (team_id, period_start),
  check (used <= allowance)
);

-- One row per item that was ever paid for, so a job that runs twice cannot charge twice.
create table app.credits (
  item_id uuid primary key,
  team_id uuid not null,
  period_start timestamptz not null,
  charged_at timestamptz not null default now(),
  returned_at timestamptz,
  foreign key (team_id, item_id) references app.items (team_id, id) on delete cascade,
  foreign key (team_id, period_start) references app.usage_periods (team_id, period_start) on delete cascade
);
create index credits_period_idx on app.credits (team_id, period_start);

-- Every webhook the provider sent, by its id: the second delivery of the same one finds itself here.
-- Belongs to no team; it holds ids and no names.
create table app.payment_events (
  id text primary key check (char_length(id) <= 200),
  type text not null,
  object_id text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text
);

-- ---------------------------------------------------------------------------
-- Invitations are bound to an address, not to a link: whoever proves to own the address can answer.
-- ---------------------------------------------------------------------------

create table app.invitations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  role text not null check (role in ('owner', 'editor', 'reviewer')),
  invited_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  sent_at timestamptz,
  answer text check (answer in ('accepted', 'declined', 'withdrawn')),
  answered_at timestamptz,
  check ((answer is null) = (answered_at is null))
);
create unique index invitations_open_idx on app.invitations (team_id, email) where answer is null;
create index invitations_email_idx on app.invitations (email) where answer is null;

-- ---------------------------------------------------------------------------
-- Batches that wait, and copy on its way to a shop
-- ---------------------------------------------------------------------------

alter table app.batches
  add column pause_reason text check (pause_reason in ('person', 'credits')),
  add constraint batches_paused_with_reason check ((status = 'paused') = (pause_reason is not null));

alter table app.drafts
  add column tokens_in integer,
  add column tokens_out integer;

create table app.deliveries (
  draft_id uuid primary key,
  team_id uuid not null references app.teams (id) on delete cascade,
  batch_id uuid not null,
  item_id uuid not null,
  state text not null default 'waiting' check (state in ('waiting', 'sent', 'failed')),
  error text,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (team_id, batch_id) references app.batches (team_id, id) on delete cascade,
  foreign key (team_id, item_id) references app.items (team_id, id) on delete cascade,
  foreign key (team_id, draft_id) references app.drafts (team_id, id) on delete cascade
);
create index deliveries_batch_idx on app.deliveries (batch_id, state);

-- ---------------------------------------------------------------------------
-- API keys. Only a hash is kept; a request finds its key by that hash before any team is known.
-- ---------------------------------------------------------------------------

create function app.current_key() returns text
  language sql stable
  return nullif(current_setting('app.key_hash', true), '');

create table app.api_keys (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  shown text not null,
  hash text not null unique,
  created_by text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index api_keys_team_idx on app.api_keys (team_id);

-- ---------------------------------------------------------------------------
-- Row security and grants
-- ---------------------------------------------------------------------------

do $$
declare
  name text;
begin
  foreach name in array array['subscriptions', 'usage_periods', 'credits', 'invitations', 'deliveries', 'api_keys'] loop
    execute format('alter table app.%I enable row level security', name);
    execute format('alter table app.%I force row level security', name);
    execute format(
      'create policy team_only on app.%I to factseam_app using (team_id = app.current_team()) with check (team_id = app.current_team())',
      name
    );
  end loop;
end
$$;

create policy read_by_key on app.api_keys for select to factseam_app using (hash = app.current_key());

-- The person invited sees the invitation and can answer it, and can change nothing else about it.
create policy read_invited on app.invitations for select to factseam_app
  using (email = (select lower(u."email") from auth."user" u where u."id" = app.current_person()));

create policy delete_current on app.teams for delete to factseam_app using (id = app.current_team());

grant select, insert, update on app.subscriptions, app.usage_periods, app.credits, app.payment_events to factseam_app;
grant select, insert, update on app.invitations, app.deliveries, app.api_keys to factseam_app;
grant delete on app.teams, app.payment_events to factseam_app;

-- The worker looks after teams whose credits or subscription may have changed with time. Its role sees one team at
-- a time, so this function, which runs as its owner, tells it which ones to look at: ids, and nothing else.
create function app.teams_to_look_after() returns table (team_id uuid, subscription_id text)
  language sql stable security definer set search_path = ''
  as $$
    select b.team_id, null::text from app.batches b where b.status = 'paused' and b.pause_reason = 'credits' group by b.team_id
    union
    select s.team_id, s.subscription_id from app.subscriptions s
      where s.subscription_id is not null and s.period_end < now() - interval '10 minutes' and s.status in ('active', 'trialing', 'past_due')
  $$;
revoke execute on function app.teams_to_look_after() from public;
grant execute on function app.teams_to_look_after() to factseam_app;
create policy look_after on app.batches for select to factseam_owner using (true);
create policy look_after on app.subscriptions for select to factseam_owner using (true);

-- ---------------------------------------------------------------------------
-- Whoever runs the service sees how it is doing: teams, plans, counts and errors. Not products, not copy,
-- not the names or addresses of people. Read only.
-- ---------------------------------------------------------------------------

grant usage on schema app to factseam_operator;
grant select on app.teams, app.subscriptions, app.usage_periods, app.payment_events to factseam_operator;
grant select (id, team_id, kind, status, pause_reason, total, created_at, finished_at) on app.batches to factseam_operator;
grant select (id, team_id, batch_id, status, error, updated_at) on app.items to factseam_operator;
grant select (team_id, model, tokens_in, tokens_out, created_at) on app.drafts to factseam_operator;
grant select (team_id, role) on app.memberships to factseam_operator;

create policy operator_reads on app.teams for select to factseam_operator using (true);
create policy operator_reads on app.subscriptions for select to factseam_operator using (true);
create policy operator_reads on app.usage_periods for select to factseam_operator using (true);
create policy operator_reads on app.batches for select to factseam_operator using (true);
create policy operator_reads on app.items for select to factseam_operator using (true);
create policy operator_reads on app.drafts for select to factseam_operator using (true);
create policy operator_reads on app.memberships for select to factseam_operator using (true);
