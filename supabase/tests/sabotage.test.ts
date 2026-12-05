import { describe, expect, it } from 'vitest';
import { ACTORS, OWNER, STRANGER, asActor, createDb, seedOwner } from './harness';

/**
 * Proves the access tests are meaningful: if a policy is loosened or a grant is added,
 * the same checks the access matrix uses detect the leak.
 */
describe('access tests fail when protection is removed', () => {
  it('a permissive policy on videos leaks owner rows to the stranger', async () => {
    const db = await createDb();
    await seedOwner(db, OWNER, 'A');
    await seedOwner(db, STRANGER, 'B');
    const stranger = ACTORS[1]!;
    const leaked = async () =>
      asActor(db, stranger, async (tx) => (await tx.query(`select 1 from public.videos where owner_id = '${OWNER}'`)).rows.length);

    expect(await leaked()).toBe(0);
    await db.exec(`
      drop policy videos_owner_select on public.videos;
      create policy videos_leak on public.videos for select to authenticated using (true);
    `);
    expect(await leaked()).toBeGreaterThan(0);
    await db.close();
  });

  it('a grant to anon is detected', async () => {
    const db = await createDb();
    await seedOwner(db, OWNER, 'A');
    const anon = ACTORS[0]!;
    const canRead = async () =>
      asActor(db, anon, async (tx) => {
        try {
          await tx.query('select 1 from public.imports');
          return true;
        } catch {
          return false;
        }
      });
    expect(await canRead()).toBe(false);
    await db.exec(`
      grant select on public.imports to anon;
      create policy imports_anon on public.imports for select to anon using (true);
    `);
    expect(await canRead()).toBe(true);
    await db.close();
  });

  it('disabling RLS is detected', async () => {
    const db = await createDb();
    await seedOwner(db, OWNER, 'A');
    const stranger = ACTORS[1]!;
    await db.exec('alter table public.action_log disable row level security');
    const rows = await asActor(db, stranger, async (tx) => (await tx.query(`select 1 from public.action_log where owner_id = '${OWNER}'`)).rows.length);
    expect(rows).toBeGreaterThan(0);
    await db.close();
  });
});
