import type { PGlite, Transaction } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTORS, OWNER, STRANGER, asActor, createDb, seedOwner, tryQuery, type Actor } from './harness';

type Op = 'select' | 'insert' | 'update' | 'delete';

const OWNER_IMPORT = OWNER.slice(0, 8) + '-0000-4000-8000-00000000000A';
const OWNER_RUN = OWNER.slice(0, 8) + '-0000-4000-8000-0000000000fA';
const OWNER_PLAN = OWNER.slice(0, 8) + '-0000-4000-8000-0000000000eA';

const OWNER_TOPIC = OWNER.slice(0, 8) + '-0000-4000-8000-0000000000dA';

const TABLES: Record<string, { insert: string; touch: string }> = {
  videos: {
    insert: `insert into public.videos (owner_id, video_id) values ('${OWNER}', 'newvideo001')`,
    touch: 'note',
  },
  imports: { insert: `insert into public.imports (owner_id, source) values ('${OWNER}', 'file')`, touch: 'counts' },
  import_items: {
    insert: `insert into public.import_items (owner_id, import_id, video_id) values ('${OWNER}', '${OWNER_IMPORT}', 'newvideo001')`,
    touch: 'raw',
  },
  import_changes: {
    insert: `insert into public.import_changes (owner_id, import_id, video_id, change_type) values ('${OWNER}', '${OWNER_IMPORT}', 'newvideo001', 'added')`,
    touch: 'fields',
  },
  saved_views: {
    insert: `insert into public.saved_views (owner_id, name) values ('${OWNER}', 'Nov pogled')`,
    touch: 'name',
  },
  action_log: { insert: `insert into public.action_log (owner_id, action) values ('${OWNER}', 'x')`, touch: 'payload' },
  cleanup_runs: { insert: `insert into public.cleanup_runs (owner_id) values ('${OWNER}')`, touch: 'video_ids' },
  reconciliations: {
    insert: `insert into public.reconciliations (owner_id, cleanup_run_id) values ('${OWNER}', '${OWNER_RUN}')`,
    touch: 'report',
  },
  ingest_tokens: {
    insert: `insert into public.ingest_tokens (owner_id, name, token_hash, prefix, scopes) values ('${OWNER}', 'x', repeat('c', 64), 'wlh_x', array['ingest'])`,
    touch: 'name',
  },
  rules: {
    insert: `insert into public.rules (owner_id, name, kind, tag) values ('${OWNER}', 'Novo pravilo', 'keyword', 'x')`,
    touch: 'name',
  },
  group_overrides: {
    insert: `insert into public.group_overrides (owner_id, kind) values ('${OWNER}', 'exclude')`,
    touch: 'payload',
  },
  watch_plans: { insert: `insert into public.watch_plans (owner_id, name) values ('${OWNER}', 'Nov plan')`, touch: 'name' },
  watch_plan_items: {
    insert: `insert into public.watch_plan_items (owner_id, plan_id, video_id) values ('${OWNER}', '${OWNER_PLAN}', 'ownerextra1')`,
    touch: 'outcome',
  },
  topics: { insert: `insert into public.topics (owner_id, name) values ('${OWNER}', 'Nova tematika')`, touch: 'name' },
  topic_overrides: {
    insert: `insert into public.topic_overrides (owner_id, topic_id, video_id, kind) values ('${OWNER}', '${OWNER_TOPIC}', 'ownerextra1', 'include')`,
    touch: 'kind',
  },
  ingest_items: {
    insert: `insert into public.ingest_items (owner_id, import_id, chunk, items, item_count) values ('${OWNER}', '${OWNER_IMPORT}', 7, '[]', 1)`,
    touch: 'items',
  },
};

/** What each actor is allowed to do with the OWNER's rows. */
function expected(actor: Actor, table: string, op: Op): 'denied' | 'none' | 'allowed' {
  if (actor.name === 'anon') return 'denied';
  if (op === 'select') return actor.name === 'owner' ? 'allowed' : 'none';
  if (table !== 'saved_views') return 'denied';
  if (actor.name === 'owner') return 'allowed';
  // stranger: insert into someone else's account violates the WITH CHECK, update/delete simply match nothing
  return op === 'insert' ? 'denied' : 'none';
}

async function run(tx: Transaction, table: string, op: Op) {
  const t = TABLES[table]!;
  switch (op) {
    case 'select':
      return tryQuery(tx, `select 1 from public.${table} where owner_id = '${OWNER}'`);
    case 'insert':
      return tryQuery(tx, t.insert);
    case 'update':
      return tryQuery(tx, `update public.${table} set ${t.touch} = ${t.touch} where owner_id = '${OWNER}'`);
    case 'delete':
      return tryQuery(tx, `delete from public.${table} where owner_id = '${OWNER}'`);
  }
}

let db: PGlite;

beforeAll(async () => {
  db = await createDb();
  await seedOwner(db, OWNER, 'A');
  await seedOwner(db, STRANGER, 'B');
  // Give the owner more videos than the stranger so RPC results are distinguishable.
  await db.exec(`
    insert into public.videos (owner_id, video_id, decision) values
      ('${OWNER}', 'ownerextra1', 'keep'), ('${OWNER}', 'ownerextra2', 'maybe'), ('${OWNER}', 'ownerextra3', 'delete');
  `);
});

afterAll(async () => {
  await db.close();
});

describe('table access matrix', () => {
  const ops: Op[] = ['select', 'insert', 'update', 'delete'];
  for (const actor of ACTORS) {
    for (const table of Object.keys(TABLES)) {
      for (const op of ops) {
        const want = expected(actor, table, op);
        it(`${actor.name} ${op} ${table} → ${want}`, async () => {
          const res = await asActor(db, actor, (tx) => run(tx, table, op));
          if (want === 'denied') {
            expect(res.ok, JSON.stringify(res)).toBe(false);
            if (!res.ok) expect(res.error).toMatch(/permission denied|row-level security/);
          } else if (want === 'none') {
            expect(res).toEqual({ ok: true, rows: 0 });
          } else {
            expect(res.ok, JSON.stringify(res)).toBe(true);
            if (res.ok && !(table === 'videos' && op === 'delete')) expect(res.rows).toBeGreaterThan(0);
          }
        });
      }
    }
  }

  it('the owner cannot physically delete videos even with privileges (trigger)', async () => {
    await expect(db.exec(`delete from public.videos where owner_id = '${OWNER}'`)).rejects.toThrow(/never physically deleted/);
  });

  it('the stranger only ever sees their own rows', async () => {
    const stranger = ACTORS.find((a) => a.name === 'stranger')!;
    for (const table of Object.keys(TABLES)) {
      const rows = await asActor(db, stranger, async (tx) => (await tx.query<{ owner_id: string }>(`select owner_id from public.${table}`)).rows);
      expect(rows.length, table).toBeGreaterThan(0);
      expect(rows.every((r) => r.owner_id === STRANGER), table).toBe(true);
    }
  });

  it('the stranger cannot move a saved view into the owner account', async () => {
    const stranger = ACTORS.find((a) => a.name === 'stranger')!;
    const res = await asActor(db, stranger, (tx) => tryQuery(tx, `update public.saved_views set owner_id = '${OWNER}'`));
    expect(res.ok).toBe(false);
  });
});

describe('RPC access', () => {
  type Overview = { videos_present: number; undecided: number; marked_delete: number; pending_imports: number };

  it('anon cannot call get_overview (public or private)', async () => {
    const anon = ACTORS[0]!;
    expect((await asActor(db, anon, (tx) => tryQuery(tx, 'select public.get_overview()'))).ok).toBe(false);
    expect((await asActor(db, anon, (tx) => tryQuery(tx, 'select private.get_overview()'))).ok).toBe(false);
  });

  it('authenticated without sub is rejected inside the definer function', async () => {
    const ghost: Actor = { name: 'ghost', role: 'authenticated', sub: null };
    const res = await asActor(db, ghost, (tx) => tryQuery(tx, 'select public.get_overview()'));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/not authenticated/);
  });

  it('each user only gets their own summary', async () => {
    const get = (actor: Actor) =>
      asActor(db, actor, async (tx) => (await tx.query<{ o: Overview }>('select public.get_overview() as o')).rows[0]!.o);
    const owner = await get(ACTORS[2]!);
    const stranger = await get(ACTORS[1]!);
    expect(owner).toMatchObject({ videos_present: 5, undecided: 1, marked_delete: 2, pending_imports: 0 });
    expect(stranger).toMatchObject({ videos_present: 2, undecided: 1, marked_delete: 1, pending_imports: 0 });
  });

  /** Every public RPC with a call that is valid apart from authentication. Add new RPCs here. */
  const RPC_CALLS: Record<string, string> = {
    get_overview: 'select public.get_overview()',
    get_videos: 'select public.get_videos()',
    get_backup_tables: 'select public.get_backup_tables()',
    begin_import: `select public.begin_import(gen_random_uuid(), '{"item_count":1,"schema_version":1,"exported_at":"2026-12-01T00:00:00Z"}')`,
    stage_import_items: `select public.stage_import_items(gen_random_uuid(), 0, '[{"video_id":"abcdefghijk"}]')`,
    discard_import: 'select public.discard_import(gen_random_uuid())',
    commit_import: 'select public.commit_import(gen_random_uuid(), null)',
    apply_decisions: `select public.apply_decisions(gen_random_uuid(), 'x', '[{"video_id":"ownerextra1","expected_version":1,"patch":{"decision":"delete"}}]')`,
    undo_action: 'select public.undo_action(gen_random_uuid(), gen_random_uuid())',
    create_cleanup_draft: 'select public.create_cleanup_draft(gen_random_uuid())',
    update_cleanup_draft: `select public.update_cleanup_draft('${OWNER_RUN}', '{}')`,
    approve_cleanup_run: `select public.approve_cleanup_run('${OWNER_RUN}', 1)`,
    mark_cleanup_exported: `select public.mark_cleanup_exported('${OWNER_RUN}')`,
    cancel_cleanup_run: `select public.cancel_cleanup_run('${OWNER_RUN}')`,
    commit_reconciliation: `select public.commit_reconciliation(gen_random_uuid(), '${OWNER_RUN}', '{}', '{}', '{}', '{}')`,
    restore_backup: `select public.restore_backup('{}', 'empty')`,
    create_ingest_token: `select public.create_ingest_token('x', array['ingest'])`,
    revoke_ingest_token: 'select public.revoke_ingest_token(gen_random_uuid())',
    adopt_script_import: `select public.adopt_script_import(gen_random_uuid(), '{"item_count":1}')`,
    discard_script_report: `select public.discard_script_report('${OWNER_RUN}')`,
    get_ingest_tokens: 'select public.get_ingest_tokens()',
    get_ingest_payload: `select public.get_ingest_payload('${OWNER_IMPORT}')`,
    get_rules: 'select public.get_rules()',
    save_rule: `select public.save_rule('{"name":"x","kind":"keyword","tag":"x","config":{}}')`,
    delete_rule: 'select public.delete_rule(gen_random_uuid())',
    apply_rule_changes: `select public.apply_rule_changes(gen_random_uuid(), 'x', 'rev', '[]')`,
    save_group_override: `select public.save_group_override('{"kind":"exclude","payload":{"video_ids":["ownerextra1"]}}')`,
    delete_group_override: 'select public.delete_group_override(gen_random_uuid())',
    save_watch_plan: `select public.save_watch_plan('{"name":"x"}')`,
    delete_watch_plan: `select public.delete_watch_plan('${OWNER_PLAN}')`,
    get_watch_plans: 'select public.get_watch_plans()',
    get_activity: 'select public.get_activity()',
    get_topics: 'select public.get_topics()',
    save_topic: `select public.save_topic('{"name":"x"}')`,
    delete_topic: `select public.delete_topic('${OWNER_TOPIC}')`,
    set_topic_overrides: `select public.set_topic_overrides('${OWNER_TOPIC}', array['ownerextra1'], '{}', '{}')`,
  };
  /** Read-only invoker functions: RLS filters them instead of require_user(). */
  const RLS_READS = new Set(['get_videos', 'get_backup_tables', 'get_ingest_tokens', 'get_ingest_payload', 'get_watch_plans', 'get_activity']);
  /** Only for the Edge Functions (service_role); the owner comes from the token. */
  const SERVICE_CALLS: Record<string, string> = {
    ingest_begin: `select public.ingest_begin(repeat('a', 64), gen_random_uuid(), '{}')`,
    ingest_stage: `select public.ingest_stage(repeat('a', 64), gen_random_uuid(), now(), 0, '[]')`,
    ingest_finish: `select public.ingest_finish(repeat('a', 64), gen_random_uuid())`,
    ingest_get_plan: `select public.ingest_get_plan(repeat('a', 64))`,
    ingest_submit_report: `select public.ingest_submit_report(repeat('a', 64), gen_random_uuid(), gen_random_uuid(), '{}')`,
  };

  it('the RPC matrix lists every function in public', async () => {
    const res = await db.query<{ name: string }>(`
      select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' order by 1`);
    expect(res.rows.map((r) => r.name)).toEqual([...Object.keys(RPC_CALLS), ...Object.keys(SERVICE_CALLS)].sort());
  });

  for (const [name, sql] of Object.entries(SERVICE_CALLS)) {
    it(`${name}: only service_role may call it (public and private)`, async () => {
      for (const actor of [...ACTORS, { name: 'ghost', role: 'authenticated', sub: null } as Actor]) {
        for (const q of [sql, sql.replace('public.', 'private.')]) {
          const res = await asActor(db, actor, (tx) => tryQuery(tx, q));
          expect(res.ok, `${actor.name}: ${q}`).toBe(false);
          if (!res.ok) expect(res.error).toMatch(/permission denied/);
        }
      }
      // service_role gets past the privilege check; the made-up token is then rejected.
      const service: Actor = { name: 'service', role: 'service_role', sub: null };
      for (const q of [sql, sql.replace('public.', 'private.')]) {
        const res = await asActor(db, service, (tx) => tryQuery(tx, q));
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error).toMatch(/invalid token/);
      }
    });
  }

  it('service_role cannot call the owner RPCs or private helpers', async () => {
    const service: Actor = { name: 'service', role: 'service_role', sub: null };
    for (const sql of ['select private.require_user()', 'select private.token_owner(null, null)', "select private.create_ingest_token('x', array['ingest'])", 'select private.get_overview()']) {
      const res = await asActor(db, service, (tx) => tryQuery(tx, sql));
      expect(res.ok, sql).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/permission denied/);
    }
  });

  it('clients cannot read token hashes', async () => {
    const owner = ACTORS[2]!;
    const res = await asActor(db, owner, (tx) => tryQuery(tx, 'select token_hash from public.ingest_tokens'));
    expect(res.ok).toBe(false);
    const ok = await asActor(db, owner, (tx) => tryQuery(tx, 'select id, name, prefix, scopes from public.ingest_tokens'));
    expect(ok).toEqual({ ok: true, rows: 1 });
  });

  for (const [name, sql] of Object.entries(RPC_CALLS)) {
    it(`${name}: anon denied, no-sub rejected or empty`, async () => {
      const anon = ACTORS[0]!;
      const res = await asActor(db, anon, (tx) => tryQuery(tx, sql));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/permission denied/);
      const priv = await asActor(db, anon, (tx) => tryQuery(tx, sql.replace('public.', 'private.')));
      if (!RLS_READS.has(name)) expect(priv.ok).toBe(false);

      const ghost: Actor = { name: 'ghost', role: 'authenticated', sub: null };
      const g = await asActor(db, ghost, (tx) => tryQuery(tx, sql));
      if (RLS_READS.has(name)) expect(g.ok).toBe(true);
      else {
        expect(g.ok).toBe(false);
        if (!g.ok) expect(g.error).toMatch(/not authenticated/);
      }
    });
  }

  it("the stranger's RPCs never touch the owner's data", async () => {
    const stranger = ACTORS[1]!;
    const before = await db.query('select video_id, decision, version from public.videos order by 1');
    const tries = [
      RPC_CALLS.apply_decisions!,
      RPC_CALLS.approve_cleanup_run!,
      RPC_CALLS.mark_cleanup_exported!,
      RPC_CALLS.cancel_cleanup_run!,
      RPC_CALLS.commit_reconciliation!,
      RPC_CALLS.update_cleanup_draft!,
      RPC_CALLS.delete_watch_plan!,
      RPC_CALLS.delete_topic!,
      RPC_CALLS.set_topic_overrides!,
      `select public.save_topic('{"id":"${OWNER_TOPIC}","name":"Prevzeta"}')`,
      `select public.save_watch_plan('{"id":"${OWNER_PLAN}","name":"Prevzet","items":[{"video_id":"ownerextra1"}]}')`,
      `select public.apply_rule_changes(gen_random_uuid(), 'x', md5(''), '[{"video_id":"ownerextra1","rule_id":"${OWNER_PLAN}","decision":"delete"}]')`,
    ];
    const runBefore = await db.query(`select status, video_ids from public.cleanup_runs where id = '${OWNER_RUN}'`);
    const ownerRows = `select (select count(*) from public.rules where owner_id = '${OWNER}')::int as rules,
      (select string_agg(name || ':' || (select count(*) from public.watch_plan_items i where i.plan_id = p.id), ',') from public.watch_plans p where owner_id = '${OWNER}') as plans,
      (select string_agg(name || ':' || (select count(*) from public.topic_overrides i where i.topic_id = p.id), ',') from public.topics p where owner_id = '${OWNER}') as topics`;
    const ownerBefore = await db.query(ownerRows);
    // All attempts in one transaction, then look at the owner's rows before it is rolled back.
    const seen = await asActor(db, stranger, async (tx) => {
      for (const sql of tries) await tryQuery(tx, sql);
      const reads = (await tx.query<{ v: { video_id: string }[] }>('select public.get_videos() as v')).rows[0]!.v;
      await tx.exec('reset role');
      const videos = await tx.query('select video_id, decision, version from public.videos order by 1');
      const run = await tx.query(`select status, video_ids from public.cleanup_runs where id = '${OWNER_RUN}'`);
      const owner = await tx.query(ownerRows);
      return { reads, videos: videos.rows, run: run.rows, owner: owner.rows };
    });
    expect(seen.reads.every((v) => !v.video_id.startsWith('ownerextra'))).toBe(true);
    expect(seen.videos).toEqual(before.rows);
    expect(seen.run).toEqual(runBefore.rows);
    expect(seen.owner).toEqual(ownerBefore.rows);
  });

  it('helper functions in private are not callable by clients', async () => {
    for (const actor of ACTORS) {
      const res = await asActor(db, actor, (tx) => tryQuery(tx, 'select private.require_user()'));
      expect(res.ok, actor.name).toBe(false);
    }
  });
});

describe('catalog guards (catch future migrations that forget something)', () => {
  it('every table in public has RLS enabled', async () => {
    const res = await db.query<{ relname: string }>(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
    expect(res.rows).toEqual([]);
  });

  it('anon has no privileges on any public table', async () => {
    const res = await db.query(`
      select table_name, privilege_type from information_schema.role_table_grants
      where grantee = 'anon' and table_schema in ('public', 'private')`);
    expect(res.rows).toEqual([]);
  });

  it('authenticated may only write saved_views directly', async () => {
    const res = await db.query<{ table_name: string }>(`
      select distinct table_name from information_schema.role_table_grants
      where grantee = 'authenticated' and table_schema = 'public' and privilege_type <> 'SELECT'`);
    expect(res.rows.map((r) => r.table_name)).toEqual(['saved_views']);
  });

  it('no ingest_* function is executable by authenticated', async () => {
    const res = await db.query<{ fn: string }>(`
      select p.oid::regprocedure::text as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.proname like 'ingest%'
        and has_function_privilege('authenticated', p.oid, 'execute')`);
    expect(res.rows).toEqual([]);
  });

  it('service_role may only execute the ingest_* functions in private', async () => {
    const res = await db.query<{ name: string }>(`
      select distinct p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and has_function_privilege('service_role', p.oid, 'execute') order by 1`);
    expect(res.rows.map((r) => r.name)).toEqual(['ingest_begin', 'ingest_finish', 'ingest_get_plan', 'ingest_stage', 'ingest_submit_report']);
  });

  it('no function in public or private is executable by anon or PUBLIC', async () => {
    const res = await db.query<{ fn: string }>(`
      select p.oid::regprocedure::text as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private')
        and (has_function_privilege('anon', p.oid, 'execute'))`);
    expect(res.rows).toEqual([]);
  });

  it('security definer functions live only in private and pin search_path', async () => {
    const res = await db.query<{ fn: string; schema: string; config: string[] | null }>(`
      select p.oid::regprocedure::text as fn, n.nspname as schema, p.proconfig as config
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.prosecdef`);
    expect(res.rows.length).toBeGreaterThan(0);
    for (const row of res.rows) {
      expect(row.schema, row.fn).toBe('private');
      expect(row.config ?? [], row.fn).toContain('search_path=""');
    }
  });
});
