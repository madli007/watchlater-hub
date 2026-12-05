-- Watch Later Hub — userscript ↔ hub sync (prompt 03).
-- * ingest_tokens: narrow-scope tokens for the userscript (only the SHA-256 hash is stored).
-- * ingest_items: raw v2 export chunks sent by the userscript; the hub reviews them exactly like a file
--   (parse → preview → stage → commit_import). Nothing reaches `videos` without the owner's review.
-- * cleanup_runs.script_*: the approved plan handed to the script and the report it sends back
--   (waits for review; commit_reconciliation stays the only way to apply it).
-- private.ingest_* are called by the Edge Functions with the service_role key: EXECUTE only for
-- service_role. They do not use auth.uid(); the owner is the token's owner.

grant usage on schema private to service_role;

-- ---------------------------------------------------------------------------
-- Tables and columns
-- ---------------------------------------------------------------------------
create table public.ingest_tokens (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  prefix text not null check (char_length(prefix) <= 20),
  scopes text[] not null check (cardinality(scopes) between 1 and 2 and scopes <@ array['ingest', 'cleanup']),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  rate_window_start timestamptz,
  rate_count integer not null default 0,
  primary key (owner_id, id),
  unique (token_hash)
);

create table public.ingest_items (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  import_id uuid not null,
  chunk integer not null check (chunk between 0 and 1000),
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  item_count integer not null check (item_count between 1 and 5000),
  created_at timestamptz not null default now(),
  primary key (owner_id, import_id, chunk),
  foreign key (owner_id, import_id) references public.imports (owner_id, id) on delete cascade
);

alter table public.imports
  add column ready_at timestamptz,
  add column source_meta jsonb not null default '{}'::jsonb check (pg_column_size(source_meta) <= 4096);

alter table public.cleanup_runs
  add column script_claimed_at timestamptz,
  add column script_report jsonb check (script_report is null or pg_column_size(script_report) <= 1048576),
  add column script_report_at timestamptz,
  add column script_report_request_id uuid;

revoke all on public.ingest_tokens, public.ingest_items from anon, authenticated;
-- The hash and the rate-limit counters are not readable by clients.
grant select (owner_id, id, name, prefix, scopes, created_at, last_used_at, revoked_at) on public.ingest_tokens to authenticated;
grant select on public.ingest_items to authenticated;

alter table public.ingest_tokens enable row level security;
alter table public.ingest_items enable row level security;
create policy ingest_tokens_owner_select on public.ingest_tokens
  for select to authenticated using (owner_id = (select auth.uid()));
create policy ingest_items_owner_select on public.ingest_items
  for select to authenticated using (owner_id = (select auth.uid()));

-- The raw script payload is only needed while the import waits for review.
create function private.drop_ingest_payload() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.ingest_items x where x.owner_id = new.owner_id and x.import_id = new.id;
  return new;
end;
$$;
revoke all on function private.drop_ingest_payload() from public, anon, authenticated;
create trigger imports_drop_ingest_payload after update of status on public.imports
  for each row when (new.status <> 'pending') execute function private.drop_ingest_payload();

-- ---------------------------------------------------------------------------
-- Tokens (owner, with a session)
-- ---------------------------------------------------------------------------
-- Hex SHA-256, the same value the Edge Function computes with WebCrypto.
create function private.token_hash(p_token text) returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;
revoke all on function private.token_hash(text) from public, anon, authenticated;

create function private.create_ingest_token(p_name text, p_scopes text[]) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  v_name text := btrim(coalesce(p_name, ''));
  v_scopes text[];
  v_token text;
  rec public.ingest_tokens;
begin
  if char_length(v_name) not between 1 and 100 then perform private.raise_bad_request('name must have 1 to 100 characters'); end if;
  select coalesce(array_agg(distinct s order by s), '{}'::text[]) into v_scopes from unnest(coalesce(p_scopes, '{}'::text[])) as u(s);
  if cardinality(v_scopes) = 0 or not (v_scopes <@ array['cleanup', 'ingest']) then
    perform private.raise_bad_request('scopes must be ingest and/or cleanup');
  end if;
  if (select count(*) from public.ingest_tokens t where t.owner_id = uid and t.revoked_at is null) >= 10 then
    perform private.raise_bad_request('at most 10 active tokens');
  end if;
  -- 2 × 122 random bits (gen_random_uuid uses the server's strong random source).
  v_token := 'wlh_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.ingest_tokens (owner_id, name, token_hash, prefix, scopes)
  values (uid, v_name, private.token_hash(v_token), left(v_token, 12), v_scopes)
  returning * into rec;
  -- The token itself is returned exactly once and never stored.
  return jsonb_build_object('id', rec.id, 'name', rec.name, 'prefix', rec.prefix, 'scopes', to_jsonb(rec.scopes),
                            'created_at', rec.created_at, 'token', v_token);
end;
$$;

create function private.revoke_ingest_token(p_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  rec public.ingest_tokens;
begin
  update public.ingest_tokens t set revoked_at = coalesce(t.revoked_at, now())
  where t.owner_id = uid and t.id = p_id
  returning * into rec;
  if not found then perform private.raise_bad_request('token not found'); end if;
  return jsonb_build_object('id', rec.id, 'revoked_at', rec.revoked_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- Token check for the Edge Functions (never callable by clients)
-- ---------------------------------------------------------------------------
-- Returns the token owner. Errors: 28000 unknown/revoked token, 42501 missing scope, WLH29 rate limit.
create function private.token_owner(p_token_hash text, p_scope text) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  t public.ingest_tokens;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  select * into t from public.ingest_tokens x where x.token_hash = p_token_hash for update;
  if not found or t.revoked_at is not null then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  if not (p_scope = any (t.scopes)) then
    raise exception 'token scope does not allow this' using errcode = '42501';
  end if;
  if t.rate_window_start is null or t.rate_window_start < now() - interval '1 minute' then
    update public.ingest_tokens x set rate_window_start = now(), rate_count = 1, last_used_at = now()
    where x.owner_id = t.owner_id and x.id = t.id;
  elsif t.rate_count >= 120 then
    raise exception 'too many requests' using errcode = 'WLH29';
  else
    update public.ingest_tokens x set rate_count = x.rate_count + 1, last_used_at = now()
    where x.owner_id = t.owner_id and x.id = t.id;
  end if;
  return t.owner_id;
end;
$$;
revoke all on function private.token_owner(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Ingest (scope `ingest`): begin → chunk … → finish. Only creates/fills a pending import.
-- ---------------------------------------------------------------------------
create function private.ingest_begin(p_token_hash text, p_request_id uuid, p_meta jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.token_owner(p_token_hash, 'ingest');
  existing public.imports;
  n integer;
  new_id uuid;
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into existing from public.imports i where i.owner_id = uid and i.request_id = p_request_id;
  if found then
    if existing.source <> 'userscript' then perform private.raise_bad_request('request_id already used'); end if;
    return jsonb_build_object('import_id', existing.id, 'status', existing.status, 'ready', existing.ready_at is not null, 'replayed', true);
  end if;

  if jsonb_typeof(p_meta) is distinct from 'object' then perform private.raise_bad_request('meta must be an object'); end if;
  if pg_column_size(p_meta) > 65536 then perform private.raise_bad_request('meta too large'); end if;
  n := (p_meta ->> 'item_count')::integer;
  if n is null or n < 1 or n > 50000 then perform private.raise_bad_request('item_count must be between 1 and 50000'); end if;
  if (p_meta ->> 'schema_version') is distinct from '2' then perform private.raise_bad_request('the userscript sends format v2'); end if;
  if (p_meta ->> 'exported_at') is null then perform private.raise_bad_request('exported_at is required'); end if;
  if char_length(p_meta ->> 'script_version') > 50 or char_length(p_meta ->> 'locale') > 20 then
    perform private.raise_bad_request('meta field too long');
  end if;
  if (p_meta ->> 'reported_total')::integer < 0 or (p_meta ->> 'hidden_unavailable')::integer < 0 then
    perform private.raise_bad_request('negative count');
  end if;
  if p_meta ? 'warnings' and (jsonb_typeof(p_meta -> 'warnings') <> 'array' or jsonb_array_length(p_meta -> 'warnings') > 20) then
    perform private.raise_bad_request('warnings must be an array of at most 20');
  end if;

  -- Only one script import waits for review: a newer one replaces older ones.
  delete from public.imports i where i.owner_id = uid and i.status = 'pending' and i.source = 'userscript';

  insert into public.imports (owner_id, request_id, source, status, schema_version, script_version, exported_at,
                              reported_total, item_count, warnings, source_meta)
  values (uid, p_request_id, 'userscript', 'pending', 2, p_meta ->> 'script_version', (p_meta ->> 'exported_at')::timestamptz,
          (p_meta ->> 'reported_total')::integer, n, coalesce(p_meta -> 'warnings', '[]'::jsonb),
          jsonb_strip_nulls(jsonb_build_object('locale', p_meta ->> 'locale', 'hidden_unavailable', (p_meta ->> 'hidden_unavailable')::integer)))
  returning id into new_id;

  return jsonb_build_object('import_id', new_id, 'status', 'pending', 'ready', false, 'replayed', false);
end;
$$;

-- p_items: v2 videos (already validated by the Edge Function with the zod schema from packages/domain).
-- Re-sending the same chunk replaces it.
create function private.ingest_stage(p_token_hash text, p_import_id uuid, p_exported_at timestamptz, p_chunk integer, p_items jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.token_owner(p_token_hash, 'ingest');
  imp public.imports;
  n integer;
  others integer;
begin
  select * into imp from public.imports i
  where i.owner_id = uid and i.id = p_import_id and i.source = 'userscript' for update;
  if not found then perform private.raise_bad_request('import not found'); end if;
  if imp.status <> 'pending' or imp.ready_at is not null then perform private.raise_bad_request('import is already finished'); end if;
  if imp.exported_at is distinct from p_exported_at then perform private.raise_bad_request('exported_at does not match the import'); end if;
  if p_chunk is null or p_chunk < 0 or p_chunk > 1000 then perform private.raise_bad_request('invalid chunk index'); end if;
  if jsonb_typeof(p_items) is distinct from 'array' then perform private.raise_bad_request('items must be an array'); end if;
  n := jsonb_array_length(p_items);
  if n < 1 or n > 5000 then perform private.raise_bad_request('a chunk has 1 to 5000 items'); end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object' or coalesce(e ->> 'videoId', '') !~ '^[A-Za-z0-9_-]{11}$' or pg_column_size(e) > 8192
  ) then
    perform private.raise_bad_request('invalid item (videoId format or size)');
  end if;
  if (select count(distinct e ->> 'videoId') from jsonb_array_elements(p_items) e) <> n then
    perform private.raise_bad_request('duplicate videoId in chunk');
  end if;
  if exists (
    select 1 from public.ingest_items x cross join lateral jsonb_array_elements(x.items) e
    where x.owner_id = uid and x.import_id = p_import_id and x.chunk <> p_chunk
      and e ->> 'videoId' in (select f ->> 'videoId' from jsonb_array_elements(p_items) f)
  ) then
    perform private.raise_bad_request('duplicate videoId across chunks');
  end if;
  select coalesce(sum(x.item_count), 0) into others from public.ingest_items x
  where x.owner_id = uid and x.import_id = p_import_id and x.chunk <> p_chunk;
  if others + n > imp.item_count then perform private.raise_bad_request('more items than announced'); end if;

  insert into public.ingest_items (owner_id, import_id, chunk, items, item_count)
  values (uid, p_import_id, p_chunk, p_items, n)
  on conflict (owner_id, import_id, chunk) do update set items = excluded.items, item_count = excluded.item_count, created_at = now();

  return jsonb_build_object('staged', others + n);
end;
$$;

create function private.ingest_finish(p_token_hash text, p_import_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.token_owner(p_token_hash, 'ingest');
  imp public.imports;
  staged integer;
begin
  select * into imp from public.imports i
  where i.owner_id = uid and i.id = p_import_id and i.source = 'userscript' for update;
  if not found then perform private.raise_bad_request('import not found'); end if;
  if imp.status <> 'pending' or imp.ready_at is not null then
    return jsonb_build_object('import_id', imp.id, 'status', imp.status, 'ready', true, 'replayed', true);
  end if;
  select coalesce(sum(x.item_count), 0) into staged from public.ingest_items x where x.owner_id = uid and x.import_id = p_import_id;
  if staged <> imp.item_count then perform private.raise_bad_request(format('staged %s of %s items', staged, imp.item_count)); end if;
  update public.imports i set ready_at = now() where i.owner_id = uid and i.id = p_import_id;
  return jsonb_build_object('import_id', imp.id, 'status', 'pending', 'ready', true, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup (scope `cleanup`): read the approved plan, send a report that waits for review.
-- ---------------------------------------------------------------------------
create function private.report_ids(p jsonb) returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(distinct x), '{}'::text[]) from (
    select coalesce(e ->> 'videoId', case when jsonb_typeof(e) = 'string' then e #>> '{}' end) as x
    from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) e
  ) a where x is not null;
$$;
revoke all on function private.report_ids(jsonb) from public, anon, authenticated;

create function private.ingest_get_plan(p_token_hash text) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.token_owner(p_token_hash, 'cleanup');
  run public.cleanup_runs;
  delete_ids text[];
  protected_ids text[];
begin
  select * into run from public.cleanup_runs r
  where r.owner_id = uid and r.status in ('approved', 'executing')
  order by r.approved_at desc nulls last, r.created_at desc limit 1
  for update;
  if not found then return jsonb_build_object('plan', null); end if;

  -- Handed to the script: "čaka na skripto" → executing.
  update public.cleanup_runs r set status = 'executing', exported_at = coalesce(r.exported_at, now()),
    script_claimed_at = coalesce(r.script_claimed_at, now())
  where r.owner_id = uid and r.id = run.id
  returning * into run;

  -- The plan is frozen, but a video whose decision changed after approval is never sent for deletion.
  select coalesce(array_agg(u.x order by u.ord), '{}'::text[]) into delete_ids
  from unnest(run.video_ids) with ordinality as u(x, ord)
  join public.videos v on v.owner_id = uid and v.video_id = u.x
  where v.present and v.decision = 'delete' and not v.protected;

  select coalesce(array_agg(v.video_id order by v.position nulls last, v.video_id), '{}'::text[]) into protected_ids
  from public.videos v
  where v.owner_id = uid and v.present and (v.protected or v.decision in ('keep', 'maybe'));

  return jsonb_build_object('plan', jsonb_build_object(
    'id', run.id,
    'approved_at', run.approved_at,
    'planned', cardinality(run.video_ids),
    'withdrawn', cardinality(run.video_ids) - cardinality(delete_ids),
    'delete_ids', to_jsonb(delete_ids),
    'protected_ids', to_jsonb(protected_ids)));
end;
$$;

create function private.ingest_submit_report(p_token_hash text, p_request_id uuid, p_plan_id uuid, p_report jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.token_owner(p_token_hash, 'cleanup');
  run public.cleanup_runs;
  confirmed text[];
  remaining text[];
begin
  if p_request_id is null then perform private.raise_bad_request('request_id is required'); end if;
  select * into run from public.cleanup_runs r where r.owner_id = uid and r.id = p_plan_id for update;
  if not found then perform private.raise_bad_request('plan not found'); end if;
  if run.script_report_request_id = p_request_id then
    return jsonb_build_object('received', true, 'replayed', true);
  end if;
  if run.status not in ('approved', 'executing', 'reconciled') then perform private.raise_bad_request('the plan is not approved'); end if;
  if jsonb_typeof(p_report) is distinct from 'object' or p_report ->> 'mode' is distinct from 'delete-reconciliation-report' then
    perform private.raise_bad_request('not a reconciliation report');
  end if;
  if pg_column_size(p_report) > 1048576 then perform private.raise_bad_request('report too large'); end if;
  confirmed := private.report_ids(p_report -> 'confirmedRemoved');
  remaining := private.report_ids(p_report -> 'remainingCandidates');
  if exists (
    select 1 from unnest(confirmed || remaining || private.report_ids(p_report -> 'protectedPresent') || private.report_ids(p_report -> 'missingProtected')) x
    where x !~ '^[A-Za-z0-9_-]{11}$'
  ) then
    perform private.raise_bad_request('invalid video id');
  end if;
  if not (confirmed <@ run.video_ids) or not (remaining <@ run.video_ids) then
    perform private.raise_bad_request('the report contains videos that are not in this plan');
  end if;

  update public.cleanup_runs r set script_report = p_report, script_report_at = now(), script_report_request_id = p_request_id,
    status = case when r.status = 'approved' then 'executing'::public.cleanup_status else r.status end
  where r.owner_id = uid and r.id = p_plan_id;
  return jsonb_build_object('received', true, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Hub side (owner, with a session)
-- ---------------------------------------------------------------------------
-- The hub takes over a finished script import: it stages its own reviewed rows (stage_import_items)
-- and commits with commit_import, exactly like a file import.
create function private.adopt_script_import(p_import_id uuid, p_meta jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  imp public.imports;
  n integer;
begin
  select * into imp from public.imports i
  where i.owner_id = uid and i.id = p_import_id and i.source = 'userscript' for update;
  if not found then perform private.raise_bad_request('import not found'); end if;
  if imp.status <> 'pending' or imp.ready_at is null then perform private.raise_bad_request('import is not waiting for review'); end if;
  if jsonb_typeof(p_meta) is distinct from 'object' then perform private.raise_bad_request('meta must be an object'); end if;
  n := (p_meta ->> 'item_count')::integer;
  if n is null or n < 1 or n > 50000 then perform private.raise_bad_request('item_count must be between 1 and 50000'); end if;
  if char_length(p_meta ->> 'fingerprint') > 64 then perform private.raise_bad_request('meta field too long'); end if;
  if pg_column_size(p_meta) > 65536 then perform private.raise_bad_request('meta too large'); end if;
  delete from public.import_items it where it.owner_id = uid and it.import_id = p_import_id;
  update public.imports i set item_count = n, fingerprint = p_meta ->> 'fingerprint',
    warnings = coalesce(p_meta -> 'warnings', i.warnings)
  where i.owner_id = uid and i.id = p_import_id;
  return jsonb_build_object('import_id', p_import_id, 'status', 'pending');
end;
$$;

create function private.discard_script_report(p_run_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  update public.cleanup_runs r set script_report = null, script_report_at = null
  where r.owner_id = uid and r.id = p_run_id;
  if not found then perform private.raise_bad_request('cleanup run not found'); end if;
  return jsonb_build_object('run_id', p_run_id);
end;
$$;

-- Abandoned uploads are cleaned up after an hour, but a finished script import waits for review.
create or replace function private.begin_import(p_request_id uuid, p_meta jsonb) returns jsonb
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

  delete from public.imports i
  where i.owner_id = uid and i.status = 'pending' and i.created_at < now() - interval '1 hour'
    and (i.source = 'file' or i.ready_at is null)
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

-- Overview: + the script import waiting for review, script reports waiting, active tokens.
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
                        and latest.id is not null and v.first_seen_import = latest.id),
    'script_import', (select jsonb_build_object('id', i.id, 'exported_at', i.exported_at, 'item_count', i.item_count,
                                                'ready_at', i.ready_at, 'script_version', i.script_version)
                      from public.imports i
                      where i.owner_id = uid and i.status = 'pending' and i.source = 'userscript' and i.ready_at is not null
                      order by i.created_at desc limit 1),
    'script_reports', (select count(*) from public.cleanup_runs r
                       where r.owner_id = uid and r.script_report is not null
                         and r.status in ('approved', 'executing', 'reconciled')
                         and (r.reconciled_at is null or r.script_report_at > r.reconciled_at)),
    'active_tokens', (select count(*) from public.ingest_tokens t where t.owner_id = uid and t.revoked_at is null)
  );
end;
$$;

-- Reads (security invoker: RLS decides what is returned).
create function public.get_ingest_tokens() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'prefix', t.prefix, 'scopes', to_jsonb(t.scopes),
                                               'created_at', t.created_at, 'last_used_at', t.last_used_at, 'revoked_at', t.revoked_at)
                            order by t.revoked_at is not null, t.created_at desc), '[]'::jsonb)
  from public.ingest_tokens t;
$$;

create function public.get_ingest_payload(p_import_id uuid) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'import', to_jsonb(i) - 'owner_id',
    'videos', coalesce((
      select jsonb_agg(e order by x.chunk, a.ord)
      from public.ingest_items x cross join lateral jsonb_array_elements(x.items) with ordinality as a(e, ord)
      where x.owner_id = i.owner_id and x.import_id = i.id), '[]'::jsonb))
  from public.imports i
  where i.id = p_import_id and i.source = 'userscript';
$$;

-- ---------------------------------------------------------------------------
-- Privileges and public wrappers
-- ---------------------------------------------------------------------------
revoke all on function private.create_ingest_token(text, text[]) from public, anon;
revoke all on function private.revoke_ingest_token(uuid) from public, anon;
revoke all on function private.adopt_script_import(uuid, jsonb) from public, anon;
revoke all on function private.discard_script_report(uuid) from public, anon;
grant execute on function private.create_ingest_token(text, text[]) to authenticated;
grant execute on function private.revoke_ingest_token(uuid) to authenticated;
grant execute on function private.adopt_script_import(uuid, jsonb) to authenticated;
grant execute on function private.discard_script_report(uuid) to authenticated;

revoke all on function private.ingest_begin(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.ingest_stage(text, uuid, timestamptz, integer, jsonb) from public, anon, authenticated;
revoke all on function private.ingest_finish(text, uuid) from public, anon, authenticated;
revoke all on function private.ingest_get_plan(text) from public, anon, authenticated;
revoke all on function private.ingest_submit_report(text, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function private.ingest_begin(text, uuid, jsonb) to service_role;
grant execute on function private.ingest_stage(text, uuid, timestamptz, integer, jsonb) to service_role;
grant execute on function private.ingest_finish(text, uuid) to service_role;
grant execute on function private.ingest_get_plan(text) to service_role;
grant execute on function private.ingest_submit_report(text, uuid, uuid, jsonb) to service_role;

create function public.create_ingest_token(p_name text, p_scopes text[]) returns jsonb
language sql security invoker set search_path = '' as $$ select private.create_ingest_token(p_name, p_scopes); $$;
create function public.revoke_ingest_token(p_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.revoke_ingest_token(p_id); $$;
create function public.adopt_script_import(p_import_id uuid, p_meta jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.adopt_script_import(p_import_id, p_meta); $$;
create function public.discard_script_report(p_run_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.discard_script_report(p_run_id); $$;

-- Wrappers for PostgREST (the Edge Functions call /rest/v1/rpc/ingest_* with the service_role key).
create function public.ingest_begin(p_token_hash text, p_request_id uuid, p_meta jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.ingest_begin(p_token_hash, p_request_id, p_meta); $$;
create function public.ingest_stage(p_token_hash text, p_import_id uuid, p_exported_at timestamptz, p_chunk integer, p_items jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.ingest_stage(p_token_hash, p_import_id, p_exported_at, p_chunk, p_items); $$;
create function public.ingest_finish(p_token_hash text, p_import_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select private.ingest_finish(p_token_hash, p_import_id); $$;
create function public.ingest_get_plan(p_token_hash text) returns jsonb
language sql security invoker set search_path = '' as $$ select private.ingest_get_plan(p_token_hash); $$;
create function public.ingest_submit_report(p_token_hash text, p_request_id uuid, p_plan_id uuid, p_report jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.ingest_submit_report(p_token_hash, p_request_id, p_plan_id, p_report); $$;

revoke all on function public.create_ingest_token(text, text[]) from public, anon;
revoke all on function public.revoke_ingest_token(uuid) from public, anon;
revoke all on function public.adopt_script_import(uuid, jsonb) from public, anon;
revoke all on function public.discard_script_report(uuid) from public, anon;
revoke all on function public.get_ingest_tokens() from public, anon;
revoke all on function public.get_ingest_payload(uuid) from public, anon;
grant execute on function public.create_ingest_token(text, text[]) to authenticated;
grant execute on function public.revoke_ingest_token(uuid) to authenticated;
grant execute on function public.adopt_script_import(uuid, jsonb) to authenticated;
grant execute on function public.discard_script_report(uuid) to authenticated;
grant execute on function public.get_ingest_tokens() to authenticated;
grant execute on function public.get_ingest_payload(uuid) to authenticated;

revoke all on function public.ingest_begin(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ingest_stage(text, uuid, timestamptz, integer, jsonb) from public, anon, authenticated;
revoke all on function public.ingest_finish(text, uuid) from public, anon, authenticated;
revoke all on function public.ingest_get_plan(text) from public, anon, authenticated;
revoke all on function public.ingest_submit_report(text, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_begin(text, uuid, jsonb) to service_role;
grant execute on function public.ingest_stage(text, uuid, timestamptz, integer, jsonb) to service_role;
grant execute on function public.ingest_finish(text, uuid) to service_role;
grant execute on function public.ingest_get_plan(text) to service_role;
grant execute on function public.ingest_submit_report(text, uuid, uuid, jsonb) to service_role;
