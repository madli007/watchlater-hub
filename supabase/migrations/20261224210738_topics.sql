-- Prompt 05: topics (franchise, world, theme).
-- Only definitions and manual corrections are stored. Membership is computed by the client
-- (packages/domain: assignTopics) and never written to videos.

create table public.topics (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  -- { phrases, negative, channels, channelLabels, series }
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 16384),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, id),
  unique (owner_id, name)
);

create table public.topic_overrides (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  topic_id uuid not null,
  video_id text not null,
  kind text not null check (kind in ('include', 'exclude')),
  created_at timestamptz not null default now(),
  primary key (owner_id, topic_id, video_id),
  foreign key (owner_id, topic_id) references public.topics (owner_id, id) on delete cascade,
  foreign key (owner_id, video_id) references public.videos (owner_id, video_id) on delete cascade
);
create index topic_overrides_video_idx on public.topic_overrides (owner_id, video_id);

create trigger topics_touch before update on public.topics
  for each row execute function private.touch_updated_at();

revoke all on public.topics, public.topic_overrides from anon, authenticated;
grant select on public.topics, public.topic_overrides to authenticated;
alter table public.topics enable row level security;
alter table public.topic_overrides enable row level security;
create policy topics_owner_select on public.topics
  for select to authenticated using (owner_id = (select auth.uid()));
create policy topic_overrides_owner_select on public.topic_overrides
  for select to authenticated using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Rules revision: a rule with a topic also depends on the topics, their corrections and the group
-- corrections (series). Those tables count by content: group_overrides are updated in place and have
-- no updated_at. Without such a rule the revision is the same as before this migration.
-- ---------------------------------------------------------------------------
create or replace function private.rules_revision(p_uid uuid) returns text
language sql
stable
set search_path = ''
as $$
  select md5(
    coalesce((select string_agg(r.id::text || '@' || (extract(epoch from r.updated_at) * 1000000)::bigint::text, ',' order by r.id)
              from public.rules r where r.owner_id = p_uid), '')
    || case when exists (
         select 1 from public.rules r
         where r.owner_id = p_uid and jsonb_typeof(r.config -> 'topics') = 'array' and jsonb_array_length(r.config -> 'topics') > 0
       ) then
         '|' || coalesce((select string_agg(t.id::text || t.config::text, ',' order by t.id) from public.topics t where t.owner_id = p_uid), '')
         || '|' || coalesce((select string_agg(o.topic_id::text || o.video_id || o.kind, ',' order by o.topic_id, o.video_id)
                             from public.topic_overrides o where o.owner_id = p_uid), '')
         || '|' || coalesce((select string_agg(g.id::text || g.kind || g.payload::text, ',' order by g.id)
                             from public.group_overrides g where g.owner_id = p_uid), '')
       else '' end);
$$;

-- ---------------------------------------------------------------------------
-- RPC
-- ---------------------------------------------------------------------------
create function private.get_topics() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  return jsonb_build_object(
    'topics', (select coalesce(jsonb_agg(to_jsonb(t) - 'owner_id' order by t.created_at, t.id), '[]'::jsonb) from public.topics t where t.owner_id = uid),
    'overrides', (select coalesce(jsonb_agg(jsonb_build_object('topic_id', o.topic_id, 'video_id', o.video_id, 'kind', o.kind) order by o.topic_id, o.video_id), '[]'::jsonb)
                  from public.topic_overrides o where o.owner_id = uid));
end;
$$;

-- p_topic: { id?, name, config }. Upsert by id.
create function private.save_topic(p_topic jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  rid uuid;
  v_name text;
  v_config jsonb;
  k text;
  rec public.topics;
begin
  if jsonb_typeof(p_topic) is distinct from 'object' then perform private.raise_bad_request('topic must be an object'); end if;
  v_name := btrim(coalesce(p_topic ->> 'name', ''));
  v_config := coalesce(p_topic -> 'config', '{}'::jsonb);
  if char_length(v_name) not between 1 and 100 then perform private.raise_bad_request('invalid topic name'); end if;
  if jsonb_typeof(v_config) <> 'object' or pg_column_size(v_config) > 16384 then perform private.raise_bad_request('invalid topic config'); end if;
  foreach k in array array['phrases', 'negative', 'channels', 'series'] loop
    if v_config ? k and jsonb_typeof(v_config -> k) <> 'array' then perform private.raise_bad_request('topic ' || k || ' must be an array'); end if;
  end loop;

  rid := nullif(p_topic ->> 'id', '')::uuid;
  if exists (select 1 from public.topics t where t.owner_id = uid and t.name = v_name and t.id is distinct from rid) then
    perform private.raise_bad_request('a topic with this name already exists');
  end if;
  if rid is not null and exists (select 1 from public.topics t where t.owner_id = uid and t.id = rid) then
    update public.topics t set name = v_name, config = v_config where t.owner_id = uid and t.id = rid returning * into rec;
  else
    if (select count(*) from public.topics t where t.owner_id = uid) >= 200 then perform private.raise_bad_request('at most 200 topics'); end if;
    insert into public.topics (owner_id, id, name, config) values (uid, coalesce(rid, gen_random_uuid()), v_name, v_config) returning * into rec;
  end if;
  return to_jsonb(rec) - 'owner_id';
end;
$$;

-- Refused while a rule uses the topic (the rule would silently stop matching).
create function private.delete_topic(p_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  used_by text;
begin
  select string_agg(r.name, ', ' order by r.name) into used_by
  from public.rules r where r.owner_id = uid and jsonb_typeof(r.config -> 'topics') = 'array' and (r.config -> 'topics') ? p_id::text;
  if used_by is not null then perform private.raise_bad_request('topic_in_use: ' || used_by); end if;
  delete from public.topics t where t.owner_id = uid and t.id = p_id;
  if not found then perform private.raise_bad_request('topic not found'); end if;
  return jsonb_build_object('id', p_id);
end;
$$;

-- Manual corrections of one topic. p_clear removes a correction. Returns the previous corrections of
-- the listed videos, so the client can offer an undo.
create function private.set_topic_overrides(p_topic_id uuid, p_include text[], p_exclude text[], p_clear text[]) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  v_all text[] := coalesce(p_include, '{}') || coalesce(p_exclude, '{}') || coalesce(p_clear, '{}');
  previous jsonb;
begin
  if not exists (select 1 from public.topics t where t.owner_id = uid and t.id = p_topic_id) then perform private.raise_bad_request('topic not found'); end if;
  if cardinality(v_all) not between 1 and 2000 then perform private.raise_bad_request('1 to 2000 videos per call'); end if;
  if (select count(distinct x) from unnest(v_all) x) <> cardinality(v_all) then perform private.raise_bad_request('a video is listed twice'); end if;
  if exists (select 1 from unnest(v_all) x where not exists (select 1 from public.videos v where v.owner_id = uid and v.video_id = x)) then
    perform private.raise_bad_request('unknown video');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('video_id', o.video_id, 'kind', o.kind) order by o.video_id), '[]'::jsonb) into previous
  from public.topic_overrides o where o.owner_id = uid and o.topic_id = p_topic_id and o.video_id = any (v_all);

  delete from public.topic_overrides o where o.owner_id = uid and o.topic_id = p_topic_id and o.video_id = any (coalesce(p_clear, '{}'));
  insert into public.topic_overrides (owner_id, topic_id, video_id, kind)
  select uid, p_topic_id, x, 'include' from unnest(coalesce(p_include, '{}')) x
  union all
  select uid, p_topic_id, x, 'exclude' from unnest(coalesce(p_exclude, '{}')) x
  on conflict (owner_id, topic_id, video_id) do update set kind = excluded.kind;
  return jsonb_build_object('previous', previous);
end;
$$;

-- ---------------------------------------------------------------------------
-- Backup: the two new tables (optional in older backups)
-- ---------------------------------------------------------------------------
create or replace function public.get_backup_tables() returns jsonb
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
    'reconciliations', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.reconciliations x),
    'rules', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.rules x),
    'group_overrides', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.group_overrides x),
    'watch_plans', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at), '[]'::jsonb) from public.watch_plans x),
    'watch_plan_items', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.plan_id, x.position), '[]'::jsonb) from public.watch_plan_items x),
    'topics', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at, x.id), '[]'::jsonb) from public.topics x),
    'topic_overrides', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.topic_id, x.video_id), '[]'::jsonb) from public.topic_overrides x)
  );
$$;

create or replace function private.restore_backup(p_backup jsonb, p_mode text) returns jsonb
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
  -- Tables added later are optional (older backups do not have them).
  t := t || jsonb_build_object(
    'rules', coalesce(t -> 'rules', '[]'::jsonb), 'group_overrides', coalesce(t -> 'group_overrides', '[]'::jsonb),
    'watch_plans', coalesce(t -> 'watch_plans', '[]'::jsonb), 'watch_plan_items', coalesce(t -> 'watch_plan_items', '[]'::jsonb),
    'topics', coalesce(t -> 'topics', '[]'::jsonb), 'topic_overrides', coalesce(t -> 'topic_overrides', '[]'::jsonb));
  if exists (
    select 1 from unnest(array['rules', 'group_overrides', 'watch_plans', 'watch_plan_items', 'topics', 'topic_overrides']) k
    where jsonb_typeof(t -> k) is distinct from 'array'
  ) then
    perform private.raise_bad_request('backup tables are invalid');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('wlh-import:' || uid::text, 0));

  if p_mode = 'empty' then
    if exists (select 1 from public.videos v where v.owner_id = uid)
       or exists (select 1 from public.imports i where i.owner_id = uid)
       or exists (select 1 from public.saved_views s where s.owner_id = uid)
       or exists (select 1 from public.action_log a where a.owner_id = uid)
       or exists (select 1 from public.cleanup_runs r where r.owner_id = uid)
       or exists (select 1 from public.rules r where r.owner_id = uid)
       or exists (select 1 from public.group_overrides g where g.owner_id = uid)
       or exists (select 1 from public.watch_plans p where p.owner_id = uid)
       or exists (select 1 from public.topics p where p.owner_id = uid) then
      perform private.raise_bad_request('the account is not empty');
    end if;
  else
    delete from public.topic_overrides o where o.owner_id = uid;
    delete from public.topics p where p.owner_id = uid;
    delete from public.watch_plan_items i where i.owner_id = uid;
    delete from public.watch_plans p where p.owner_id = uid;
    delete from public.group_overrides g where g.owner_id = uid;
    delete from public.rules r where r.owner_id = uid;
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
                             decision, decision_source, protected, tags, rule_tags, note, present, archived_at, first_seen_import, last_seen_import,
                             version, created_at, updated_at)
  select uid, r.video_id, coalesce(r.title, ''), r.channel_id, r.channel_name, r.channel_handle, r.duration_s, r.published_at_approx,
         r.published_text, r.view_count, r.views_text, r.thumbnail_url, coalesce(r.is_unavailable, false), r.watch_progress_pct,
         coalesce(r.badges, '{}'), r.position, coalesce(r.decision, 'undecided'),
         -- Backups made before decision_source existed: every decision counts as manual.
         case when x.v ? 'decision_source' then r.decision_source
              when coalesce(r.decision, 'undecided') <> 'undecided' then 'manual' end,
         coalesce(r.protected, false), coalesce(r.tags, '{}'),
         coalesce(r.rule_tags, '{}'), coalesce(r.note, ''), coalesce(r.present, true), r.archived_at, r.first_seen_import, r.last_seen_import,
         coalesce(r.version, 1), coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_array_elements(t -> 'videos') as x(v)
  cross join lateral jsonb_populate_record(null::public.videos, x.v) r;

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

  insert into public.rules (owner_id, id, name, kind, config, decision, tag, mode, priority, enabled, created_at, updated_at)
  select uid, r.id, r.name, r.kind, coalesce(r.config, '{}'), r.decision, r.tag, coalesce(r.mode, 'suggest'), coalesce(r.priority, 0),
         coalesce(r.enabled, true), coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.rules, t -> 'rules') r;

  insert into public.group_overrides (owner_id, id, kind, payload, created_at)
  select uid, r.id, r.kind, coalesce(r.payload, '{}'), coalesce(r.created_at, now())
  from jsonb_populate_recordset(null::public.group_overrides, t -> 'group_overrides') r;

  insert into public.watch_plans (owner_id, id, name, budget_minutes, created_at, updated_at)
  select uid, r.id, r.name, coalesce(r.budget_minutes, 120), coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.watch_plans, t -> 'watch_plans') r;

  insert into public.watch_plan_items (owner_id, plan_id, video_id, position, outcome, added_at, updated_at)
  select uid, r.plan_id, r.video_id, coalesce(r.position, 0), coalesce(r.outcome, 'pending'), coalesce(r.added_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.watch_plan_items, t -> 'watch_plan_items') r;

  insert into public.topics (owner_id, id, name, config, created_at, updated_at)
  select uid, r.id, r.name, coalesce(r.config, '{}'), coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.topics, t -> 'topics') r;

  insert into public.topic_overrides (owner_id, topic_id, video_id, kind, created_at)
  select uid, r.topic_id, r.video_id, r.kind, coalesce(r.created_at, now())
  from jsonb_populate_recordset(null::public.topic_overrides, t -> 'topic_overrides') r;

  return jsonb_build_object(
    'imports', jsonb_array_length(t -> 'imports'), 'videos', jsonb_array_length(t -> 'videos'),
    'import_changes', jsonb_array_length(t -> 'import_changes'), 'saved_views', jsonb_array_length(t -> 'saved_views'),
    'action_log', jsonb_array_length(t -> 'action_log'), 'cleanup_runs', jsonb_array_length(t -> 'cleanup_runs'),
    'reconciliations', jsonb_array_length(t -> 'reconciliations'), 'rules', jsonb_array_length(t -> 'rules'),
    'group_overrides', jsonb_array_length(t -> 'group_overrides'), 'watch_plans', jsonb_array_length(t -> 'watch_plans'),
    'watch_plan_items', jsonb_array_length(t -> 'watch_plan_items'),
    'topics', jsonb_array_length(t -> 'topics'), 'topic_overrides', jsonb_array_length(t -> 'topic_overrides'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Public wrappers and privileges
-- ---------------------------------------------------------------------------
create function public.get_topics() returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.get_topics(); $$;
create function public.save_topic(p_topic jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.save_topic(p_topic); $$;
create function public.delete_topic(p_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.delete_topic(p_id); $$;
create function public.set_topic_overrides(p_topic_id uuid, p_include text[], p_exclude text[], p_clear text[]) returns jsonb
language sql security invoker set search_path = '' as $$ select private.set_topic_overrides(p_topic_id, p_include, p_exclude, p_clear); $$;

revoke all on function private.get_topics() from public, anon;
grant execute on function private.get_topics() to authenticated;
revoke all on function private.save_topic(jsonb) from public, anon;
grant execute on function private.save_topic(jsonb) to authenticated;
revoke all on function private.delete_topic(uuid) from public, anon;
grant execute on function private.delete_topic(uuid) to authenticated;
revoke all on function private.set_topic_overrides(uuid, text[], text[], text[]) from public, anon;
grant execute on function private.set_topic_overrides(uuid, text[], text[], text[]) to authenticated;
revoke all on function public.get_topics() from public, anon;
grant execute on function public.get_topics() to authenticated;
revoke all on function public.save_topic(jsonb) from public, anon;
grant execute on function public.save_topic(jsonb) to authenticated;
revoke all on function public.delete_topic(uuid) from public, anon;
grant execute on function public.delete_topic(uuid) to authenticated;
revoke all on function public.set_topic_overrides(uuid, text[], text[], text[]) from public, anon;
grant execute on function public.set_topic_overrides(uuid, text[], text[], text[]) to authenticated;
