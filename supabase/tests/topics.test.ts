import type { PGlite } from '@electric-sql/pglite';
import { emptyRuleConfig, normalizeTopic } from '@wlh/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER, STRANGER, createDb, rpc } from './harness';

const j = (x: unknown) => JSON.stringify(x);
const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';

let db: PGlite;
beforeEach(async () => {
  db = await createDb();
  await db.exec(`insert into public.videos (owner_id, video_id, title) values ('${OWNER}', '${A}', 'Loki'), ('${OWNER}', '${B}', 'Drugo'), ('${STRANGER}', 'ccccccccccc', 'Tuj')`);
});
afterEach(async () => {
  await db.close();
});

type State = { topics: { id: string; name: string }[]; overrides: { topic_id: string; video_id: string; kind: string }[] };
const state = (sub = OWNER) => rpc<State>(db, sub, 'get_topics');
const save = (t: Record<string, unknown>, sub = OWNER) => rpc<{ id: string; name: string }>(db, sub, 'save_topic', [j(t)]);
const set = (id: string, include: string[], exclude: string[], clear: string[], sub = OWNER) =>
  rpc<{ previous: unknown[] }>(db, sub, 'set_topic_overrides', [id, include, exclude, clear]);
const revision = async () => (await rpc<{ revision: string }>(db, OWNER, 'get_rules')).revision;

describe('topics', () => {
  it('save, rename, corrections with undo data, delete cascades', async () => {
    const t = await save({ name: ' Marvel ', config: { phrases: ['loki'] } });
    expect(normalizeTopic(t)).toMatchObject({ name: 'Marvel', config: { phrases: ['loki'] } });
    await save({ id: t.id, name: 'MCU', config: { phrases: ['thor'] } });
    expect((await state()).topics).toMatchObject([{ id: t.id, name: 'MCU', config: { phrases: ['thor'] } }]);

    expect(await set(t.id, [A], [B], [])).toEqual({ previous: [] });
    expect(await set(t.id, [B], [], [A])).toEqual({ previous: [{ video_id: A, kind: 'include' }, { video_id: B, kind: 'exclude' }] });
    expect((await state()).overrides).toEqual([{ topic_id: t.id, video_id: B, kind: 'include' }]);
    expect(await state(STRANGER)).toEqual({ topics: [], overrides: [] });
    await rpc(db, OWNER, 'delete_topic', [t.id]);
    expect(await state()).toEqual({ topics: [], overrides: [] });
  });

  it('rejects invalid input', async () => {
    const t = await save({ name: 'X' });
    await expect(save({ name: '  ' })).rejects.toThrow(/invalid topic name/);
    await expect(save({ name: 'X' })).rejects.toThrow(/already exists/);
    await expect(save({ name: 'Y', config: { phrases: 'loki' } })).rejects.toThrow(/must be an array/);
    await expect(save({ name: 'Y', config: [] })).rejects.toThrow(/invalid topic config/);
    await expect(save({ name: 'Y', config: { phrases: Array.from({ length: 3000 }, (_, i) => 'beseda ' + i) } })).rejects.toThrow(/invalid topic config/);
    await expect(set(t.id, [], [], [])).rejects.toThrow(/1 to 2000/);
    await expect(set(t.id, [A], [A], [])).rejects.toThrow(/listed twice/);
    await expect(set(t.id, ['ccccccccccc'], [], [])).rejects.toThrow(/unknown video/);
    await expect(set(t.id, [A], [], [], STRANGER)).rejects.toThrow(/topic not found/);
    await expect(rpc(db, STRANGER, 'delete_topic', [t.id])).rejects.toThrow(/topic not found/);
    await expect(set(t.id, null as unknown as string[], [A], null as unknown as string[])).resolves.toEqual({ previous: [] });
  });

  it('a topic used by a rule cannot be deleted; the message names the rule', async () => {
    const t = await save({ name: 'X' });
    const r = await rpc<{ rule: { id: string } }>(db, OWNER, 'save_rule', [j({ name: 'Moje pravilo', kind: 'keyword', tag: 'x', config: { ...emptyRuleConfig(), topics: [t.id] } })]);
    await expect(rpc(db, OWNER, 'delete_topic', [t.id])).rejects.toThrow(/topic_in_use: Moje pravilo/);
    await rpc(db, OWNER, 'delete_rule', [r.rule.id]);
    await rpc(db, OWNER, 'delete_topic', [t.id]);
  });

  it('the rules revision follows topics, corrections and group corrections, but only if a rule uses a topic', async () => {
    const t = await save({ name: 'X', config: { phrases: ['a'] } });
    await rpc(db, OWNER, 'save_rule', [j({ name: 'R', kind: 'keyword', tag: 'x', config: { ...emptyRuleConfig(), keywords: ['a'] } })]);
    const plain = await revision();
    await save({ id: t.id, name: 'X', config: { phrases: ['b'] } });
    expect(await revision()).toBe(plain);

    await rpc(db, OWNER, 'save_rule', [j({ name: 'T', kind: 'keyword', decision: 'delete', mode: 'always', config: { ...emptyRuleConfig(), topics: [t.id] } })]);
    const seen = [await revision()];
    const changed = async () => {
      const r = await revision();
      expect(seen).not.toContain(r);
      seen.push(r);
    };
    await save({ id: t.id, name: 'X', config: { phrases: ['c'] } });
    await changed();
    await set(t.id, [A], [], []);
    await changed();
    await set(t.id, [], [A], []);
    await changed();
    const g = await rpc<{ id: string }>(db, OWNER, 'save_group_override', [j({ kind: 'alias', payload: { channel_key: '@a', from: 'x', to: 'y' } })]);
    await changed();
    await rpc(db, OWNER, 'save_group_override', [j({ id: g.id, kind: 'alias', payload: { channel_key: '@a', from: 'x', to: 'z' } })]);
    await changed();
  });

  it('an import reviewed before a topic change is rejected and stays pending', async () => {
    const t = await save({ name: 'X', config: { phrases: ['loki'] } });
    await rpc(db, OWNER, 'save_rule', [j({ name: 'T', kind: 'keyword', decision: 'delete', mode: 'apply_undecided', config: { ...emptyRuleConfig(), topics: [t.id] } })]);
    const reviewed = await revision();
    const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', ['00000000-0000-4000-8000-000000000001', j({ item_count: 1, schema_version: 1, exported_at: '2026-12-24T00:00:00Z' })]);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j([{ video_id: A, title: 'Loki', position: 0 }])]);
    await save({ id: t.id, name: 'X', config: { phrases: ['thor'] } });
    await expect(rpc(db, OWNER, 'commit_import', [begin.import_id, null, j({ revision: reviewed, changes: [] })])).rejects.toThrow(/rules_changed/);
    const row = await db.query<{ status: string }>(`select status::text from public.imports where id = '${begin.import_id}'`);
    expect(row.rows[0]!.status).not.toBe('committed');
    await rpc(db, OWNER, 'commit_import', [begin.import_id, null, j({ revision: await revision(), changes: [] })]);
  });

  it('backup round trip; an older backup without topics restores', async () => {
    const t = await save({ name: 'X', config: { phrases: ['a'] } });
    await set(t.id, [A], [B], []);
    const tables = await rpc<Record<string, unknown[]>>(db, OWNER, 'get_backup_tables');
    expect([tables.topics!.length, tables.topic_overrides!.length]).toEqual([1, 2]);
    const backup = { format: 'watchlater-hub-backup', version: 1, exportedAt: '2026-12-24T00:00:00Z', tables };
    await expect(rpc(db, OWNER, 'restore_backup', [j(backup), 'empty'])).rejects.toThrow(/not empty/);
    await rpc(db, OWNER, 'restore_backup', [j(backup), 'replace']);
    expect(await rpc(db, OWNER, 'get_backup_tables')).toEqual(tables);
    const old = Object.fromEntries(Object.entries(tables).filter(([k]) => !k.startsWith('topic')));
    await rpc(db, OWNER, 'restore_backup', [j({ ...backup, tables: old }), 'replace']);
    expect(await state()).toEqual({ topics: [], overrides: [] });
  });
});
