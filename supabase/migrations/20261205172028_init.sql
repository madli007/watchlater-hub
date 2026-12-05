-- Watch Later Hub — initial schema (prompt 01).
-- Access model:
--   * RLS on every table, no privileges for anon.
--   * authenticated: SELECT only, policy owner_id = auth.uid(). Exception: saved_views (direct writes, same policy).
--   * All other writes go through RPC: security definer functions live in schema `private`
--     (search_path = '', each checks auth.uid() itself); `public` only has security invoker wrappers.
--   * Videos are never physically deleted.
-- No 2FA (user decision 2026-12-05): policies do not check the aal claim.

-- ---------------------------------------------------------------------------
-- Default privileges: new objects created by this role in `public` are NOT
-- automatically granted to anon/authenticated (Supabase grants everything by default).
-- ---------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
alter default privileges in schema private revoke execute on functions from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.decision as enum ('undecided', 'keep', 'maybe', 'delete');
create type public.import_source as enum ('userscript', 'file');
create type public.import_status as enum ('pending', 'committed', 'rejected');
create type public.import_change_type as enum ('added', 'removed', 'returned', 'changed');
create type public.cleanup_status as enum ('draft', 'approved', 'executing', 'reconciled', 'cancelled');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.imports (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  request_id uuid,
  source public.import_source not null,
  status public.import_status not null default 'pending',
  fingerprint text,
  baseline_import_id uuid,
  schema_version smallint,
  script_version text,
  exported_at timestamptz,
  reported_total integer check (reported_total is null or reported_total >= 0),
  item_count integer not null default 0 check (item_count >= 0),
  counts jsonb not null default '{}'::jsonb,
  warnings jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  primary key (owner_id, id),
  unique (owner_id, request_id),
  foreign key (owner_id, baseline_import_id) references public.imports (owner_id, id)
);
create index imports_baseline_idx on public.imports (owner_id, baseline_import_id);
create index imports_status_idx on public.imports (owner_id, status, created_at desc);

create table public.videos (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  title text not null default '' check (char_length(title) <= 1000),
  channel_id text check (channel_id is null or channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  channel_name text check (char_length(channel_name) <= 500),
  channel_handle text check (char_length(channel_handle) <= 200),
  duration_s integer check (duration_s is null or duration_s >= 0),
  published_at_approx date,
  published_text text check (char_length(published_text) <= 200),
  view_count bigint check (view_count is null or view_count >= 0),
  views_text text check (char_length(views_text) <= 200),
  thumbnail_url text check (char_length(thumbnail_url) <= 2000),
  is_unavailable boolean not null default false,
  watch_progress_pct smallint check (watch_progress_pct is null or watch_progress_pct between 0 and 100),
  badges text[] not null default '{}',
  position integer check (position is null or position >= 0),
  decision public.decision not null default 'undecided',
  protected boolean not null default false,
  tags text[] not null default '{}',
  rule_tags text[] not null default '{}',
  note text not null default '' check (char_length(note) <= 10000),
  present boolean not null default true,
  archived_at timestamptz,
  first_seen_import uuid,
  last_seen_import uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, video_id),
  foreign key (owner_id, first_seen_import) references public.imports (owner_id, id),
  foreign key (owner_id, last_seen_import) references public.imports (owner_id, id)
);
create index videos_first_seen_idx on public.videos (owner_id, first_seen_import);
create index videos_last_seen_idx on public.videos (owner_id, last_seen_import);
create index videos_decision_idx on public.videos (owner_id, present, decision);

create table public.import_items (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  import_id uuid not null,
  video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  position integer check (position is null or position >= 0),
  raw jsonb not null default '{}'::jsonb,
  primary key (owner_id, import_id, video_id),
  foreign key (owner_id, import_id) references public.imports (owner_id, id) on delete cascade
);

create table public.import_changes (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  import_id uuid not null,
  video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  change_type public.import_change_type not null,
  fields jsonb not null default '{}'::jsonb,
  primary key (owner_id, import_id, video_id),
  foreign key (owner_id, import_id) references public.imports (owner_id, id) on delete cascade
);

create table public.saved_views (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  filters jsonb not null default '{}'::jsonb check (pg_column_size(filters) <= 16384),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, id),
  unique (owner_id, name)
);
create unique index saved_views_one_default on public.saved_views (owner_id) where is_default;

create table public.action_log (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  request_id uuid,
  action text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  primary key (owner_id, id),
  unique (owner_id, request_id)
);
create index action_log_created_idx on public.action_log (owner_id, created_at desc);

create table public.cleanup_runs (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  status public.cleanup_status not null default 'draft',
  video_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (owner_id, id)
);

create table public.reconciliations (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  cleanup_run_id uuid not null,
  confirmed_removed text[] not null default '{}',
  still_present text[] not null default '{}',
  protected_missing text[] not null default '{}',
  report jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (owner_id, id),
  foreign key (owner_id, cleanup_run_id) references public.cleanup_runs (owner_id, id)
);
create index reconciliations_run_idx on public.reconciliations (owner_id, cleanup_run_id);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create function private.touch_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create function private.bump_video_version() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end;
$$;

-- Videos are never physically deleted. Deleting the auth user (cascade) or a deliberate
-- maintenance operation must first run: set local wlh.allow_video_delete = 'on';
create function private.prevent_video_delete() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('wlh.allow_video_delete', true), '') = 'on' then
    return old;
  end if;
  raise exception 'videos are never physically deleted (mark present = false / archived_at instead)'
    using errcode = '42501';
end;
$$;

create trigger videos_bump_version before update on public.videos
  for each row execute function private.bump_video_version();
create trigger videos_prevent_delete before delete on public.videos
  for each row execute function private.prevent_video_delete();
create trigger saved_views_touch before update on public.saved_views
  for each row execute function private.touch_updated_at();
create trigger cleanup_runs_touch before update on public.cleanup_runs
  for each row execute function private.touch_updated_at();

revoke all on function private.touch_updated_at() from public, anon, authenticated;
revoke all on function private.bump_video_version() from public, anon, authenticated;
revoke all on function private.prevent_video_delete() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privileges and RLS
-- ---------------------------------------------------------------------------
revoke all on public.videos, public.imports, public.import_items, public.import_changes,
  public.saved_views, public.action_log, public.cleanup_runs, public.reconciliations
  from anon, authenticated;

grant select on public.videos, public.imports, public.import_items, public.import_changes,
  public.saved_views, public.action_log, public.cleanup_runs, public.reconciliations
  to authenticated;
grant insert, update, delete on public.saved_views to authenticated;

alter table public.videos enable row level security;
alter table public.imports enable row level security;
alter table public.import_items enable row level security;
alter table public.import_changes enable row level security;
alter table public.saved_views enable row level security;
alter table public.action_log enable row level security;
alter table public.cleanup_runs enable row level security;
alter table public.reconciliations enable row level security;

create policy videos_owner_select on public.videos
  for select to authenticated using (owner_id = (select auth.uid()));
create policy imports_owner_select on public.imports
  for select to authenticated using (owner_id = (select auth.uid()));
create policy import_items_owner_select on public.import_items
  for select to authenticated using (owner_id = (select auth.uid()));
create policy import_changes_owner_select on public.import_changes
  for select to authenticated using (owner_id = (select auth.uid()));
create policy action_log_owner_select on public.action_log
  for select to authenticated using (owner_id = (select auth.uid()));
create policy cleanup_runs_owner_select on public.cleanup_runs
  for select to authenticated using (owner_id = (select auth.uid()));
create policy reconciliations_owner_select on public.reconciliations
  for select to authenticated using (owner_id = (select auth.uid()));
create policy saved_views_owner_all on public.saved_views
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- RPC
-- ---------------------------------------------------------------------------
-- Returns the caller's user id or raises. Every security definer function calls it first.
create function private.require_user() returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return uid;
end;
$$;
revoke all on function private.require_user() from public, anon, authenticated;

-- Small summary used by the shell (navigation badges, empty states).
create function private.get_overview() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  return jsonb_build_object(
    'videos_present', (select count(*) from public.videos v where v.owner_id = uid and v.present),
    'undecided', (select count(*) from public.videos v where v.owner_id = uid and v.present and v.decision = 'undecided'),
    'marked_delete', (select count(*) from public.videos v where v.owner_id = uid and v.present and v.decision = 'delete'),
    'pending_imports', (select count(*) from public.imports i where i.owner_id = uid and i.status = 'pending'),
    'last_import_at', (select max(i.committed_at) from public.imports i where i.owner_id = uid and i.status = 'committed')
  );
end;
$$;
revoke all on function private.get_overview() from public, anon;
grant execute on function private.get_overview() to authenticated;

create function public.get_overview() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.get_overview();
$$;
revoke all on function public.get_overview() from public, anon;
grant execute on function public.get_overview() to authenticated;
