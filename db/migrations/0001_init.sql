-- Identity lives in schema "auth" and is written by the sign-in library through the role factseam_auth.
-- Everything a team owns lives in schema "app" and is reached through the role factseam_app.
-- Neither role owns a table, and neither can bypass row security.

create schema auth;
create schema app;

-- ---------------------------------------------------------------------------
-- Identity (the shape the sign-in library expects; tests/db/schema.test.ts checks it)
-- ---------------------------------------------------------------------------

create table auth."user" (
  "id" text primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" boolean not null,
  "image" text,
  "createdAt" timestamptz not null default current_timestamp,
  "updatedAt" timestamptz not null default current_timestamp
);

create table auth."session" (
  "id" text primary key,
  "expiresAt" timestamptz not null,
  "token" text not null unique,
  "createdAt" timestamptz not null default current_timestamp,
  "updatedAt" timestamptz not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references auth."user" ("id") on delete cascade
);
create index "session_userId_idx" on auth."session" ("userId");

create table auth."account" (
  "id" text primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references auth."user" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope" text,
  "password" text,
  "createdAt" timestamptz not null default current_timestamp,
  "updatedAt" timestamptz not null
);
create index "account_userId_idx" on auth."account" ("userId");

create table auth."verification" (
  "id" text primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null default current_timestamp,
  "updatedAt" timestamptz not null default current_timestamp
);
create index "verification_identifier_idx" on auth."verification" ("identifier");

-- ---------------------------------------------------------------------------
-- Who is asking. Set per transaction by src/server/db.ts; unset means "nobody", which matches no row.
-- ---------------------------------------------------------------------------

create function app.current_team() returns uuid
  language sql stable
  return nullif(current_setting('app.team_id', true), '')::uuid;

create function app.current_person() returns text
  language sql stable
  return nullif(current_setting('app.user_id', true), '');

-- ---------------------------------------------------------------------------
-- Teams
-- ---------------------------------------------------------------------------

create table app.teams (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$'),
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

create table app.memberships (
  team_id uuid not null references app.teams (id) on delete cascade,
  user_id text not null references auth."user" ("id") on delete cascade,
  role text not null check (role in ('owner', 'editor', 'reviewer')),
  created_at timestamptz not null default now(),
  primary key (team_id, user_id)
);
create index memberships_user_idx on app.memberships (user_id);

-- ---------------------------------------------------------------------------
-- Catalog. Foreign key checks bypass row security, so every one of them carries team_id:
-- a row cannot point at another team's row even if application code gets an id wrong.
-- ---------------------------------------------------------------------------

create table app.imports (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  filename text not null check (char_length(filename) <= 200),
  encoding text not null,
  delimiter text not null,
  headers jsonb not null,
  raw_text text,
  mapping jsonb,
  report jsonb,
  status text not null default 'mapping' check (status in ('mapping', 'done')),
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (team_id, id)
);

create table app.products (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  import_id uuid,
  sku text not null check (char_length(sku) between 1 and 80),
  name text not null check (char_length(name) between 1 and 300),
  category text not null default '',
  fields jsonb not null,
  updated_at timestamptz not null default now(),
  unique (team_id, id),
  unique (team_id, sku),
  foreign key (team_id, import_id) references app.imports (team_id, id) on delete set null (import_id)
);

-- ---------------------------------------------------------------------------
-- Copy
-- ---------------------------------------------------------------------------

create table app.batches (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  channel text not null,
  voice jsonb not null,
  status text not null default 'running' check (status in ('running', 'paused', 'finished')),
  total integer not null check (total > 0),
  created_by text not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (team_id, id)
);
create index batches_team_idx on app.batches (team_id, created_at desc);

create table app.items (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  batch_id uuid not null,
  product_id uuid not null,
  position integer not null,
  status text not null default 'queued'
    check (status in ('queued', 'generating', 'ready', 'flagged', 'approved', 'rejected', 'failed')),
  latest_version integer not null default 0,
  error text,
  updated_at timestamptz not null default now(),
  unique (team_id, id),
  unique (batch_id, product_id),
  foreign key (team_id, batch_id) references app.batches (team_id, id) on delete cascade,
  foreign key (team_id, product_id) references app.products (team_id, id) on delete cascade
);
create index items_batch_idx on app.items (batch_id, position);
create index items_batch_status_idx on app.items (batch_id, status);

create table app.drafts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  item_id uuid not null,
  version integer not null check (version > 0),
  copy jsonb not null,
  report jsonb not null,
  author text not null check (author in ('model', 'person')),
  model text,
  created_by text,
  created_at timestamptz not null default now(),
  unique (team_id, id),
  unique (item_id, version),
  foreign key (team_id, item_id) references app.items (team_id, id) on delete cascade
);

create table app.decisions (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  item_id uuid not null,
  draft_id uuid not null,
  action text not null check (action in ('approved', 'edited', 'rejected', 'reopened')),
  user_id text not null,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  foreign key (team_id, item_id) references app.items (team_id, id) on delete cascade,
  foreign key (team_id, draft_id) references app.drafts (team_id, id) on delete cascade
);
create index decisions_item_idx on app.decisions (item_id, created_at);

create table app.audit_events (
  id bigint generated always as identity primary key,
  team_id uuid not null references app.teams (id) on delete cascade,
  actor_id text,
  action text not null,
  target text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_events_team_idx on app.audit_events (team_id, id desc);

-- Not team data: counters for sign-in and other limits, keyed by a hash.
create table app.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 1,
  primary key (bucket, window_start)
);

-- ---------------------------------------------------------------------------
-- Row security
-- ---------------------------------------------------------------------------

do $$
declare
  name text;
begin
  foreach name in array array['imports', 'products', 'batches', 'items', 'drafts', 'decisions', 'audit_events'] loop
    execute format('alter table app.%I enable row level security', name);
    execute format('alter table app.%I force row level security', name);
    execute format(
      'create policy team_only on app.%I using (team_id = app.current_team()) with check (team_id = app.current_team())',
      name
    );
  end loop;
end
$$;

-- A person sees their own memberships in every team (the team switcher needs that)
-- and everyone's in the current team. Writing is limited to the current team.
alter table app.memberships enable row level security;
alter table app.memberships force row level security;
create policy read_own_or_team on app.memberships for select
  using (team_id = app.current_team() or user_id = app.current_person());
create policy insert_in_team on app.memberships for insert with check (team_id = app.current_team());
create policy update_in_team on app.memberships for update
  using (team_id = app.current_team()) with check (team_id = app.current_team());
create policy delete_in_team on app.memberships for delete using (team_id = app.current_team());

alter table app.teams enable row level security;
alter table app.teams force row level security;
create policy read_joined on app.teams for select
  using (
    id = app.current_team()
    or exists (select 1 from app.memberships m where m.team_id = teams.id and m.user_id = app.current_person())
  );
create policy insert_current on app.teams for insert with check (id = app.current_team());
create policy update_current on app.teams for update
  using (id = app.current_team()) with check (id = app.current_team());

-- The app may read the names of people it already shares a team with, and nothing else about anyone.
alter table auth."user" enable row level security;
alter table auth."user" force row level security;
create policy sign_in_library on auth."user" to factseam_auth using (true) with check (true);
create policy teammates on auth."user" for select to factseam_app
  using (
    "id" = app.current_person()
    or exists (select 1 from app.memberships m where m.user_id = "user"."id" and m.team_id = app.current_team())
  );
create policy own_name on auth."user" for update to factseam_app
  using ("id" = app.current_person()) with check ("id" = app.current_person());

-- ---------------------------------------------------------------------------
-- Grants: what each role needs, table by table
-- ---------------------------------------------------------------------------

grant usage on schema auth to factseam_auth, factseam_app;
grant select, insert, update, delete on auth."user", auth."session", auth."account", auth."verification" to factseam_auth;
grant select ("id", "name", "email"), update ("name") on auth."user" to factseam_app;

grant usage on schema app to factseam_app;
grant select, insert, update on app.teams to factseam_app;
grant select, insert, update, delete on app.memberships to factseam_app;
grant select, insert, update, delete on app.imports, app.products to factseam_app;
grant select, insert, update on app.batches, app.items to factseam_app;
-- Drafts, decisions and audit events are a record: they can be added and read, never changed.
grant select, insert on app.drafts, app.decisions, app.audit_events to factseam_app;
grant select, insert, update, delete on app.rate_limits to factseam_app;
