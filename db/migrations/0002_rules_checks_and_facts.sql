-- Rule sets a team can change without changing old batches, checking copy that already exists,
-- facts confirmed by a person, spot checks, and how a team wants copy approved.

-- Row security is forced on the owner of the tables too, so without this the statements below that carry
-- old rows over would see none of them. It is forced again at the end of this file.
alter table app.teams no force row level security;
alter table app.batches no force row level security;
alter table app.imports no force row level security;

-- ---------------------------------------------------------------------------
-- Rule sets. A version is never changed; saving adds the next one. A batch points at the version it used.
-- ---------------------------------------------------------------------------

create table app.rulesets (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  latest_version integer not null default 1 check (latest_version > 0),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (team_id, id)
);
create unique index rulesets_name_idx on app.rulesets (team_id, lower(name)) where archived_at is null;

create table app.ruleset_versions (
  team_id uuid not null references app.teams (id) on delete cascade,
  ruleset_id uuid not null,
  version integer not null check (version > 0),
  rules jsonb not null,
  -- null: the set came with the team
  created_by text,
  created_at timestamptz not null default now(),
  primary key (ruleset_id, version),
  unique (team_id, ruleset_id, version),
  foreign key (team_id, ruleset_id) references app.rulesets (team_id, id) on delete cascade
);

insert into app.rulesets (team_id, name)
  select t.id, c.name
  from app.teams t
  cross join (values ('Own storefront'), ('Marketplace listing'), ('Social shop card')) as c (name);

insert into app.ruleset_versions (team_id, ruleset_id, version, rules)
  select r.team_id, r.id, 1, c.limits || '{"tone": "plain", "avoid": [], "sample": ""}'::jsonb
  from app.rulesets r
  join (values
    ('Own storefront', '{"channel": "storefront", "title": {"max": 70}, "bullets": {"min": 3, "max": 5, "maxLength": 110}, "description": {"max": 600}}'::jsonb),
    ('Marketplace listing', '{"channel": "marketplace", "title": {"max": 60}, "bullets": {"min": 3, "max": 5, "maxLength": 80}, "description": {"max": 400}}'::jsonb),
    ('Social shop card', '{"channel": "social-shop", "title": {"max": 40}, "bullets": {"min": 0, "max": 2, "maxLength": 50}, "description": {"max": 150}}'::jsonb)
  ) as c (name, limits) on c.name = r.name;

alter table app.batches
  add column kind text not null default 'write' check (kind in ('write', 'check')),
  add column ruleset_id uuid,
  add column ruleset_version integer;

-- Batches from before had their voice written on them. Each one becomes a version of its channel's set.
with numbered as (
  select b.id as batch_id, b.team_id, v.ruleset_id, v.rules || b.voice as rules, b.created_by, b.created_at,
    1 + row_number() over (partition by v.ruleset_id order by b.created_at, b.id) as version
  from app.batches b
  join app.ruleset_versions v on v.team_id = b.team_id and v.version = 1 and v.rules ->> 'channel' = b.channel
), added as (
  insert into app.ruleset_versions (team_id, ruleset_id, version, rules, created_by, created_at)
    select team_id, ruleset_id, version, rules, created_by, created_at from numbered
)
update app.batches b set ruleset_id = n.ruleset_id, ruleset_version = n.version from numbered n where n.batch_id = b.id;

update app.rulesets r
  set latest_version = (select max(version) from app.ruleset_versions v where v.ruleset_id = r.id);

alter table app.batches
  alter column ruleset_id set not null,
  alter column ruleset_version set not null,
  add foreign key (team_id, ruleset_id, ruleset_version) references app.ruleset_versions (team_id, ruleset_id, version),
  drop column channel,
  drop column voice;

-- ---------------------------------------------------------------------------
-- Products: the copy the shop shows today, and facts a person has confirmed.
-- An import replaces "fields" and leaves "confirmed" alone.
-- ---------------------------------------------------------------------------

alter table app.products
  add column current_copy jsonb,
  add column confirmed jsonb not null default '[]'::jsonb;

update app.imports
  set mapping = mapping || '{"currentTitle": null, "currentBullets": [], "currentDescription": null}'::jsonb
  where mapping is not null;

-- The words that need a look, kept next to the status so that a list can show them.
alter table app.items add column findings jsonb not null default '[]'::jsonb;

-- 'file': the shop's own copy, taken in to be checked.
alter table app.drafts drop constraint drafts_author_check;
alter table app.drafts add constraint drafts_author_check check (author in ('model', 'person', 'file'));

-- ---------------------------------------------------------------------------
-- How copy gets approved
-- ---------------------------------------------------------------------------

alter table app.teams
  add column approve_together boolean not null default true,
  add column second_person boolean not null default false;

-- ---------------------------------------------------------------------------
-- Spot checks: a person reads copy that passed, to find out what the check misses.
-- ---------------------------------------------------------------------------

create table app.spot_checks (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references app.teams (id) on delete cascade,
  batch_id uuid not null,
  item_id uuid not null,
  draft_id uuid not null,
  result text check (result in ('fine', 'missed')),
  sentence text,
  reason text check (char_length(reason) <= 200),
  drawn_by text not null,
  drawn_at timestamptz not null default now(),
  checked_by text,
  checked_at timestamptz,
  unique (draft_id),
  check ((result is null) = (checked_by is null)),
  check (result is distinct from 'missed' or (sentence is not null and reason is not null)),
  foreign key (team_id, batch_id) references app.batches (team_id, id) on delete cascade,
  foreign key (team_id, item_id) references app.items (team_id, id) on delete cascade,
  foreign key (team_id, draft_id) references app.drafts (team_id, id) on delete cascade
);
create index spot_checks_batch_idx on app.spot_checks (batch_id);
create index spot_checks_item_idx on app.spot_checks (item_id);

do $$
declare
  name text;
begin
  foreach name in array array['rulesets', 'ruleset_versions', 'spot_checks'] loop
    execute format('alter table app.%I enable row level security', name);
    execute format('alter table app.%I force row level security', name);
    execute format(
      'create policy team_only on app.%I using (team_id = app.current_team()) with check (team_id = app.current_team())',
      name
    );
  end loop;
end
$$;

alter table app.teams force row level security;
alter table app.batches force row level security;
alter table app.imports force row level security;

grant select, insert, update on app.rulesets, app.spot_checks to factseam_app;
grant select, insert on app.ruleset_versions to factseam_app;
