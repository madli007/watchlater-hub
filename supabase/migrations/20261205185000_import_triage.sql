-- Watch Later Hub — import, triage, undo, cleanup, backup (prompt 02).
-- Same access model as the initial migration: clients only SELECT (RLS, owner_id = auth.uid());
-- every write is a security definer function in `private` with an empty search_path that first
-- calls private.require_user(); `public` only has security invoker wrappers.

-- ---------------------------------------------------------------------------
-- Schema changes
-- ---------------------------------------------------------------------------
alter table public.import_items add column chunk integer not null default 0 check (chunk between 0 and 1000);

alter table public.cleanup_runs
  add column request_id uuid,
  add column exported_at timestamptz,
  add column reconciled_at timestamptz,
  add constraint cleanup_runs_request_unique unique (owner_id, request_id);

alter table public.reconciliations
  add column request_id uuid,
  add constraint reconciliations_request_unique unique (owner_id, request_id);

create index cleanup_runs_status_idx on public.cleanup_runs (owner_id, status, created_at desc);
create index import_items_import_idx on public.import_items (owner_id, import_id, chunk);

-- `version` is the optimistic-concurrency token for the user's own state (decision, protection, tags,
-- note). Imports and cleanup only touch metadata/presence, so they must not make pending decisions
-- from another device look like conflicts.
create or replace function private.bump_video_version() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  if (new.decision, new.protected, new.tags, new.note) is distinct from (old.decision, old.protected, old.tags, old.note) then
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;
  return new;
end;
$$;

-- An approved cleanup plan is frozen: its video list can never change afterwards.
create function private.freeze_cleanup_run() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' and new.video_ids is distinct from old.video_ids then
    raise exception 'approved cleanup plans are frozen' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.freeze_cleanup_run() from public, anon, authenticated;
create trigger cleanup_runs_freeze before update on public.cleanup_runs
  for each row execute function private.freeze_cleanup_run();

-- ---------------------------------------------------------------------------
-- Helpers (not callable by clients)
-- ---------------------------------------------------------------------------
-- One staged video (metadata only). Matches VideoMeta in packages/domain.
create type private.import_row as (
  video_id text,
  position integer,
  title text,
  channel_id text,
  channel_name text,
  channel_handle text,
  duration_s integer,
  published_at_approx date,
  published_text text,
  view_count bigint,
  views_text text,
  thumbnail_url text,
  is_unavailable boolean,
  watch_progress_pct smallint,
  badges text[]
);

create function private.raise_bad_request(msg text) returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%', msg using errcode = '22023';
end;
$$;
revoke all on function private.raise_bad_request(text) from public, anon, authenticated;

-- Same rule as sameChannel() in packages/domain/src/channel.ts.
create function private.same_channel(a_id text, a_handle text, a_name text, b_id text, b_handle text, b_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when a_id is not null and b_id is not null then a_id = b_id
    when a_handle is not null and b_handle is not null then lower(a_handle) = lower(b_handle)
    when a_name is not null and b_name is not null then lower(a_name) = lower(b_name)
    else true
  end;
$$;
revoke all on function private.same_channel(text, text, text, text, text, text) from public, anon, authenticated;

create function private.channel_key(p_id text, p_handle text, p_name text) returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_id, lower(p_handle), 'name:' || lower(p_name), 'unknown');
$$;
revoke all on function private.channel_key(text, text, text) from public, anon, authenticated;

-- Tracked field changes; same as diffTracked() in packages/domain/src/import-diff.ts.
create function private.import_field_changes(v public.videos, n private.import_row) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'title', case when v.title is distinct from coalesce(n.title, '')
      then jsonb_build_object('before', v.title, 'after', coalesce(n.title, '')) end,
    'channel', case when not private.same_channel(v.channel_id, v.channel_handle, v.channel_name, n.channel_id, n.channel_handle, n.channel_name)
      then jsonb_build_object('before', private.channel_key(v.channel_id, v.channel_handle, v.channel_name),
                              'after', private.channel_key(n.channel_id, n.channel_handle, n.channel_name)) end,
    'channel_name', case when private.same_channel(v.channel_id, v.channel_handle, v.channel_name, n.channel_id, n.channel_handle, n.channel_name)
        and v.channel_name is distinct from n.channel_name
      then jsonb_build_object('before', v.channel_name, 'after', n.channel_name) end,
    'duration_s', case when v.duration_s is distinct from n.duration_s
      then jsonb_build_object('before', v.duration_s, 'after', n.duration_s) end,
    'is_unavailable', case when v.is_unavailable is distinct from coalesce(n.is_unavailable, false)
      then jsonb_build_object('before', v.is_unavailable, 'after', coalesce(n.is_unavailable, false)) end
  ));
$$;
revoke all on function private.import_field_changes(public.videos, private.import_row) from public, anon, authenticated;

-- Same as normalizeTags() in packages/domain/src/decision.ts: trim, collapse spaces, max 50 chars,
-- case-insensitive dedupe keeping the first, at most 50 tags.
create function private.normalize_tags(p text[]) returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(t order by ord), '{}'::text[]) from (
    select t, ord from (
      select t, ord, row_number() over (partition by lower(t) order by ord) as rn
      from (
        select left(btrim(regexp_replace(x, '[\s\u00a0\u202f]+', ' ', 'g')), 50) as t, ord
        from unnest(coalesce(p, '{}'::text[])) with ordinality as u(x, ord)
      ) a
      where t <> ''
    ) b
    where rn = 1
    order by ord
    limit 50
  ) c;
$$;
revoke all on function private.normalize_tags(text[]) from public, anon, authenticated;

create function private.jsonb_text_array(p jsonb) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'array'
    then coalesce((select array_agg(x order by ord) from jsonb_array_elements_text(p) with ordinality as e(x, ord)), '{}'::text[])
    else '{}'::text[] end;
$$;
revoke all on function private.jsonb_text_array(jsonb) from public, anon, authenticated;

-- Applies a decision patch to tags; same as applyPatch() in packages/domain/src/decision.ts.
create function private.patch_tags(p_tags text[], p_patch jsonb) returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  result text[] := p_tags;
begin
  if p_patch ? 'tags' then
    result := private.normalize_tags(private.jsonb_text_array(p_patch -> 'tags'));
  end if;
  if p_patch ? 'add_tags' then
    result := private.normalize_tags(result || private.jsonb_text_array(p_patch -> 'add_tags'));
  end if;
  if p_patch ? 'remove_tags' then
    result := coalesce((
      select array_agg(t order by ord) from unnest(result) with ordinality as u(t, ord)
      where lower(t) not in (
        select lower(left(btrim(regexp_replace(x, '[\s\u00a0\u202f]+', ' ', 'g')), 50))
        from unnest(private.jsonb_text_array(p_patch -> 'remove_tags')) as r(x)
      )
    ), '{}'::text[]);
  end if;
  return result;
end;
$$;
revoke all on function private.patch_tags(text[], jsonb) from public, anon, authenticated;

create function private.user_state(v public.videos) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('decision', v.decision, 'protected', v.protected, 'tags', to_jsonb(v.tags), 'note', v.note, 'version', v.version);
$$;
revoke all on function private.user_state(public.videos) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Import: begin → stage chunks → commit (one transaction)
-- ---------------------------------------------------------------------------
create function private.begin_import(p_request_id uuid, p_meta jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  existing public.imports;
  new_id uuid;
  n integer;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into existing from public.imports i where i.owner_id = uid and i.request_id = p_request_id;
  if found then
    return jsonb_build_object('import_id', existing.id, 'status', existing.status, 'replayed', true);
  end if;

  if jsonb_typeof(p_meta) is distinct from 'object' then perform private.raise_bad_request('meta must be an object'); end if;
  n := (p_meta ->> 'item_count')::integer;
  if n is null or n < 1 or n > 50000 then perform private.raise_bad_request('item_count must be between 1 and 50000'); end if;
  if (p_meta ->> 'schema_version')::smallint not in (1, 2) then perform private.raise_bad_request('unsupported schema_version'); end if;
  if (p_meta ->> 'exported_at') is null then perform private.raise_bad_request('exported_at is required'); end if;
  if char_length(p_meta ->> 'fingerprint') > 64 or char_length(p_meta ->> 'script_version') > 50 then
    perform private.raise_bad_request('meta field too long');
  end if;
  if pg_column_size(p_meta) > 65536 then perform private.raise_bad_request('meta too large'); end if;

  -- Abandoned uploads (closed tab, lost connection) are cleaned up after an hour.
  delete from public.imports i
  where i.owner_id = uid and i.status = 'pending' and i.created_at < now() - interval '1 hour'
    and not exists (select 1 from public.imports c where c.owner_id = uid and c.baseline_import_id = i.id);

  insert into public.imports (owner_id, request_id, source, status, fingerprint, schema_version, script_version,
                              exported_at, reported_total, item_count, warnings)
  values (uid, p_request_id, 'file', 'pending', p_meta ->> 'fingerprint', (p_meta ->> 'schema_version')::smallint,
          p_meta ->> 'script_version', (p_meta ->> 'exported_at')::timestamptz, (p_meta ->> 'reported_total')::integer, n,
          coalesce(p_meta -> 'warnings', '[]'::jsonb))
  returning id into new_id;

  return jsonb_build_object('import_id', new_id, 'status', 'pending', 'replayed', false);
end;
$$;

create function private.stage_import_items(p_import_id uuid, p_chunk integer, p_items jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  imp public.imports;
  n integer;
begin
  select * into imp from public.imports i where i.owner_id = uid and i.id = p_import_id for update;
  if not found then perform private.raise_bad_request('import not found'); end if;
  if imp.status <> 'pending' then perform private.raise_bad_request('import is not pending'); end if;
  if p_chunk is null or p_chunk < 0 or p_chunk > 1000 then perform private.raise_bad_request('invalid chunk index'); end if;
  if jsonb_typeof(p_items) is distinct from 'array' then perform private.raise_bad_request('items must be an array'); end if;
  n := jsonb_array_length(p_items);
  if n < 1 or n > 5000 then perform private.raise_bad_request('a chunk has 1 to 5000 items'); end if;

  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object' or coalesce(e ->> 'video_id', '') !~ '^[A-Za-z0-9_-]{11}$' or pg_column_size(e) > 8192
  ) then
    perform private.raise_bad_request('invalid item (video_id format or size)');
  end if;
  if (select count(distinct e ->> 'video_id') from jsonb_array_elements(p_items) e) <> n then
    perform private.raise_bad_request('duplicate video_id in chunk');
  end if;
  if exists (
    select 1 from jsonb_populate_recordset(null::private.import_row, p_items) r
    where char_length(coalesce(r.title, '')) > 1000
       or (r.channel_id is not null and r.channel_id !~ '^UC[A-Za-z0-9_-]{22}$')
       or char_length(r.channel_name) > 500 or char_length(r.channel_handle) > 200
       or r.duration_s < 0 or r.view_count < 0 or r.position < 0
       or char_length(r.published_text) > 200 or char_length(r.views_text) > 200
       or char_length(r.thumbnail_url) > 2000
       or r.watch_progress_pct not between 0 and 100
       or cardinality(r.badges) > 20
  ) then
    perform private.raise_bad_request('invalid item fields');
  end if;

  -- Re-sending the same chunk (retry after a lost response) replaces it.
  delete from public.import_items it where it.owner_id = uid and it.import_id = p_import_id and it.chunk = p_chunk;
  begin
    insert into public.import_items (owner_id, import_id, video_id, position, raw, chunk)
    select uid, p_import_id, e ->> 'video_id', (e ->> 'position')::integer, e, p_chunk
    from jsonb_array_elements(p_items) e;
  exception when unique_violation then
    perform private.raise_bad_request('duplicate video_id across chunks');
  end;

  return jsonb_build_object('staged', (select count(*) from public.import_items it where it.owner_id = uid and it.import_id = p_import_id));
end;
$$;

create function private.discard_import(p_import_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  delete from public.imports i where i.owner_id = uid and i.id = p_import_id and i.status = 'pending';
end;
$$;

create function private.commit_import(p_import_id uuid, p_baseline_import_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  imp public.imports;
  latest uuid;
  staged integer;
  c_added integer;
  c_returned integer;
  c_changed integer;
  c_removed integer;
  c_present integer;
  result jsonb;
begin
  -- Serialize commits per user; the baseline check below then cannot race.
  perform pg_advisory_xact_lock(hashtextextended('wlh-import:' || uid::text, 0));

  select * into imp from public.imports i where i.owner_id = uid and i.id = p_import_id for update;
  if not found then perform private.raise_bad_request('import not found'); end if;
  if imp.status = 'committed' then
    return imp.counts || jsonb_build_object('status', 'committed', 'import_id', imp.id, 'replayed', true);
  end if;
  if imp.status = 'rejected' then
    return jsonb_build_object('status', 'rejected', 'import_id', imp.id, 'reason', imp.counts ->> 'reason', 'replayed', true);
  end if;

  select i.id into latest from public.imports i
  where i.owner_id = uid and i.status = 'committed'
  order by i.committed_at desc, i.created_at desc limit 1;
  if latest is distinct from p_baseline_import_id then
    update public.imports i set status = 'rejected', counts = jsonb_build_object('reason', 'stale_baseline')
    where i.owner_id = uid and i.id = p_import_id;
    delete from public.import_items it where it.owner_id = uid and it.import_id = p_import_id;
    return jsonb_build_object('status', 'rejected', 'import_id', imp.id, 'reason', 'stale_baseline', 'latest_import_id', latest, 'replayed', false);
  end if;

  select count(*) into staged from public.import_items it where it.owner_id = uid and it.import_id = p_import_id;
  if staged <> imp.item_count then
    perform private.raise_bad_request(format('staged %s of %s items', staged, imp.item_count));
  end if;

  drop table if exists pg_temp.wlh_incoming;
  -- Typed table: its rows are private.import_row, so they can be passed to import_field_changes().
  create temp table wlh_incoming of private.import_row (primary key (video_id)) on commit drop;
  insert into pg_temp.wlh_incoming
    select r.* from public.import_items it
    cross join lateral jsonb_populate_record(null::private.import_row, it.raw) r
    where it.owner_id = uid and it.import_id = p_import_id;

  -- Changes (before the videos are touched)
  insert into public.import_changes (owner_id, import_id, video_id, change_type, fields)
  select uid, p_import_id, n.video_id,
         case when v.video_id is null then 'added' when not v.present then 'returned' else 'changed' end::public.import_change_type,
         case when v.video_id is not null and v.present then private.import_field_changes(v, n) else '{}'::jsonb end
  from pg_temp.wlh_incoming n
  left join public.videos v on v.owner_id = uid and v.video_id = n.video_id
  where v.video_id is null or not v.present or private.import_field_changes(v, n) <> '{}'::jsonb;

  insert into public.import_changes (owner_id, import_id, video_id, change_type)
  select uid, p_import_id, v.video_id, 'removed'
  from public.videos v
  where v.owner_id = uid and v.present and not exists (select 1 from pg_temp.wlh_incoming n where n.video_id = v.video_id);

  select count(*) filter (where ic.change_type = 'added'),
         count(*) filter (where ic.change_type = 'returned'),
         count(*) filter (where ic.change_type = 'changed'),
         count(*) filter (where ic.change_type = 'removed')
    into c_added, c_returned, c_changed, c_removed
  from public.import_changes ic where ic.owner_id = uid and ic.import_id = p_import_id;

  -- Metadata only. decision, protected, tags and note are never touched by an import.
  update public.videos v set
    position = n.position,
    title = coalesce(n.title, ''),
    channel_id = n.channel_id,
    channel_name = n.channel_name,
    channel_handle = n.channel_handle,
    duration_s = n.duration_s,
    published_at_approx = n.published_at_approx,
    published_text = n.published_text,
    view_count = n.view_count,
    views_text = n.views_text,
    thumbnail_url = n.thumbnail_url,
    is_unavailable = coalesce(n.is_unavailable, false),
    watch_progress_pct = n.watch_progress_pct,
    badges = coalesce(n.badges, '{}'),
    present = true,
    archived_at = null,
    last_seen_import = p_import_id
  from pg_temp.wlh_incoming n
  where v.owner_id = uid and v.video_id = n.video_id;

  insert into public.videos (owner_id, video_id, position, title, channel_id, channel_name, channel_handle, duration_s,
                             published_at_approx, published_text, view_count, views_text, thumbnail_url, is_unavailable,
                             watch_progress_pct, badges, present, first_seen_import, last_seen_import)
  select uid, n.video_id, n.position, coalesce(n.title, ''), n.channel_id, n.channel_name, n.channel_handle, n.duration_s,
         n.published_at_approx, n.published_text, n.view_count, n.views_text, n.thumbnail_url, coalesce(n.is_unavailable, false),
         n.watch_progress_pct, coalesce(n.badges, '{}'), true, p_import_id, p_import_id
  from pg_temp.wlh_incoming n
  where not exists (select 1 from public.videos v where v.owner_id = uid and v.video_id = n.video_id);

  update public.videos v set present = false
  where v.owner_id = uid and v.present and not exists (select 1 from pg_temp.wlh_incoming n where n.video_id = v.video_id);

  select count(*) into c_present from public.videos v where v.owner_id = uid and v.present;

  -- Keep only membership (video_id, position); the raw rows are not needed any more.
  update public.import_items it set raw = '{}'::jsonb where it.owner_id = uid and it.import_id = p_import_id;

  result := jsonb_build_object(
    'total', imp.item_count, 'added', c_added, 'returned', c_returned, 'changed', c_changed,
    'removed', c_removed, 'unchanged', imp.item_count - c_added - c_returned - c_changed, 'present_after', c_present);
  update public.imports i set status = 'committed', committed_at = now(), baseline_import_id = p_baseline_import_id, counts = result
  where i.owner_id = uid and i.id = p_import_id;

  return result || jsonb_build_object('status', 'committed', 'import_id', p_import_id, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Decisions, action log, undo
-- ---------------------------------------------------------------------------
-- p_changes: [{ video_id, expected_version, patch: { decision?, protected?, note?, tags?, add_tags?, remove_tags? } }]
-- Rows whose version differs (changed on another device) are not applied but returned as conflicts.
create function private.apply_decisions(p_request_id uuid, p_action text, p_changes jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  existing public.action_log;
  n integer;
  new_id uuid;
  items jsonb;
  applied jsonb;
  conflicts jsonb;
  result jsonb;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into existing from public.action_log a where a.owner_id = uid and a.request_id = p_request_id;
  if found then
    return (existing.payload -> 'result') || jsonb_build_object('action_id', existing.id, 'replayed', true);
  end if;

  if p_action is null or char_length(p_action) not between 1 and 200 then perform private.raise_bad_request('invalid action label'); end if;
  if jsonb_typeof(p_changes) is distinct from 'array' then perform private.raise_bad_request('changes must be an array'); end if;
  n := jsonb_array_length(p_changes);
  if n < 1 or n > 25000 then perform private.raise_bad_request('1 to 25000 changes per call'); end if;

  drop table if exists pg_temp.wlh_changes;
  create temp table wlh_changes on commit drop as
    select e ->> 'video_id' as video_id, (e ->> 'expected_version')::integer as expected_version, coalesce(e -> 'patch', '{}'::jsonb) as patch
    from jsonb_array_elements(p_changes) e;

  if exists (
    select 1 from pg_temp.wlh_changes c
    where c.video_id is null or c.expected_version is null or jsonb_typeof(c.patch) <> 'object'
       or exists (select 1 from jsonb_object_keys(c.patch) k where k not in ('decision', 'protected', 'note', 'tags', 'add_tags', 'remove_tags'))
       or (c.patch ? 'decision' and c.patch ->> 'decision' not in ('undecided', 'keep', 'maybe', 'delete'))
       or (c.patch ? 'protected' and jsonb_typeof(c.patch -> 'protected') <> 'boolean')
       or (c.patch ? 'note' and (jsonb_typeof(c.patch -> 'note') <> 'string' or char_length(c.patch ->> 'note') > 10000))
       or (c.patch ? 'tags' and jsonb_typeof(c.patch -> 'tags') <> 'array')
       or (c.patch ? 'add_tags' and jsonb_typeof(c.patch -> 'add_tags') <> 'array')
       or (c.patch ? 'remove_tags' and jsonb_typeof(c.patch -> 'remove_tags') <> 'array')
       or pg_column_size(c.patch) > 16384
  ) then
    perform private.raise_bad_request('invalid change');
  end if;
  if (select count(distinct c.video_id) from pg_temp.wlh_changes c) <> n then
    perform private.raise_bad_request('duplicate video_id');
  end if;

  perform 1 from public.videos v join pg_temp.wlh_changes c on c.video_id = v.video_id where v.owner_id = uid for update of v;

  select coalesce(jsonb_agg(jsonb_build_object(
           'video_id', c.video_id,
           'reason', case when v.video_id is null then 'missing' else 'version' end,
           'server', case when v.video_id is null then null else private.user_state(v) end)), '[]'::jsonb)
    into conflicts
  from pg_temp.wlh_changes c
  left join public.videos v on v.owner_id = uid and v.video_id = c.video_id
  where v.video_id is null or v.version <> c.expected_version;

  drop table if exists pg_temp.wlh_before;
  create temp table wlh_before on commit drop as
    select v.video_id, private.user_state(v) as state
    from public.videos v join pg_temp.wlh_changes c on c.video_id = v.video_id
    where v.owner_id = uid and v.version = c.expected_version;

  update public.videos v set
    decision = coalesce((c.patch ->> 'decision')::public.decision, v.decision),
    protected = coalesce((c.patch ->> 'protected')::boolean, v.protected),
    note = case when c.patch ? 'note' then c.patch ->> 'note' else v.note end,
    tags = private.patch_tags(v.tags, c.patch)
  from pg_temp.wlh_changes c
  where v.owner_id = uid and v.video_id = c.video_id and v.version = c.expected_version;

  select coalesce(jsonb_agg(jsonb_build_object('video_id', v.video_id, 'version', v.version) order by v.video_id), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('video_id', v.video_id, 'before', b.state - 'version', 'after', private.user_state(v) - 'version', 'version', v.version) order by v.video_id)
                  filter (where (b.state - 'version') <> (private.user_state(v) - 'version')), '[]'::jsonb)
    into applied, items
  from pg_temp.wlh_before b join public.videos v on v.owner_id = uid and v.video_id = b.video_id;

  result := jsonb_build_object('applied', applied, 'conflicts', conflicts, 'changed', jsonb_array_length(items));
  insert into public.action_log (owner_id, request_id, action, payload)
  values (uid, p_request_id, p_action, jsonb_build_object('items', items, 'result', result, 'count', jsonb_array_length(items)))
  returning id into new_id;

  return result || jsonb_build_object('action_id', new_id, 'replayed', false);
end;
$$;

-- Undoes an action (by its id or its request_id). Videos changed since are skipped and reported.
create function private.undo_action(p_request_id uuid, p_action uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  existing public.action_log;
  target public.action_log;
  new_id uuid;
  items jsonb;
  restored jsonb;
  skipped jsonb;
  result jsonb;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into existing from public.action_log a where a.owner_id = uid and a.request_id = p_request_id;
  if found then
    return (existing.payload -> 'result') || jsonb_build_object('action_id', existing.id, 'replayed', true);
  end if;

  select * into target from public.action_log a
  where a.owner_id = uid and (a.id = p_action or a.request_id = p_action)
  for update;
  if not found then perform private.raise_bad_request('action not found'); end if;
  if target.undone_at is not null then
    return jsonb_build_object('status', 'already_undone', 'restored', '[]'::jsonb, 'skipped', '[]'::jsonb, 'replayed', false);
  end if;

  drop table if exists pg_temp.wlh_undo;
  create temp table wlh_undo on commit drop as
    select e ->> 'video_id' as video_id, (e ->> 'version')::integer as version, e -> 'before' as before, e -> 'after' as after
    from jsonb_array_elements(coalesce(target.payload -> 'items', '[]'::jsonb)) e;

  perform 1 from public.videos v join pg_temp.wlh_undo u on u.video_id = v.video_id where v.owner_id = uid for update of v;

  select coalesce(jsonb_agg(jsonb_build_object('video_id', u.video_id, 'server', case when v.video_id is null then null else private.user_state(v) end)), '[]'::jsonb)
    into skipped
  from pg_temp.wlh_undo u left join public.videos v on v.owner_id = uid and v.video_id = u.video_id
  where v.video_id is null or v.version <> u.version;

  drop table if exists pg_temp.wlh_undo_ok;
  create temp table wlh_undo_ok on commit drop as
    select u.video_id, u.before, private.user_state(v) - 'version' as current_state
    from pg_temp.wlh_undo u join public.videos v on v.owner_id = uid and v.video_id = u.video_id
    where v.version = u.version;

  update public.videos v set
    decision = (u.before ->> 'decision')::public.decision,
    protected = (u.before ->> 'protected')::boolean,
    tags = private.jsonb_text_array(u.before -> 'tags'),
    note = u.before ->> 'note'
  from pg_temp.wlh_undo_ok u
  where v.owner_id = uid and v.video_id = u.video_id;

  select coalesce(jsonb_agg(jsonb_build_object('video_id', v.video_id, 'version', v.version) order by v.video_id), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('video_id', v.video_id, 'before', u.current_state, 'after', private.user_state(v) - 'version', 'version', v.version) order by v.video_id)
                  filter (where u.current_state <> (private.user_state(v) - 'version')), '[]'::jsonb)
    into restored, items
  from pg_temp.wlh_undo_ok u join public.videos v on v.owner_id = uid and v.video_id = u.video_id;

  update public.action_log a set undone_at = now() where a.owner_id = uid and a.id = target.id;

  result := jsonb_build_object('status', 'undone', 'restored', restored, 'skipped', skipped, 'undo_of', target.id);
  insert into public.action_log (owner_id, request_id, action, payload)
  values (uid, p_request_id, 'Razveljavljeno: ' || left(target.action, 180),
          jsonb_build_object('items', items, 'result', result, 'count', jsonb_array_length(items), 'undo_of', target.id))
  returning id into new_id;

  return result || jsonb_build_object('action_id', new_id, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup plans and reconciliation (no physical deletion anywhere)
-- ---------------------------------------------------------------------------
create function private.create_cleanup_draft(p_request_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  run public.cleanup_runs;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into run from public.cleanup_runs r where r.owner_id = uid and r.request_id = p_request_id;
  if found then return to_jsonb(run) - 'owner_id'; end if;

  update public.cleanup_runs r set status = 'cancelled' where r.owner_id = uid and r.status = 'draft';
  insert into public.cleanup_runs (owner_id, request_id, status, video_ids)
  select uid, p_request_id, 'draft',
         coalesce(array_agg(v.video_id order by v.position nulls last, v.video_id), '{}'::text[])
  from public.videos v
  where v.owner_id = uid and v.present and not v.protected and v.decision = 'delete'
  returning * into run;
  return to_jsonb(run) - 'owner_id';
end;
$$;

-- Review step: remove videos from a draft (only a subset of the current draft is allowed).
create function private.update_cleanup_draft(p_run_id uuid, p_video_ids text[]) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  run public.cleanup_runs;
begin
  select * into run from public.cleanup_runs r where r.owner_id = uid and r.id = p_run_id for update;
  if not found then perform private.raise_bad_request('cleanup run not found'); end if;
  if run.status <> 'draft' then perform private.raise_bad_request('only drafts can be changed'); end if;
  if not (coalesce(p_video_ids, '{}') <@ run.video_ids) then perform private.raise_bad_request('only removing videos from the draft is allowed'); end if;
  update public.cleanup_runs r set video_ids = (select coalesce(array_agg(x order by ord), '{}') from unnest(run.video_ids) with ordinality as u(x, ord) where x = any(p_video_ids))
  where r.owner_id = uid and r.id = p_run_id
  returning * into run;
  return to_jsonb(run) - 'owner_id';
end;
$$;

-- Approval freezes the list. p_expected_count guards against approving something other than what was reviewed.
create function private.approve_cleanup_run(p_run_id uuid, p_expected_count integer) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  run public.cleanup_runs;
begin
  select * into run from public.cleanup_runs r where r.owner_id = uid and r.id = p_run_id for update;
  if not found then perform private.raise_bad_request('cleanup run not found'); end if;
  if run.status = 'approved' then return to_jsonb(run) - 'owner_id'; end if;
  if run.status <> 'draft' then perform private.raise_bad_request('only drafts can be approved'); end if;
  if cardinality(run.video_ids) = 0 then perform private.raise_bad_request('the plan is empty'); end if;
  if cardinality(run.video_ids) <> p_expected_count then perform private.raise_bad_request('the plan changed since it was reviewed'); end if;
  -- Re-check the rule at approval time.
  if exists (
    select 1 from unnest(run.video_ids) as x(id)
    left join public.videos v on v.owner_id = uid and v.video_id = x.id
    where v.video_id is null or not v.present or v.protected or v.decision <> 'delete'
  ) then
    perform private.raise_bad_request('some videos are no longer delete candidates; create a new draft');
  end if;
  update public.cleanup_runs r set status = 'approved', approved_at = now()
  where r.owner_id = uid and r.id = p_run_id returning * into run;
  return to_jsonb(run) - 'owner_id';
end;
$$;

create function private.mark_cleanup_exported(p_run_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  run public.cleanup_runs;
begin
  update public.cleanup_runs r set status = 'executing', exported_at = coalesce(r.exported_at, now())
  where r.owner_id = uid and r.id = p_run_id and r.status in ('approved', 'executing')
  returning * into run;
  if not found then perform private.raise_bad_request('only approved plans can be exported'); end if;
  return to_jsonb(run) - 'owner_id';
end;
$$;

create function private.cancel_cleanup_run(p_run_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  run public.cleanup_runs;
begin
  update public.cleanup_runs r set status = 'cancelled'
  where r.owner_id = uid and r.id = p_run_id and r.status in ('draft', 'approved', 'executing')
  returning * into run;
  if not found then perform private.raise_bad_request('cleanup run cannot be cancelled'); end if;
  return to_jsonb(run) - 'owner_id';
end;
$$;

-- Confirmed removals become present = false + archived_at. Nothing is physically deleted.
create function private.commit_reconciliation(
  p_request_id uuid, p_run_id uuid, p_confirmed text[], p_still_present text[], p_protected_missing text[], p_report jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  run public.cleanup_runs;
  rec public.reconciliations;
  marked integer;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into rec from public.reconciliations x where x.owner_id = uid and x.request_id = p_request_id;
  if found then
    return jsonb_build_object('reconciliation_id', rec.id, 'marked_absent', rec.report -> 'marked_absent', 'replayed', true);
  end if;

  select * into run from public.cleanup_runs r where r.owner_id = uid and r.id = p_run_id for update;
  if not found then perform private.raise_bad_request('cleanup run not found'); end if;
  if run.status not in ('approved', 'executing', 'reconciled') then perform private.raise_bad_request('the plan is not approved'); end if;
  if cardinality(p_confirmed) > 50000 or cardinality(p_still_present) > 50000 or cardinality(p_protected_missing) > 50000 then
    perform private.raise_bad_request('too many ids');
  end if;
  if not (coalesce(p_confirmed, '{}') <@ run.video_ids) or not (coalesce(p_still_present, '{}') <@ run.video_ids) then
    perform private.raise_bad_request('the report contains videos that are not in this plan');
  end if;
  if exists (select 1 from unnest(coalesce(p_protected_missing, '{}')) x where x !~ '^[A-Za-z0-9_-]{11}$') then
    perform private.raise_bad_request('invalid video id');
  end if;
  if pg_column_size(p_report) > 1048576 then perform private.raise_bad_request('report too large'); end if;

  update public.videos v set present = false, archived_at = now()
  where v.owner_id = uid and v.video_id = any(p_confirmed) and v.present;
  get diagnostics marked = row_count;

  insert into public.reconciliations (owner_id, request_id, cleanup_run_id, confirmed_removed, still_present, protected_missing, report)
  values (uid, p_request_id, p_run_id, coalesce(p_confirmed, '{}'), coalesce(p_still_present, '{}'), coalesce(p_protected_missing, '{}'),
          coalesce(p_report, '{}'::jsonb) || jsonb_build_object('marked_absent', marked))
  returning * into rec;

  update public.cleanup_runs r set status = 'reconciled', reconciled_at = now() where r.owner_id = uid and r.id = p_run_id;
  return jsonb_build_object('reconciliation_id', rec.id, 'marked_absent', marked, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Backup restore. p_mode 'empty' (only into an empty account) or 'replace' (explicit confirmation).
-- ---------------------------------------------------------------------------
create function private.restore_backup(p_backup jsonb, p_mode text) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  t jsonb := p_backup -> 'tables';
begin
  if p_backup ->> 'format' is distinct from 'watchlater-hub-backup' or (p_backup ->> 'version')::integer is distinct from 1 then
    perform private.raise_bad_request('not a Watch Later Hub backup (version 1)');
  end if;
  if p_mode not in ('empty', 'replace') then perform private.raise_bad_request('mode must be empty or replace'); end if;
  if exists (
    select 1 from unnest(array['imports', 'videos', 'import_changes', 'saved_views', 'action_log', 'cleanup_runs', 'reconciliations']) k
    where jsonb_typeof(t -> k) is distinct from 'array'
  ) then
    perform private.raise_bad_request('backup tables are missing');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('wlh-import:' || uid::text, 0));

  if p_mode = 'empty' then
    if exists (select 1 from public.videos v where v.owner_id = uid)
       or exists (select 1 from public.imports i where i.owner_id = uid)
       or exists (select 1 from public.saved_views s where s.owner_id = uid)
       or exists (select 1 from public.action_log a where a.owner_id = uid)
       or exists (select 1 from public.cleanup_runs r where r.owner_id = uid) then
      perform private.raise_bad_request('the account is not empty');
    end if;
  else
    delete from public.reconciliations x where x.owner_id = uid;
    delete from public.cleanup_runs r where r.owner_id = uid;
    delete from public.action_log a where a.owner_id = uid;
    delete from public.saved_views s where s.owner_id = uid;
    delete from public.import_changes ic where ic.owner_id = uid;
    delete from public.import_items it where it.owner_id = uid;
    -- Deliberate, confirmed maintenance operation (see private.prevent_video_delete).
    perform set_config('wlh.allow_video_delete', 'on', true);
    delete from public.videos v where v.owner_id = uid;
    perform set_config('wlh.allow_video_delete', 'off', true);
    delete from public.imports i where i.owner_id = uid;
  end if;

  insert into public.imports (owner_id, id, request_id, source, status, fingerprint, baseline_import_id, schema_version, script_version,
                              exported_at, reported_total, item_count, counts, warnings, created_at, committed_at)
  select uid, r.id, r.request_id, r.source, r.status, r.fingerprint, r.baseline_import_id, r.schema_version, r.script_version,
         r.exported_at, r.reported_total, r.item_count, coalesce(r.counts, '{}'), coalesce(r.warnings, '[]'), coalesce(r.created_at, now()), r.committed_at
  from jsonb_populate_recordset(null::public.imports, t -> 'imports') r;

  insert into public.videos (owner_id, video_id, title, channel_id, channel_name, channel_handle, duration_s, published_at_approx,
                             published_text, view_count, views_text, thumbnail_url, is_unavailable, watch_progress_pct, badges, position,
                             decision, protected, tags, rule_tags, note, present, archived_at, first_seen_import, last_seen_import,
                             version, created_at, updated_at)
  select uid, r.video_id, coalesce(r.title, ''), r.channel_id, r.channel_name, r.channel_handle, r.duration_s, r.published_at_approx,
         r.published_text, r.view_count, r.views_text, r.thumbnail_url, coalesce(r.is_unavailable, false), r.watch_progress_pct,
         coalesce(r.badges, '{}'), r.position, coalesce(r.decision, 'undecided'), coalesce(r.protected, false), coalesce(r.tags, '{}'),
         coalesce(r.rule_tags, '{}'), coalesce(r.note, ''), coalesce(r.present, true), r.archived_at, r.first_seen_import, r.last_seen_import,
         coalesce(r.version, 1), coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.videos, t -> 'videos') r;

  insert into public.import_changes (owner_id, import_id, video_id, change_type, fields)
  select uid, r.import_id, r.video_id, r.change_type, coalesce(r.fields, '{}')
  from jsonb_populate_recordset(null::public.import_changes, t -> 'import_changes') r;

  insert into public.saved_views (owner_id, id, name, filters, is_default, created_at, updated_at)
  select uid, r.id, r.name, coalesce(r.filters, '{}'), coalesce(r.is_default, false), coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.saved_views, t -> 'saved_views') r;

  insert into public.action_log (owner_id, id, request_id, action, payload, created_at, undone_at)
  select uid, r.id, r.request_id, r.action, coalesce(r.payload, '{}'), coalesce(r.created_at, now()), r.undone_at
  from jsonb_populate_recordset(null::public.action_log, t -> 'action_log') r;

  insert into public.cleanup_runs (owner_id, id, request_id, status, video_ids, created_at, approved_at, updated_at, exported_at, reconciled_at)
  select uid, r.id, r.request_id, r.status, coalesce(r.video_ids, '{}'), coalesce(r.created_at, now()), r.approved_at, coalesce(r.updated_at, now()),
         r.exported_at, r.reconciled_at
  from jsonb_populate_recordset(null::public.cleanup_runs, t -> 'cleanup_runs') r;

  insert into public.reconciliations (owner_id, id, request_id, cleanup_run_id, confirmed_removed, still_present, protected_missing, report, created_at)
  select uid, r.id, r.request_id, r.cleanup_run_id, coalesce(r.confirmed_removed, '{}'), coalesce(r.still_present, '{}'),
         coalesce(r.protected_missing, '{}'), coalesce(r.report, '{}'), coalesce(r.created_at, now())
  from jsonb_populate_recordset(null::public.reconciliations, t -> 'reconciliations') r;

  return jsonb_build_object(
    'imports', jsonb_array_length(t -> 'imports'), 'videos', jsonb_array_length(t -> 'videos'),
    'import_changes', jsonb_array_length(t -> 'import_changes'), 'saved_views', jsonb_array_length(t -> 'saved_views'),
    'action_log', jsonb_array_length(t -> 'action_log'), 'cleanup_runs', jsonb_array_length(t -> 'cleanup_runs'),
    'reconciliations', jsonb_array_length(t -> 'reconciliations'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Overview (extended): latest import for the inbox and the import baseline.
-- ---------------------------------------------------------------------------
create or replace function private.get_overview() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  latest public.imports;
begin
  select * into latest from public.imports i where i.owner_id = uid and i.status = 'committed'
  order by i.committed_at desc, i.created_at desc limit 1;
  return jsonb_build_object(
    'videos_present', (select count(*) from public.videos v where v.owner_id = uid and v.present),
    'undecided', (select count(*) from public.videos v where v.owner_id = uid and v.present and v.decision = 'undecided'),
    'marked_delete', (select count(*) from public.videos v where v.owner_id = uid and v.present and v.decision = 'delete'),
    'pending_imports', (select count(*) from public.imports i where i.owner_id = uid and i.status = 'pending'),
    'last_import_at', latest.committed_at,
    'latest_import_id', latest.id,
    'latest_import_exported_at', latest.exported_at,
    'latest_import_fingerprint', latest.fingerprint,
    'new_undecided', (select count(*) from public.videos v where v.owner_id = uid and v.present and v.decision = 'undecided'
                        and latest.id is not null and v.first_seen_import = latest.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads in one response (PostgREST caps row sets at 1000; a single jsonb value is not capped).
-- security invoker: RLS decides what is returned.
-- ---------------------------------------------------------------------------
create function public.get_videos() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(v) - 'owner_id' - 'created_at' order by v.position nulls last, v.video_id), '[]'::jsonb)
  from public.videos v;
$$;

create function public.get_backup_tables() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'imports', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.imports x where x.status = 'committed'),
    'videos', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.video_id), '[]'::jsonb) from public.videos x),
    'import_changes', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id'), '[]'::jsonb) from public.import_changes x
                        join public.imports i on i.owner_id = x.owner_id and i.id = x.import_id and i.status = 'committed'),
    'saved_views', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.saved_views x),
    'action_log', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.action_log x),
    'cleanup_runs', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.cleanup_runs x),
    'reconciliations', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.reconciliations x)
  );
$$;

-- ---------------------------------------------------------------------------
-- Privileges and public wrappers
-- ---------------------------------------------------------------------------
revoke all on function private.begin_import(uuid, jsonb) from public, anon;
revoke all on function private.stage_import_items(uuid, integer, jsonb) from public, anon;
revoke all on function private.discard_import(uuid) from public, anon;
revoke all on function private.commit_import(uuid, uuid) from public, anon;
revoke all on function private.apply_decisions(uuid, text, jsonb) from public, anon;
revoke all on function private.undo_action(uuid, uuid) from public, anon;
revoke all on function private.create_cleanup_draft(uuid) from public, anon;
revoke all on function private.update_cleanup_draft(uuid, text[]) from public, anon;
revoke all on function private.approve_cleanup_run(uuid, integer) from public, anon;
revoke all on function private.mark_cleanup_exported(uuid) from public, anon;
revoke all on function private.cancel_cleanup_run(uuid) from public, anon;
revoke all on function private.commit_reconciliation(uuid, uuid, text[], text[], text[], jsonb) from public, anon;
revoke all on function private.restore_backup(jsonb, text) from public, anon;
grant execute on function private.begin_import(uuid, jsonb) to authenticated;
grant execute on function private.stage_import_items(uuid, integer, jsonb) to authenticated;
grant execute on function private.discard_import(uuid) to authenticated;
grant execute on function private.commit_import(uuid, uuid) to authenticated;
grant execute on function private.apply_decisions(uuid, text, jsonb) to authenticated;
grant execute on function private.undo_action(uuid, uuid) to authenticated;
grant execute on function private.create_cleanup_draft(uuid) to authenticated;
grant execute on function private.update_cleanup_draft(uuid, text[]) to authenticated;
grant execute on function private.approve_cleanup_run(uuid, integer) to authenticated;
grant execute on function private.mark_cleanup_exported(uuid) to authenticated;
grant execute on function private.cancel_cleanup_run(uuid) to authenticated;
grant execute on function private.commit_reconciliation(uuid, uuid, text[], text[], text[], jsonb) to authenticated;
grant execute on function private.restore_backup(jsonb, text) to authenticated;

create function public.begin_import(p_request_id uuid, p_meta jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.begin_import(p_request_id, p_meta); $$;
create function public.stage_import_items(p_import_id uuid, p_chunk integer, p_items jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.stage_import_items(p_import_id, p_chunk, p_items); $$;
create function public.discard_import(p_import_id uuid) returns void
language sql security invoker set search_path = '' as $$ select private.discard_import(p_import_id); $$;
create function public.commit_import(p_import_id uuid, p_baseline_import_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.commit_import(p_import_id, p_baseline_import_id); $$;
create function public.apply_decisions(p_request_id uuid, p_action text, p_changes jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.apply_decisions(p_request_id, p_action, p_changes); $$;
create function public.undo_action(p_request_id uuid, p_action uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.undo_action(p_request_id, p_action); $$;
create function public.create_cleanup_draft(p_request_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.create_cleanup_draft(p_request_id); $$;
create function public.update_cleanup_draft(p_run_id uuid, p_video_ids text[]) returns jsonb
language sql security invoker set search_path = '' as $$ select private.update_cleanup_draft(p_run_id, p_video_ids); $$;
create function public.approve_cleanup_run(p_run_id uuid, p_expected_count integer) returns jsonb
language sql security invoker set search_path = '' as $$ select private.approve_cleanup_run(p_run_id, p_expected_count); $$;
create function public.mark_cleanup_exported(p_run_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.mark_cleanup_exported(p_run_id); $$;
create function public.cancel_cleanup_run(p_run_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.cancel_cleanup_run(p_run_id); $$;
create function public.commit_reconciliation(p_request_id uuid, p_run_id uuid, p_confirmed text[], p_still_present text[], p_protected_missing text[], p_report jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.commit_reconciliation(p_request_id, p_run_id, p_confirmed, p_still_present, p_protected_missing, p_report); $$;
create function public.restore_backup(p_backup jsonb, p_mode text) returns jsonb
language sql security invoker set search_path = '' as $$ select private.restore_backup(p_backup, p_mode); $$;

revoke all on function public.begin_import(uuid, jsonb) from public, anon;
revoke all on function public.stage_import_items(uuid, integer, jsonb) from public, anon;
revoke all on function public.discard_import(uuid) from public, anon;
revoke all on function public.commit_import(uuid, uuid) from public, anon;
revoke all on function public.apply_decisions(uuid, text, jsonb) from public, anon;
revoke all on function public.undo_action(uuid, uuid) from public, anon;
revoke all on function public.create_cleanup_draft(uuid) from public, anon;
revoke all on function public.update_cleanup_draft(uuid, text[]) from public, anon;
revoke all on function public.approve_cleanup_run(uuid, integer) from public, anon;
revoke all on function public.mark_cleanup_exported(uuid) from public, anon;
revoke all on function public.cancel_cleanup_run(uuid) from public, anon;
revoke all on function public.commit_reconciliation(uuid, uuid, text[], text[], text[], jsonb) from public, anon;
revoke all on function public.restore_backup(jsonb, text) from public, anon;
revoke all on function public.get_videos() from public, anon;
revoke all on function public.get_backup_tables() from public, anon;
grant execute on function public.begin_import(uuid, jsonb) to authenticated;
grant execute on function public.stage_import_items(uuid, integer, jsonb) to authenticated;
grant execute on function public.discard_import(uuid) to authenticated;
grant execute on function public.commit_import(uuid, uuid) to authenticated;
grant execute on function public.apply_decisions(uuid, text, jsonb) to authenticated;
grant execute on function public.undo_action(uuid, uuid) to authenticated;
grant execute on function public.create_cleanup_draft(uuid) to authenticated;
grant execute on function public.update_cleanup_draft(uuid, text[]) to authenticated;
grant execute on function public.approve_cleanup_run(uuid, integer) to authenticated;
grant execute on function public.mark_cleanup_exported(uuid) to authenticated;
grant execute on function public.cancel_cleanup_run(uuid) to authenticated;
grant execute on function public.commit_reconciliation(uuid, uuid, text[], text[], text[], jsonb) to authenticated;
grant execute on function public.restore_backup(jsonb, text) to authenticated;
grant execute on function public.get_videos() to authenticated;
grant execute on function public.get_backup_tables() to authenticated;
