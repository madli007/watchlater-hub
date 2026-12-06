-- Watch Later Hub — rules, series/group corrections, watch plans, activity (prompt 04).
-- Same access model as before: clients only SELECT (RLS, owner_id = auth.uid()); every write is a
-- security definer function in `private` (empty search_path, private.require_user() first);
-- `public` only has security invoker wrappers.
--
-- * videos.decision_source: who set the decision. NULL = never decided (a rule may decide),
--   'manual' = the user (apply_decisions), 'rule:<uuid>' = a rule. Rules never touch protected
--   videos or videos whose decision was set by the user. Existing decisions are backfilled as 'manual'.
-- * Rules are evaluated on the client (packages/domain, the same function for the preview and the
--   write). The server checks the rules revision the preview was built from and re-checks that no
--   manual decision or protected video is touched.

-- ---------------------------------------------------------------------------
-- Decision source
-- ---------------------------------------------------------------------------
alter table public.videos add column decision_source text
  check (decision_source is null or decision_source = 'manual' or decision_source ~ '^rule:[0-9a-f-]{36}$');

-- Backfill without touching updated_at/version (a pure bookkeeping change, not a user edit).
alter table public.videos disable trigger videos_bump_version;
update public.videos set decision_source = 'manual' where decision <> 'undecided';
alter table public.videos enable trigger videos_bump_version;

create or replace function private.bump_video_version() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  if (new.decision, new.protected, new.tags, new.note, new.decision_source)
     is distinct from (old.decision, old.protected, old.tags, old.note, old.decision_source) then
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;
  return new;
end;
$$;

-- State recorded in action_log before/after (undo restores it). decision_source and rule_tags are
-- new keys; undo of older entries without them leaves those columns alone.
create or replace function private.user_state(v public.videos) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('decision', v.decision, 'protected', v.protected, 'tags', to_jsonb(v.tags), 'note', v.note,
                            'decision_source', v.decision_source, 'rule_tags', to_jsonb(v.rule_tags), 'version', v.version);
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.rules (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  kind text not null check (kind in ('keyword', 'channel', 'tag')),
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 16384),
  decision public.decision check (decision is null or decision <> 'undecided'),
  tag text check (tag is null or char_length(tag) between 1 and 50),
  mode text not null default 'suggest' check (mode in ('suggest', 'apply_undecided', 'always')),
  priority integer not null default 0 check (priority between -1000 and 1000),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, id),
  check (decision is not null or tag is not null)
);

create table public.group_overrides (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  kind text not null check (kind in ('merge', 'split', 'alias', 'exclude')),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 65536),
  created_at timestamptz not null default now(),
  primary key (owner_id, id)
);

create table public.watch_plans (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  budget_minutes integer not null default 120 check (budget_minutes between 0 and 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, id),
  unique (owner_id, name)
);

create table public.watch_plan_items (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  video_id text not null,
  position integer not null default 0 check (position >= 0),
  outcome text not null default 'pending' check (outcome in ('pending', 'watched', 'skipped')),
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, plan_id, video_id),
  foreign key (owner_id, plan_id) references public.watch_plans (owner_id, id) on delete cascade,
  foreign key (owner_id, video_id) references public.videos (owner_id, video_id) on delete cascade
);
create index watch_plan_items_order_idx on public.watch_plan_items (owner_id, plan_id, position);
create index watch_plan_items_video_idx on public.watch_plan_items (owner_id, video_id);

create trigger rules_touch before update on public.rules
  for each row execute function private.touch_updated_at();
create trigger watch_plans_touch before update on public.watch_plans
  for each row execute function private.touch_updated_at();
create trigger watch_plan_items_touch before update on public.watch_plan_items
  for each row execute function private.touch_updated_at();

revoke all on public.rules, public.group_overrides, public.watch_plans, public.watch_plan_items from anon, authenticated;
grant select on public.rules, public.group_overrides, public.watch_plans, public.watch_plan_items to authenticated;

alter table public.rules enable row level security;
alter table public.group_overrides enable row level security;
alter table public.watch_plans enable row level security;
alter table public.watch_plan_items enable row level security;

create policy rules_owner_select on public.rules
  for select to authenticated using (owner_id = (select auth.uid()));
create policy group_overrides_owner_select on public.group_overrides
  for select to authenticated using (owner_id = (select auth.uid()));
create policy watch_plans_owner_select on public.watch_plans
  for select to authenticated using (owner_id = (select auth.uid()));
create policy watch_plan_items_owner_select on public.watch_plan_items
  for select to authenticated using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Decisions: apply_decisions marks the source as manual, undo restores it
-- ---------------------------------------------------------------------------
create or replace function private.apply_decisions(p_request_id uuid, p_action text, p_changes jsonb) returns jsonb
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

  -- A decision the user sets is manual from now on: rules never change it again.
  update public.videos v set
    decision = coalesce((c.patch ->> 'decision')::public.decision, v.decision),
    decision_source = case when c.patch ? 'decision' then 'manual' else v.decision_source end,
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

create or replace function private.undo_action(p_request_id uuid, p_action uuid) returns jsonb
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
    note = u.before ->> 'note',
    decision_source = case when u.before ? 'decision_source' then u.before ->> 'decision_source' else v.decision_source end,
    rule_tags = case when u.before ? 'rule_tags' then private.jsonb_text_array(u.before -> 'rule_tags') else v.rule_tags end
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
-- Rules
-- ---------------------------------------------------------------------------
-- Changes whenever a rule is added, changed or deleted. The import preview carries it; a commit
-- with another revision is rejected (the preview no longer shows what would be written).
create function private.rules_revision(p_uid uuid) returns text
language sql
stable
set search_path = ''
as $$
  select md5(coalesce(string_agg(r.id::text || '@' || (extract(epoch from r.updated_at) * 1000000)::bigint::text, ',' order by r.id), ''))
  from public.rules r where r.owner_id = p_uid;
$$;
revoke all on function private.rules_revision(uuid) from public, anon, authenticated;

create function private.get_rules() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  return jsonb_build_object(
    'revision', private.rules_revision(uid),
    'rules', (select coalesce(jsonb_agg(to_jsonb(r) - 'owner_id' order by r.priority desc, r.created_at, r.id), '[]'::jsonb)
              from public.rules r where r.owner_id = uid));
end;
$$;

-- p_rule: { id?, name, kind, config, decision, tag, mode, priority, enabled }. Upsert by id.
create function private.save_rule(p_rule jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  rid uuid;
  v_tag text;
  rec public.rules;
begin
  if jsonb_typeof(p_rule) is distinct from 'object' then perform private.raise_bad_request('rule must be an object'); end if;
  if pg_column_size(p_rule) > 20000 then perform private.raise_bad_request('rule too large'); end if;
  if coalesce(p_rule ->> 'kind', '') not in ('keyword', 'channel', 'tag') then perform private.raise_bad_request('invalid rule kind'); end if;
  if coalesce(p_rule ->> 'mode', 'suggest') not in ('suggest', 'apply_undecided', 'always') then perform private.raise_bad_request('invalid rule mode'); end if;
  if p_rule ? 'decision' and jsonb_typeof(p_rule -> 'decision') <> 'null' and p_rule ->> 'decision' not in ('keep', 'maybe', 'delete') then
    perform private.raise_bad_request('invalid rule decision');
  end if;
  if jsonb_typeof(coalesce(p_rule -> 'config', '{}'::jsonb)) <> 'object' then perform private.raise_bad_request('config must be an object'); end if;
  if char_length(btrim(coalesce(p_rule ->> 'name', ''))) not between 1 and 100 then perform private.raise_bad_request('invalid rule name'); end if;
  v_tag := nullif((private.normalize_tags(array[coalesce(p_rule ->> 'tag', '')]))[1], '');
  if nullif(p_rule ->> 'decision', '') is null and v_tag is null then perform private.raise_bad_request('a rule needs a decision or a tag'); end if;

  rid := nullif(p_rule ->> 'id', '')::uuid;
  if rid is not null and exists (select 1 from public.rules r where r.owner_id = uid and r.id = rid) then
    update public.rules r set
      name = btrim(p_rule ->> 'name'),
      kind = p_rule ->> 'kind',
      config = coalesce(p_rule -> 'config', '{}'::jsonb),
      decision = nullif(p_rule ->> 'decision', '')::public.decision,
      tag = v_tag,
      mode = coalesce(p_rule ->> 'mode', 'suggest'),
      priority = coalesce((p_rule ->> 'priority')::integer, 0),
      enabled = coalesce((p_rule ->> 'enabled')::boolean, true)
    where r.owner_id = uid and r.id = rid
    returning * into rec;
  else
    if (select count(*) from public.rules r where r.owner_id = uid) >= 200 then
      perform private.raise_bad_request('at most 200 rules');
    end if;
    insert into public.rules (owner_id, id, name, kind, config, decision, tag, mode, priority, enabled)
    values (uid, coalesce(rid, gen_random_uuid()), btrim(p_rule ->> 'name'), p_rule ->> 'kind', coalesce(p_rule -> 'config', '{}'::jsonb),
            nullif(p_rule ->> 'decision', '')::public.decision, v_tag, coalesce(p_rule ->> 'mode', 'suggest'),
            coalesce((p_rule ->> 'priority')::integer, 0), coalesce((p_rule ->> 'enabled')::boolean, true))
    returning * into rec;
  end if;
  return jsonb_build_object('rule', to_jsonb(rec) - 'owner_id', 'revision', private.rules_revision(uid));
end;
$$;

-- Deleting a rule keeps what it decided (the decisions stay, marked with the old rule id, so an
-- `always` rule with the same outcome can take them over; undo of its actions still works).
create function private.delete_rule(p_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  delete from public.rules r where r.owner_id = uid and r.id = p_id;
  if not found then perform private.raise_bad_request('rule not found'); end if;
  return jsonb_build_object('revision', private.rules_revision(uid));
end;
$$;

-- Applies rule outcomes computed by the client (packages/domain: planRuleChanges).
-- p_changes: [{ video_id, rule_id, decision?: keep|maybe|delete, add_rule_tags?: text[] }]
-- A decision is written only if the video is present, not protected and its decision is undecided and
-- never set by the user, or was set by a rule. Everything else is skipped (and reported).
-- Not callable by clients; used by apply_rule_changes and commit_import.
create function private.apply_rule_changes_core(p_uid uuid, p_request_id uuid, p_label text, p_changes jsonb, p_import_id uuid) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  n integer;
  new_id uuid;
  items jsonb;
  applied jsonb;
  skipped jsonb;
  result jsonb;
begin
  if jsonb_typeof(p_changes) is distinct from 'array' then perform private.raise_bad_request('changes must be an array'); end if;
  n := jsonb_array_length(p_changes);
  if n > 50000 then perform private.raise_bad_request('at most 50000 rule changes'); end if;
  if n = 0 then
    return jsonb_build_object('applied', '[]'::jsonb, 'skipped', '[]'::jsonb, 'changed', 0, 'action_id', null);
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_changes) e
    where jsonb_typeof(e) <> 'object'
       or coalesce(e ->> 'video_id', '') !~ '^[A-Za-z0-9_-]{11}$'
       or coalesce(e ->> 'rule_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (e ? 'decision' and jsonb_typeof(e -> 'decision') <> 'null' and e ->> 'decision' not in ('keep', 'maybe', 'delete'))
       or (e ? 'add_rule_tags' and (jsonb_typeof(e -> 'add_rule_tags') <> 'array' or jsonb_array_length(e -> 'add_rule_tags') > 20))
       or pg_column_size(e) > 4096
  ) then
    perform private.raise_bad_request('invalid rule change');
  end if;

  drop table if exists pg_temp.wlh_rule_changes;
  create temp table wlh_rule_changes on commit drop as
    select e ->> 'video_id' as video_id, (e ->> 'rule_id')::uuid as rule_id,
           nullif(e ->> 'decision', '')::public.decision as decision,
           private.jsonb_text_array(coalesce(e -> 'add_rule_tags', '[]'::jsonb)) as add_rule_tags
    from jsonb_array_elements(p_changes) e;
  if (select count(distinct c.video_id) from pg_temp.wlh_rule_changes c) <> n then
    perform private.raise_bad_request('duplicate video_id');
  end if;

  perform 1 from public.videos v join pg_temp.wlh_rule_changes c on c.video_id = v.video_id where v.owner_id = p_uid for update of v;

  drop table if exists pg_temp.wlh_rule_ok;
  create temp table wlh_rule_ok on commit drop as
    select c.video_id, c.rule_id, c.add_rule_tags, private.user_state(v) as state,
           c.decision is not null and v.present and not v.protected
             and (v.decision_source like 'rule:%' or (v.decision = 'undecided' and v.decision_source is null)) as decision_ok,
           c.decision
    from pg_temp.wlh_rule_changes c
    join public.videos v on v.owner_id = p_uid and v.video_id = c.video_id
    where exists (select 1 from public.rules r where r.owner_id = p_uid and r.id = c.rule_id);

  update public.videos v set
    decision = case when o.decision_ok then o.decision else v.decision end,
    decision_source = case when o.decision_ok then 'rule:' || o.rule_id::text else v.decision_source end,
    rule_tags = private.normalize_tags(v.rule_tags || o.add_rule_tags)
  from pg_temp.wlh_rule_ok o
  where v.owner_id = p_uid and v.video_id = o.video_id;

  select coalesce(jsonb_agg(jsonb_build_object('video_id', v.video_id, 'version', v.version) order by v.video_id)
                  filter (where (o.state - 'version') <> (private.user_state(v) - 'version')), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('video_id', v.video_id, 'before', o.state - 'version', 'after', private.user_state(v) - 'version', 'version', v.version) order by v.video_id)
                  filter (where (o.state - 'version') <> (private.user_state(v) - 'version')), '[]'::jsonb)
    into applied, items
  from pg_temp.wlh_rule_ok o join public.videos v on v.owner_id = p_uid and v.video_id = o.video_id;

  select coalesce(jsonb_agg(c.video_id order by c.video_id), '[]'::jsonb) into skipped
  from pg_temp.wlh_rule_changes c
  where c.decision is not null
    and not exists (select 1 from pg_temp.wlh_rule_ok o where o.video_id = c.video_id and o.decision_ok);

  result := jsonb_build_object('applied', applied, 'skipped', skipped, 'changed', jsonb_array_length(items));
  if jsonb_array_length(items) = 0 then
    return result || jsonb_build_object('action_id', null);
  end if;
  insert into public.action_log (owner_id, request_id, action, payload)
  values (p_uid, p_request_id, left(p_label, 200),
          jsonb_build_object('kind', 'rules', 'import_id', p_import_id, 'items', items, 'result', result, 'count', jsonb_array_length(items)))
  returning id into new_id;
  return result || jsonb_build_object('action_id', new_id);
end;
$$;
revoke all on function private.apply_rule_changes_core(uuid, uuid, text, jsonb, uuid) from public, anon, authenticated;

-- Throws if the rules changed since the preview (p_revision) was built.
create function private.check_rules_revision(p_uid uuid, p_revision text) returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_revision is distinct from private.rules_revision(p_uid) then
    raise exception 'rules_changed: the rules changed since the preview was built' using errcode = '22023';
  end if;
end;
$$;
revoke all on function private.check_rules_revision(uuid, text) from public, anon, authenticated;

-- "Uporabi na obstoječih": the reviewed preview of one or more rules, as one undoable action.
create function private.apply_rule_changes(p_request_id uuid, p_label text, p_revision text, p_changes jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  existing public.action_log;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into existing from public.action_log a where a.owner_id = uid and a.request_id = p_request_id;
  if found then
    return (existing.payload -> 'result') || jsonb_build_object('action_id', existing.id, 'replayed', true);
  end if;
  if p_label is null or char_length(p_label) not between 1 and 200 then perform private.raise_bad_request('invalid action label'); end if;
  perform private.check_rules_revision(uid, p_revision);
  return private.apply_rule_changes_core(uid, p_request_id, p_label, p_changes, null) || jsonb_build_object('replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Import commit with rule outcomes in the same transaction
-- ---------------------------------------------------------------------------
-- The previous commit_import(uuid, uuid) stays as the inner step (not callable by clients).
drop function public.commit_import(uuid, uuid);
alter function private.commit_import(uuid, uuid) rename to commit_import_core;
revoke all on function private.commit_import_core(uuid, uuid) from public, anon, authenticated;

-- p_rules: { revision, changes } as built by the import preview. NULL is accepted only while no
-- enabled rule writes anything (old clients, accounts without rules).
create function private.commit_import(p_import_id uuid, p_baseline_import_id uuid, p_rules jsonb default null) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  res jsonb;
  rules_res jsonb;
begin
  if p_rules is null then
    if exists (select 1 from public.rules r where r.owner_id = uid and r.enabled and r.mode <> 'suggest') then
      raise exception 'rules_changed: the import preview has no rule outcome' using errcode = '22023';
    end if;
  elsif jsonb_typeof(p_rules) <> 'object' then
    perform private.raise_bad_request('rules must be an object');
  else
    -- Checked before anything is written, so a stale preview leaves the import pending.
    perform private.check_rules_revision(uid, p_rules ->> 'revision');
  end if;

  res := private.commit_import_core(p_import_id, p_baseline_import_id);
  if res ->> 'status' <> 'committed' or coalesce((res ->> 'replayed')::boolean, false) or p_rules is null then
    return res;
  end if;

  rules_res := private.apply_rule_changes_core(uid, p_import_id, 'Pravila ob uvozu', coalesce(p_rules -> 'changes', '[]'::jsonb), p_import_id);
  update public.imports i set counts = i.counts || jsonb_build_object('rules_changed', rules_res -> 'changed', 'rules_action_id', rules_res -> 'action_id')
  where i.owner_id = uid and i.id = p_import_id;
  return res || jsonb_build_object('rules', rules_res);
end;
$$;

-- ---------------------------------------------------------------------------
-- Group corrections
-- ---------------------------------------------------------------------------
-- p_override: { id?, kind, payload }. merge/split/exclude: payload.video_ids; alias: payload.channel_key, from, to.
create function private.save_group_override(p_override jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  v_kind text := p_override ->> 'kind';
  v_payload jsonb := p_override -> 'payload';
  rid uuid := nullif(p_override ->> 'id', '')::uuid;
  rec public.group_overrides;
begin
  if v_kind is null or v_kind not in ('merge', 'split', 'alias', 'exclude') then perform private.raise_bad_request('invalid override kind'); end if;
  if jsonb_typeof(v_payload) is distinct from 'object' or pg_column_size(v_payload) > 65536 then perform private.raise_bad_request('invalid override payload'); end if;
  if v_kind in ('merge', 'split', 'exclude') then
    if jsonb_typeof(v_payload -> 'video_ids') is distinct from 'array' or jsonb_array_length(v_payload -> 'video_ids') not between 1 and 2000
       or exists (select 1 from jsonb_array_elements(v_payload -> 'video_ids') e where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^[A-Za-z0-9_-]{11}$') then
      perform private.raise_bad_request('video_ids must be 1 to 2000 video ids');
    end if;
  else
    if char_length(coalesce(v_payload ->> 'channel_key', '')) not between 1 and 300
       or char_length(coalesce(v_payload ->> 'from', '')) not between 1 and 300
       or char_length(coalesce(v_payload ->> 'to', '')) not between 1 and 300 then
      perform private.raise_bad_request('alias needs channel_key, from and to');
    end if;
  end if;
  if char_length(coalesce(v_payload ->> 'title', '')) > 200 then perform private.raise_bad_request('title too long'); end if;

  if rid is not null and exists (select 1 from public.group_overrides g where g.owner_id = uid and g.id = rid) then
    update public.group_overrides g set kind = v_kind, payload = v_payload where g.owner_id = uid and g.id = rid returning * into rec;
  else
    if (select count(*) from public.group_overrides g where g.owner_id = uid) >= 1000 then
      perform private.raise_bad_request('at most 1000 group corrections');
    end if;
    insert into public.group_overrides (owner_id, id, kind, payload) values (uid, coalesce(rid, gen_random_uuid()), v_kind, v_payload)
    returning * into rec;
  end if;
  return to_jsonb(rec) - 'owner_id';
end;
$$;

create function private.delete_group_override(p_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  delete from public.group_overrides g where g.owner_id = uid and g.id = p_id;
  if not found then perform private.raise_bad_request('group correction not found'); end if;
  return jsonb_build_object('id', p_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Watch plans
-- ---------------------------------------------------------------------------
-- p_plan: { id?, name, budget_minutes, items?: [{ video_id, outcome }] }. When items is given it
-- replaces the plan's list (order = position); items keep their added_at.
create function private.save_watch_plan(p_plan jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  rid uuid := nullif(p_plan ->> 'id', '')::uuid;
  rec public.watch_plans;
  n integer;
begin
  if jsonb_typeof(p_plan) is distinct from 'object' then perform private.raise_bad_request('plan must be an object'); end if;
  if char_length(btrim(coalesce(p_plan ->> 'name', ''))) not between 1 and 100 then perform private.raise_bad_request('invalid plan name'); end if;
  if coalesce((p_plan ->> 'budget_minutes')::integer, 120) not between 0 and 100000 then perform private.raise_bad_request('invalid budget'); end if;

  if p_plan ? 'items' then
    if jsonb_typeof(p_plan -> 'items') <> 'array' then perform private.raise_bad_request('items must be an array'); end if;
    n := jsonb_array_length(p_plan -> 'items');
    if n > 2000 then perform private.raise_bad_request('at most 2000 videos per plan'); end if;
    if exists (
      select 1 from jsonb_array_elements(p_plan -> 'items') e
      where jsonb_typeof(e) <> 'object' or coalesce(e ->> 'video_id', '') !~ '^[A-Za-z0-9_-]{11}$'
         or coalesce(e ->> 'outcome', 'pending') not in ('pending', 'watched', 'skipped')
    ) then
      perform private.raise_bad_request('invalid plan item');
    end if;
    if (select count(distinct e ->> 'video_id') from jsonb_array_elements(p_plan -> 'items') e) <> n then
      perform private.raise_bad_request('duplicate video_id');
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_plan -> 'items') e
      where not exists (select 1 from public.videos v where v.owner_id = uid and v.video_id = e ->> 'video_id')
    ) then
      perform private.raise_bad_request('unknown video in plan');
    end if;
  end if;

  begin
    if rid is not null and exists (select 1 from public.watch_plans p where p.owner_id = uid and p.id = rid) then
      update public.watch_plans p set name = btrim(p_plan ->> 'name'), budget_minutes = coalesce((p_plan ->> 'budget_minutes')::integer, p.budget_minutes)
      where p.owner_id = uid and p.id = rid returning * into rec;
    else
      if (select count(*) from public.watch_plans p where p.owner_id = uid) >= 100 then
        perform private.raise_bad_request('at most 100 plans');
      end if;
      insert into public.watch_plans (owner_id, id, name, budget_minutes)
      values (uid, coalesce(rid, gen_random_uuid()), btrim(p_plan ->> 'name'), coalesce((p_plan ->> 'budget_minutes')::integer, 120))
      returning * into rec;
    end if;
  exception when unique_violation then
    perform private.raise_bad_request('a plan with this name already exists');
  end;

  if p_plan ? 'items' then
    delete from public.watch_plan_items i
    where i.owner_id = uid and i.plan_id = rec.id
      and not exists (select 1 from jsonb_array_elements(p_plan -> 'items') e where e ->> 'video_id' = i.video_id);
    insert into public.watch_plan_items (owner_id, plan_id, video_id, position, outcome)
    select uid, rec.id, e ->> 'video_id', (ord - 1)::integer, coalesce(e ->> 'outcome', 'pending')
    from jsonb_array_elements(p_plan -> 'items') with ordinality as a(e, ord)
    on conflict (owner_id, plan_id, video_id) do update
      set position = excluded.position, outcome = excluded.outcome
      where (public.watch_plan_items.position, public.watch_plan_items.outcome) is distinct from (excluded.position, excluded.outcome);
  end if;

  return to_jsonb(rec) - 'owner_id';
end;
$$;

create function private.delete_watch_plan(p_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  delete from public.watch_plans p where p.owner_id = uid and p.id = p_id;
  if not found then perform private.raise_bad_request('plan not found'); end if;
  return jsonb_build_object('id', p_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads (security invoker: RLS decides what is returned)
-- ---------------------------------------------------------------------------
create function public.get_watch_plans() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg((to_jsonb(p) - 'owner_id') || jsonb_build_object('items', coalesce((
      select jsonb_agg(jsonb_build_object('video_id', i.video_id, 'position', i.position, 'outcome', i.outcome, 'added_at', i.added_at, 'updated_at', i.updated_at)
                       order by i.position, i.video_id)
      from public.watch_plan_items i where i.owner_id = p.owner_id and i.plan_id = p.id), '[]'::jsonb))
    order by p.created_at), '[]'::jsonb)
  from public.watch_plans p;
$$;

-- Manual decisions per UTC day (statistics). Computed here because action_log payloads hold every
-- changed video (a bulk action of 5,000 videos is ~1 MB) and the client only needs the counts.
-- Undone actions, undo entries and rule actions are not counted.
create function public.get_activity() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'keep', d.keep, 'maybe', d.maybe, 'delete', d.del, 'undecided', d.und) order by d.day), '[]'::jsonb)
  from (
    select (a.created_at at time zone 'UTC')::date as day,
           count(*) filter (where e -> 'after' ->> 'decision' = 'keep') as keep,
           count(*) filter (where e -> 'after' ->> 'decision' = 'maybe') as maybe,
           count(*) filter (where e -> 'after' ->> 'decision' = 'delete') as del,
           count(*) filter (where e -> 'after' ->> 'decision' = 'undecided') as und
    from public.action_log a
    cross join lateral jsonb_array_elements(coalesce(a.payload -> 'items', '[]'::jsonb)) e
    where a.undone_at is null and not (a.payload ? 'undo_of') and coalesce(a.payload ->> 'kind', '') <> 'rules'
      and (e -> 'before' ->> 'decision') is distinct from (e -> 'after' ->> 'decision')
    group by 1
  ) d;
$$;

-- ---------------------------------------------------------------------------
-- Backup: the new tables are part of the backup (optional keys, so older backups still restore).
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
    'watch_plan_items', (select coalesce(jsonb_agg(to_jsonb(x) - 'owner_id' order by x.plan_id, x.position), '[]'::jsonb) from public.watch_plan_items x)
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
  -- Tables added later are optional (a backup made before prompt 04 has none).
  t := t || jsonb_build_object(
    'rules', coalesce(t -> 'rules', '[]'::jsonb), 'group_overrides', coalesce(t -> 'group_overrides', '[]'::jsonb),
    'watch_plans', coalesce(t -> 'watch_plans', '[]'::jsonb), 'watch_plan_items', coalesce(t -> 'watch_plan_items', '[]'::jsonb));
  if exists (
    select 1 from unnest(array['rules', 'group_overrides', 'watch_plans', 'watch_plan_items']) k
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
       or exists (select 1 from public.watch_plans p where p.owner_id = uid) then
      perform private.raise_bad_request('the account is not empty');
    end if;
  else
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

  return jsonb_build_object(
    'imports', jsonb_array_length(t -> 'imports'), 'videos', jsonb_array_length(t -> 'videos'),
    'import_changes', jsonb_array_length(t -> 'import_changes'), 'saved_views', jsonb_array_length(t -> 'saved_views'),
    'action_log', jsonb_array_length(t -> 'action_log'), 'cleanup_runs', jsonb_array_length(t -> 'cleanup_runs'),
    'reconciliations', jsonb_array_length(t -> 'reconciliations'), 'rules', jsonb_array_length(t -> 'rules'),
    'group_overrides', jsonb_array_length(t -> 'group_overrides'), 'watch_plans', jsonb_array_length(t -> 'watch_plans'),
    'watch_plan_items', jsonb_array_length(t -> 'watch_plan_items'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges and public wrappers
-- ---------------------------------------------------------------------------
revoke all on function private.get_rules() from public, anon;
revoke all on function private.save_rule(jsonb) from public, anon;
revoke all on function private.delete_rule(uuid) from public, anon;
revoke all on function private.apply_rule_changes(uuid, text, text, jsonb) from public, anon;
revoke all on function private.commit_import(uuid, uuid, jsonb) from public, anon;
revoke all on function private.save_group_override(jsonb) from public, anon;
revoke all on function private.delete_group_override(uuid) from public, anon;
revoke all on function private.save_watch_plan(jsonb) from public, anon;
revoke all on function private.delete_watch_plan(uuid) from public, anon;
grant execute on function private.get_rules() to authenticated;
grant execute on function private.save_rule(jsonb) to authenticated;
grant execute on function private.delete_rule(uuid) to authenticated;
grant execute on function private.apply_rule_changes(uuid, text, text, jsonb) to authenticated;
grant execute on function private.commit_import(uuid, uuid, jsonb) to authenticated;
grant execute on function private.save_group_override(jsonb) to authenticated;
grant execute on function private.delete_group_override(uuid) to authenticated;
grant execute on function private.save_watch_plan(jsonb) to authenticated;
grant execute on function private.delete_watch_plan(uuid) to authenticated;

create function public.get_rules() returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.get_rules(); $$;
create function public.save_rule(p_rule jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.save_rule(p_rule); $$;
create function public.delete_rule(p_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.delete_rule(p_id); $$;
create function public.apply_rule_changes(p_request_id uuid, p_label text, p_revision text, p_changes jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.apply_rule_changes(p_request_id, p_label, p_revision, p_changes); $$;
create function public.commit_import(p_import_id uuid, p_baseline_import_id uuid, p_rules jsonb default null) returns jsonb
language sql security invoker set search_path = '' as $$ select private.commit_import(p_import_id, p_baseline_import_id, p_rules); $$;
create function public.save_group_override(p_override jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.save_group_override(p_override); $$;
create function public.delete_group_override(p_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.delete_group_override(p_id); $$;
create function public.save_watch_plan(p_plan jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.save_watch_plan(p_plan); $$;
create function public.delete_watch_plan(p_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.delete_watch_plan(p_id); $$;

revoke all on function public.get_rules() from public, anon;
revoke all on function public.save_rule(jsonb) from public, anon;
revoke all on function public.delete_rule(uuid) from public, anon;
revoke all on function public.apply_rule_changes(uuid, text, text, jsonb) from public, anon;
revoke all on function public.commit_import(uuid, uuid, jsonb) from public, anon;
revoke all on function public.save_group_override(jsonb) from public, anon;
revoke all on function public.delete_group_override(uuid) from public, anon;
revoke all on function public.save_watch_plan(jsonb) from public, anon;
revoke all on function public.delete_watch_plan(uuid) from public, anon;
revoke all on function public.get_watch_plans() from public, anon;
revoke all on function public.get_activity() from public, anon;
grant execute on function public.get_rules() to authenticated;
grant execute on function public.save_rule(jsonb) to authenticated;
grant execute on function public.delete_rule(uuid) to authenticated;
grant execute on function public.apply_rule_changes(uuid, text, text, jsonb) to authenticated;
grant execute on function public.commit_import(uuid, uuid, jsonb) to authenticated;
grant execute on function public.save_group_override(jsonb) to authenticated;
grant execute on function public.delete_group_override(uuid) to authenticated;
grant execute on function public.save_watch_plan(jsonb) to authenticated;
grant execute on function public.delete_watch_plan(uuid) to authenticated;
grant execute on function public.get_watch_plans() to authenticated;
grant execute on function public.get_activity() to authenticated;
