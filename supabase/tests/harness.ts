import { PGlite, type Transaction } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));

export const OWNER = '11111111-1111-4111-8111-111111111111';
export const STRANGER = '22222222-2222-4222-8222-222222222222';

/**
 * Minimal stand-in for the parts of Supabase that the migrations rely on:
 * roles, auth.users, auth.uid(), auth.jwt() and Supabase's default grants
 * (everything granted to anon/authenticated, which the migrations must revoke).
 */
export const SUPABASE_STUB = readFileSync(fileURLToPath(new URL('./supabase-stub.sql', import.meta.url)), 'utf8');

export function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export async function createDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const file of migrationFiles()) {
    await db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
  }
  await db.exec(`
    insert into auth.users (id, email) values
      ('${OWNER}', 'owner@watchlater.invalid'),
      ('${STRANGER}', 'stranger@watchlater.invalid');
  `);
  return db;
}

/** Seeds one row in every table for the given owner (as superuser, bypassing RLS). */
export async function seedOwner(db: PGlite | Transaction, owner: string, suffix = 'A'): Promise<void> {
  const importId = owner.slice(0, 8) + '-0000-4000-8000-00000000000' + suffix;
  const runId = owner.slice(0, 8) + '-0000-4000-8000-0000000000f' + suffix;
  const planId = owner.slice(0, 8) + '-0000-4000-8000-0000000000e' + suffix;
  const topicId = owner.slice(0, 8) + '-0000-4000-8000-0000000000d' + suffix;
  const vid = (n: number) => `vid${suffix}${owner.slice(0, 1)}${String(n).padStart(6, '0')}`;
  await db.exec(`
    insert into public.imports (owner_id, id, source, status, committed_at, item_count)
      values ('${owner}', '${importId}', 'file', 'committed', now(), 2);
    insert into public.videos (owner_id, video_id, title, decision, first_seen_import, last_seen_import) values
      ('${owner}', '${vid(1)}', 'Prvi', 'undecided', '${importId}', '${importId}'),
      ('${owner}', '${vid(2)}', 'Drugi', 'delete', '${importId}', '${importId}');
    insert into public.import_items (owner_id, import_id, video_id, position)
      values ('${owner}', '${importId}', '${vid(1)}', 0);
    insert into public.import_changes (owner_id, import_id, video_id, change_type)
      values ('${owner}', '${importId}', '${vid(1)}', 'added');
    insert into public.saved_views (owner_id, name) values ('${owner}', 'Pogled ${suffix}');
    insert into public.action_log (owner_id, action) values ('${owner}', 'seed');
    insert into public.cleanup_runs (owner_id, id, video_ids) values ('${owner}', '${runId}', array['${vid(2)}']);
    insert into public.reconciliations (owner_id, cleanup_run_id) values ('${owner}', '${runId}');
    insert into public.ingest_tokens (owner_id, name, token_hash, prefix, scopes)
      values ('${owner}', 'Žeton ${suffix}', md5('${owner}') || md5('${suffix}'), 'wlh_test', array['ingest']);
    insert into public.ingest_items (owner_id, import_id, chunk, items, item_count)
      values ('${owner}', '${importId}', 0, '[{"videoId":"${vid(3)}"}]', 1);
    insert into public.rules (owner_id, name, kind, tag) values ('${owner}', 'Pravilo ${suffix}', 'keyword', 'oznaka');
    insert into public.group_overrides (owner_id, kind, payload) values ('${owner}', 'exclude', '{"video_ids":["${vid(1)}"]}');
    insert into public.watch_plans (owner_id, id, name) values ('${owner}', '${planId}', 'Plan ${suffix}');
    insert into public.watch_plan_items (owner_id, plan_id, video_id) values ('${owner}', '${planId}', '${vid(1)}');
    insert into public.topics (owner_id, id, name) values ('${owner}', '${topicId}', 'Tematika ${suffix}');
    insert into public.topic_overrides (owner_id, topic_id, video_id, kind) values ('${owner}', '${topicId}', '${vid(1)}', 'exclude');
  `);
}

export type Actor = { name: string; role: 'anon' | 'authenticated' | 'service_role'; sub: string | null };

export const ACTORS: Actor[] = [
  { name: 'anon', role: 'anon', sub: null },
  { name: 'stranger', role: 'authenticated', sub: STRANGER },
  { name: 'owner', role: 'authenticated', sub: OWNER },
];

/** Runs `fn` as the given actor inside a transaction that is always rolled back. */
export async function asActor<T>(db: PGlite, actor: Actor, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  let result: T | undefined;
  let error: unknown;
  await db
    .transaction(async (tx) => {
      const claims = JSON.stringify(actor.sub ? { sub: actor.sub, role: actor.role } : { role: actor.role });
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
      await tx.exec(`set local role ${actor.role}`);
      try {
        result = await fn(tx);
      } catch (e) {
        error = e;
      }
      await tx.rollback();
    })
    .catch(() => undefined);
  if (error) throw error;
  return result as T;
}

/**
 * Runs `fn` as an authenticated user in a transaction that is COMMITTED (for multi-step flows on a
 * throw-away database). Errors roll back and are rethrown.
 */
export async function asUser<T>(db: PGlite, sub: string, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: 'authenticated' })]);
    await tx.exec('set local role authenticated');
    return fn(tx);
  });
}

/** Calls `public.<fn>(...)` as the user and returns the single jsonb result. */
export async function rpc<T = Record<string, unknown>>(db: PGlite, sub: string, fn: string, args: unknown[] = []): Promise<T> {
  return asUser(db, sub, async (tx) => {
    const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
    const res = await tx.query<{ r: T }>(`select public.${fn}(${placeholders}) as r`, args.map((a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a)));
    return res.rows[0]!.r;
  });
}

export async function tryQuery(tx: Transaction, sql: string): Promise<{ ok: true; rows: number } | { ok: false; error: string }> {
  try {
    await tx.exec('savepoint t');
    const res = await tx.query(sql);
    const rows = res.affectedRows ?? res.rows.length;
    await tx.exec('release savepoint t');
    return { ok: true, rows: Math.max(rows, res.rows.length) };
  } catch (e) {
    await tx.exec('rollback to savepoint t');
    return { ok: false, error: (e as Error).message };
  }
}

/** Calls `public.<fn>(...)` as service_role (what the Edge Functions do) in a committed transaction. */
export async function serviceRpc<T = Record<string, unknown>>(db: PGlite, fn: string, args: unknown[] = []): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
    await tx.exec('set local role service_role');
    const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
    const res = await tx.query<{ r: T }>(`select public.${fn}(${placeholders}) as r`, args.map((a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a)));
    return res.rows[0]!.r;
  });
}

/**
 * The Edge Functions' `Rpc` (PostgREST with the service_role key), backed by PGlite: named arguments,
 * cast to the parameter types like PostgREST does, errors with their SQLSTATE.
 */
export function pgliteServiceRpc(db: PGlite) {
  return async (fn: string, args: Record<string, unknown>) => {
    const sig = await db.query<{ names: string[]; types: string[] }>(
      `select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) as t) as types
       from pg_proc p where p.proname = $1 and p.pronamespace = 'public'::regnamespace`,
      [fn],
    );
    const row = sig.rows[0];
    if (!row) return { ok: false as const, status: 404, code: 'PGRST202', message: 'function not found' };
    const names = Object.keys(args);
    const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}::${row.types[row.names.indexOf(n)]}`).join(', ')}) as r`;
    const params = names.map((n) => {
      const v = args[n];
      const type = row.types[row.names.indexOf(n)]!;
      if (v === null || v === undefined) return null;
      if (type === 'jsonb') return JSON.stringify(v);
      return v;
    });
    try {
      const data = await db.transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
        await tx.exec('set local role service_role');
        return (await tx.query<{ r: unknown }>(sql, params)).rows[0]!.r;
      });
      return { ok: true as const, data };
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return { ok: false as const, status: 400, code: err.code ?? null, message: err.message ?? String(e) };
    }
  };
}
