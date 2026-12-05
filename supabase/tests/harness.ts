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
export const SUPABASE_STUB = `
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text unique);

create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select auth.jwt() ->> 'role'
$$;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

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
  `);
}

export type Actor = { name: string; role: 'anon' | 'authenticated'; sub: string | null };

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
