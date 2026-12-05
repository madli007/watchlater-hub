import { pgDump } from '@electric-sql/pglite-tools/pg_dump';
import { describe, expect, it } from 'vitest';
import { ACTORS, OWNER, asActor, createDb } from './harness';

/**
 * Exercises docs/obnovitev.md on made-up data:
 * dump (same pg_dump flags as backup-repo/.github/workflows/backup.yml)
 * → empty database with the migrations → new user id → load → same row counts.
 */
export const BACKUP_DUMP_ARGS = [
  '--data-only',
  '--schema=public',
  '--no-owner',
  '--no-privileges',
  '--inserts',
  '--rows-per-insert=500',
];

const TABLES = [
  'imports',
  'videos',
  'import_items',
  'import_changes',
  'saved_views',
  'action_log',
  'cleanup_runs',
  'reconciliations',
];

const NEW_OWNER = '33333333-3333-4333-8333-333333333333';

async function seedFake(db: Awaited<ReturnType<typeof createDb>>) {
  await db.exec(`
    insert into public.imports (owner_id, id, source, status, committed_at, item_count)
      values ('${OWNER}', '00000000-0000-4000-8000-000000000001', 'file', 'committed', now(), 600);
    insert into public.imports (owner_id, id, source, status, baseline_import_id)
      values ('${OWNER}', '00000000-0000-4000-8000-000000000002', 'userscript', 'pending', '00000000-0000-4000-8000-000000000001');
    insert into public.videos (owner_id, video_id, title, decision, tags, note, first_seen_import, last_seen_import)
      select '${OWNER}', 'v' || lpad(g::text, 10, '0'), 'Izmišljen video ' || g || ' — "narekovaji" in ''apostrofi''',
        (array['undecided','keep','maybe','delete']::public.decision[])[1 + g % 4],
        array['oznaka' || (g % 5)], case when g % 7 = 0 then E'opomba\\nz novo vrstico' else '' end,
        '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'
      from generate_series(1, 1234) g;
    insert into public.import_items (owner_id, import_id, video_id, position, raw)
      select '${OWNER}', '00000000-0000-4000-8000-000000000002', 'v' || lpad(g::text, 10, '0'), g, jsonb_build_object('t', g)
      from generate_series(1, 600) g;
    insert into public.import_changes (owner_id, import_id, video_id, change_type)
      select '${OWNER}', '00000000-0000-4000-8000-000000000002', 'v' || lpad(g::text, 10, '0'), 'added'
      from generate_series(1, 50) g;
    insert into public.saved_views (owner_id, name, filters, is_default) values
      ('${OWNER}', 'Privzeti', '{"decision":"undecided"}', true), ('${OWNER}', 'Dolgi', '{"minDuration":3600}', false);
    insert into public.action_log (owner_id, action, payload)
      select '${OWNER}', 'decision', jsonb_build_object('n', g) from generate_series(1, 77) g;
    insert into public.cleanup_runs (owner_id, id, status, video_ids)
      values ('${OWNER}', '00000000-0000-4000-8000-0000000000c1', 'reconciled', array['v0000000004','v0000000008']);
    insert into public.reconciliations (owner_id, cleanup_run_id, confirmed_removed)
      values ('${OWNER}', '00000000-0000-4000-8000-0000000000c1', array['v0000000004']);
  `);
}

async function counts(db: Awaited<ReturnType<typeof createDb>>) {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    out[t] = (await db.query<{ n: number }>(`select count(*)::int as n from public.${t}`)).rows[0]!.n;
  }
  return out;
}

describe('backup → restore (docs/obnovitev.md)', () => {
  it('restores the same number of rows into an empty database under a new user id', async () => {
    const source = await createDb();
    await seedFake(source);
    const before = await counts(source);
    expect(before.videos).toBe(1234);

    const file = await pgDump({ pg: source, args: BACKUP_DUMP_ARGS });
    const dump = await file.text();
    await source.close();
    expect(dump).toContain('INSERT INTO public.videos');
    expect(dump).not.toMatch(/auth\.users/);

    // Step 3 of the procedure: the new account has a different id.
    const restoredSql = dump.replaceAll(OWNER, NEW_OWNER);

    const target = await createDb();
    await target.exec(`insert into auth.users (id, email) values ('${NEW_OWNER}', 'novi@watchlater.invalid')`);
    // The dump sets search_path, row_security etc. for its session; psql would end the session, here we reset it.
    await target.exec(`set session_replication_role = replica;\n${restoredSql}\nreset all;`);

    expect(await counts(target)).toEqual(before);

    // Foreign keys hold after the replica-mode load.
    const orphans = await target.query<{ n: number }>(`
      select count(*)::int as n from public.videos v
      left join public.imports i on i.owner_id = v.owner_id and i.id = v.first_seen_import
      where v.first_seen_import is not null and i.id is null`);
    expect(orphans.rows[0]!.n).toBe(0);

    // The new owner sees everything through RLS; nothing belongs to the old id any more.
    const newOwner = { name: 'owner', role: 'authenticated' as const, sub: NEW_OWNER };
    const visible = await asActor(target, newOwner, async (tx) => (await tx.query<{ n: number }>('select count(*)::int as n from public.videos')).rows[0]!.n);
    expect(visible).toBe(1234);
    const oldOwnerRows = await asActor(target, ACTORS[2]!, async (tx) => (await tx.query('select 1 from public.videos')).rows.length);
    expect(oldOwnerRows).toBe(0);

    // Text survives quoting and newlines.
    const sample = await target.query<{ title: string; note: string }>(`select title, note from public.videos where video_id = 'v0000000007'`);
    expect(sample.rows[0]).toEqual({ title: `Izmišljen video 7 — "narekovaji" in 'apostrofi'`, note: 'opomba\nz novo vrstico' });
    await target.close();
  });
});
