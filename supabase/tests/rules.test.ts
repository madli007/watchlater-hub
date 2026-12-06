import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildImportPreview,
  emptyRuleConfig,
  fakeVideoId,
  normalizeRule,
  parseExport,
  planImportRules,
  planRuleChanges,
  ruleChangesPayload,
  type ImportPreview,
  type Rule,
  type VideoRow,
} from '@wlh/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER, STRANGER, SUPABASE_STUB, createDb, migrationFiles, rpc } from './harness';

const j = (x: unknown) => JSON.stringify(x);
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

let db: PGlite;
beforeEach(async () => {
  db = await createDb();
});
afterEach(async () => {
  await db.close();
});

const videos = (sub = OWNER) => rpc<VideoRow[]>(db, sub, 'get_videos');
const byId = async (sub = OWNER) => new Map((await videos(sub)).map((v) => [v.video_id, v]));
const getRules = async (sub = OWNER) => {
  const r = await rpc<{ revision: string; rules: unknown[] }>(db, sub, 'get_rules');
  return { revision: r.revision, rules: r.rules.map(normalizeRule).filter((x): x is Rule => !!x) };
};
const saveRule = (rule: Record<string, unknown>, sub = OWNER) => rpc<{ rule: { id: string }; revision: string }>(db, sub, 'save_rule', [j(rule)]);

const vid = (n: number) => fakeVideoId(n);
const exp = (items: [number, string][], exportedAt = '2026-12-01T10:00:00.000Z') => ({
  schemaVersion: 1,
  exportedAt,
  videos: items.map(([n, title]) => ({ videoId: vid(n), title, channel: 'Kanal', channelUrl: 'https://www.youtube.com/@kanal', durationSeconds: 60 + n, uploaded: 'pred 2 leti' })),
});

/** The web app's import: preview + rule outcome from the same functions, then begin/stage/commit. */
async function importWithRules(e: unknown, opts: { rules?: 'fresh' | 'none' | { revision: string; changes: unknown[] }; requestId?: string } = {}) {
  const parsed = parseExport(e);
  if (!parsed.ok) throw new Error(parsed.error);
  const ov = await rpc<{ latest_import_id: string | null; latest_import_exported_at: string | null; latest_import_fingerprint: string | null }>(db, OWNER, 'get_overview');
  const current = await videos();
  const preview: ImportPreview = buildImportPreview(parsed.data, current, ov.latest_import_id ? { id: ov.latest_import_id, exported_at: ov.latest_import_exported_at, fingerprint: ov.latest_import_fingerprint } : null);
  const { revision, rules } = await getRules();
  const ruled = planImportRules(preview, current, rules, revision);
  const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [
    opts.requestId ?? uuid(),
    j({ item_count: preview.rows.length, schema_version: 1, exported_at: parsed.data.exportedAt, fingerprint: preview.fingerprint }),
  ]);
  await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j(preview.rows)]);
  const p = opts.rules === 'none' ? null : opts.rules && opts.rules !== 'fresh' ? j(opts.rules) : j(ruled.payload);
  const result = await rpc<Record<string, unknown> & { rules?: { changed: number; action_id: string | null; skipped: string[] } }>(db, OWNER, 'commit_import', [begin.import_id, preview.baselineImportId, p]);
  return { preview, ruled, result, importId: begin.import_id };
}

const decide = (changes: { video_id: string; expected_version: number; patch: Record<string, unknown> }[], sub = OWNER) =>
  rpc<{ action_id: string }>(db, sub, 'apply_decisions', [uuid(), 'test', j(changes)]);

describe('decision_source', () => {
  it('the migration backfills existing decisions as manual (real data already exists)', async () => {
    const dir = fileURLToPath(new URL('../migrations/', import.meta.url));
    const files = migrationFiles();
    const idx = files.findIndex((f) => f.includes('rules_groups_plans'));
    const old = new PGlite();
    try {
      await old.exec(SUPABASE_STUB);
      for (const f of files.slice(0, idx)) await old.exec(readFileSync(join(dir, f), 'utf8'));
      await old.exec(`
        insert into auth.users (id, email) values ('${OWNER}', 'o@watchlater.invalid');
        insert into public.videos (owner_id, video_id, decision, version) values
          ('${OWNER}', 'aaaaaaaaaaa', 'keep', 4), ('${OWNER}', 'bbbbbbbbbbb', 'delete', 2), ('${OWNER}', 'ccccccccccc', 'undecided', 3);`);
      const before = await old.query<{ video_id: string; updated_at: string }>('select video_id, updated_at::text from public.videos order by 1');
      for (const f of files.slice(idx)) await old.exec(readFileSync(join(dir, f), 'utf8'));
      const after = await old.query<{ video_id: string; decision_source: string | null; version: number; updated_at: string }>('select video_id, decision_source, version, updated_at::text from public.videos order by 1');
      expect(after.rows.map((r) => [r.video_id, r.decision_source, r.version])).toEqual([
        ['aaaaaaaaaaa', 'manual', 4],
        ['bbbbbbbbbbb', 'manual', 2],
        ['ccccccccccc', null, 3],
      ]);
      // Neither version (no false conflicts on other devices) nor updated_at changed.
      expect(after.rows.map((r) => r.updated_at)).toEqual(before.rows.map((r) => r.updated_at));
    } finally {
      await old.close();
    }
  });

  it('apply_decisions marks manual; undo restores the source; tags alone keep it', async () => {
    await importWithRules(exp([[1, 'A'], [2, 'B']]));
    let v = await byId();
    const a = await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { decision: 'keep' } }]);
    await decide([{ video_id: vid(2), expected_version: v.get(vid(2))!.version, patch: { add_tags: ['x'] } }]);
    v = await byId();
    expect(v.get(vid(1))!.decision_source).toBe('manual');
    expect(v.get(vid(2))!.decision_source).toBeNull();
    await rpc(db, OWNER, 'undo_action', [uuid(), a.action_id]);
    v = await byId();
    expect(v.get(vid(1))).toMatchObject({ decision: 'undecided', decision_source: null });
  });
});

describe('rules: storage and revision', () => {
  it('save, list, revision changes on every edit, delete', async () => {
    const empty = await getRules();
    const r1 = await saveRule({ name: 'Napovedniki', kind: 'keyword', config: { keywords: ['trailer'] }, decision: 'delete', tag: '  napovednik ', mode: 'apply_undecided', priority: 3 });
    expect(r1.revision).not.toBe(empty.revision);
    const listed = await getRules();
    expect(listed.revision).toBe(r1.revision);
    expect(listed.rules[0]).toMatchObject({ name: 'Napovedniki', tag: 'napovednik', decision: 'delete', priority: 3, mode: 'apply_undecided' });
    const r2 = await saveRule({ id: r1.rule.id, name: 'Napovedniki 2', kind: 'keyword', config: { keywords: ['trailer'] }, decision: 'maybe', mode: 'always' });
    expect(r2.revision).not.toBe(r1.revision);
    expect((await getRules()).rules).toHaveLength(1);
    const del = await rpc<{ revision: string }>(db, OWNER, 'delete_rule', [r1.rule.id]);
    expect(del.revision).toBe(empty.revision);
  });

  it('rejects invalid rules and keeps rules per owner', async () => {
    await expect(saveRule({ name: 'x', kind: 'keyword', config: {} })).rejects.toThrow(/decision or a tag/);
    await expect(saveRule({ name: 'x', kind: 'nope', tag: 'x' })).rejects.toThrow(/kind/);
    await expect(saveRule({ name: 'x', kind: 'keyword', tag: 'x', decision: 'undecided' })).rejects.toThrow(/decision/);
    await expect(saveRule({ name: '', kind: 'keyword', tag: 'x' })).rejects.toThrow(/name/);
    const r = await saveRule({ name: 'Moje', kind: 'keyword', tag: 'x' });
    expect((await getRules(STRANGER)).rules).toEqual([]);
    // The stranger cannot take over the owner's rule id.
    await saveRule({ id: r.rule.id, name: 'Tuje', kind: 'keyword', tag: 'y' }, STRANGER);
    expect((await getRules()).rules[0]!.name).toBe('Moje');
    await expect(rpc(db, STRANGER, 'delete_rule', [r.rule.id])).resolves.toBeTruthy();
    expect((await getRules()).rules).toHaveLength(1);
  });
});

describe('rules at import (same transaction)', () => {
  it('new videos get the rule outcome, a manual decision and protection stay, undo removes everything the rules did', async () => {
    await importWithRules(exp([[1, 'Trailer one'], [2, 'Trailer two'], [3, 'Trailer three'], [4, 'Other']]));
    let v = await byId();
    await decide([
      { video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { decision: 'keep' } },
      { video_id: vid(2), expected_version: v.get(vid(2))!.version, patch: { protected: true } },
    ]);
    await saveRule({ name: 'Napovedniki', kind: 'keyword', config: { keywords: ['trailer'] }, decision: 'delete', tag: 'napovednik', mode: 'always' });

    const { ruled, result } = await importWithRules(exp([[1, 'Trailer one'], [2, 'Trailer two'], [3, 'Trailer three'], [4, 'Other'], [5, 'Trailer five']], '2026-12-02T10:00:00.000Z'));
    expect(result.status).toBe('committed');
    // Preview = what was written.
    expect(ruled.plan.decisions.map((d) => d.video.video_id).sort()).toEqual([vid(3), vid(5)].sort());
    expect(result.rules!.changed).toBe(ruled.plan.changes.length);
    v = await byId();
    expect(v.get(vid(1))).toMatchObject({ decision: 'keep', decision_source: 'manual', rule_tags: ['napovednik'] });
    expect(v.get(vid(2))).toMatchObject({ decision: 'undecided', protected: true, rule_tags: ['napovednik'] });
    expect(v.get(vid(3))!.decision).toBe('delete');
    expect(v.get(vid(3))!.decision_source).toMatch(/^rule:/);
    expect(v.get(vid(5))).toMatchObject({ decision: 'delete', rule_tags: ['napovednik'] });
    expect(v.get(vid(4))).toMatchObject({ decision: 'undecided', rule_tags: [] });

    // One action in the history; undo leaves nothing of the rules behind.
    const undo = await rpc<{ status: string; restored: unknown[] }>(db, OWNER, 'undo_action', [uuid(), result.rules!.action_id]);
    expect(undo.status).toBe('undone');
    v = await byId();
    for (const n of [1, 2, 3, 5]) expect(v.get(vid(n))!.rule_tags).toEqual([]);
    expect(v.get(vid(3))).toMatchObject({ decision: 'undecided', decision_source: null });
    expect(v.get(vid(5))).toMatchObject({ decision: 'undecided', decision_source: null });
    expect(v.get(vid(1))).toMatchObject({ decision: 'keep', decision_source: 'manual' });
  });

  it('the server never overrides a manual decision, even if a client sends it', async () => {
    await importWithRules(exp([[1, 'A'], [2, 'B']]));
    const v = await byId();
    await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { decision: 'keep' } }]);
    const r = await saveRule({ name: 'Vse', kind: 'keyword', config: { keywords: ['a'] }, decision: 'delete', mode: 'apply_undecided' });
    const res = await rpc<{ changed: number; skipped: string[]; action_id: string | null }>(db, OWNER, 'apply_rule_changes', [
      uuid(),
      'Ročno',
      r.revision,
      j([
        { video_id: vid(1), rule_id: r.rule.id, decision: 'delete' },
        { video_id: vid(2), rule_id: r.rule.id, decision: 'delete' },
      ]),
    ]);
    expect(res.skipped).toEqual([vid(1)]);
    expect(res.changed).toBe(1);
    const after = await byId();
    expect(after.get(vid(1))!.decision).toBe('keep');
    expect(after.get(vid(2))!.decision).toBe('delete');
    // A rule id from another account is ignored.
    const foreign = await saveRule({ name: 'Tuje', kind: 'keyword', tag: 'x' }, STRANGER);
    const res2 = await rpc<{ changed: number }>(db, OWNER, 'apply_rule_changes', [uuid(), 'x', r.revision, j([{ video_id: vid(2), rule_id: foreign.rule.id, add_rule_tags: ['x'] }])]);
    expect(res2.changed).toBe(0);
  });

  it('changed rules since the preview: the commit is rejected and the import stays pending', async () => {
    await saveRule({ name: 'A', kind: 'keyword', config: { keywords: ['trailer'] }, decision: 'delete', mode: 'apply_undecided' });
    const parsed = parseExport(exp([[1, 'Trailer']]));
    if (!parsed.ok) throw new Error(parsed.error);
    const preview = buildImportPreview(parsed.data, [], null);
    const before = await getRules();
    const ruled = planImportRules(preview, [], before.rules, before.revision);
    const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [uuid(), j({ item_count: 1, schema_version: 1, exported_at: parsed.data.exportedAt })]);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j(preview.rows)]);
    // Rules change in another tab.
    await saveRule({ name: 'B', kind: 'keyword', config: { keywords: ['x'] }, tag: 'x', mode: 'always' });
    await expect(rpc(db, OWNER, 'commit_import', [begin.import_id, null, j(ruled.payload)])).rejects.toThrow(/rules_changed/);
    await expect(rpc(db, OWNER, 'commit_import', [begin.import_id, null, null])).rejects.toThrow(/rules_changed/);
    expect((await videos()).length).toBe(0);
    // A fresh preview commits the same staged import.
    const fresh = await getRules();
    const again = planImportRules(preview, [], fresh.rules, fresh.revision);
    const ok = await rpc<{ status: string; rules: { changed: number } }>(db, OWNER, 'commit_import', [begin.import_id, null, j(again.payload)]);
    expect(ok.status).toBe('committed');
    expect(ok.rules.changed).toBe(1);
    // Replay: nothing is applied twice.
    const replay = await rpc<{ replayed: boolean; rules?: unknown }>(db, OWNER, 'commit_import', [begin.import_id, null, j(again.payload)]);
    expect(replay.replayed).toBe(true);
    expect(replay.rules).toBeUndefined();
  });

  it('suggest-only rules do not block old clients (no p_rules)', async () => {
    await saveRule({ name: 'Predlog', kind: 'keyword', config: { keywords: ['x'] }, decision: 'keep', mode: 'suggest' });
    const { result } = await importWithRules(exp([[1, 'x']]), { rules: 'none' });
    expect(result.status).toBe('committed');
    expect((await byId()).get(vid(1))!.decision).toBe('undecided');
  });

  it('manual apply on existing videos = the domain preview, one undoable action', async () => {
    await importWithRules(exp([[1, 'Python osnove'], [2, 'Python live'], [3, 'Kuhanje']]));
    const r = await saveRule({ name: 'Python', kind: 'keyword', config: { keywords: ['python'], negative: ['live'] }, decision: 'keep', tag: 'programiranje', mode: 'suggest' });
    const { rules, revision } = await getRules();
    const plan = planRuleChanges(await videos(), rules, { kind: 'manual', ruleIds: new Set([r.rule.id]) });
    expect(plan.decisions.map((d) => d.video.video_id)).toEqual([vid(1)]);
    const res = await rpc<{ action_id: string; changed: number }>(db, OWNER, 'apply_rule_changes', [uuid(), 'Pravilo Python', revision, j(ruleChangesPayload(plan.changes))]);
    expect(res.changed).toBe(1);
    expect((await byId()).get(vid(1))).toMatchObject({ decision: 'keep', rule_tags: ['programiranje'] });
    const log = await db.query<{ action: string; payload: { kind: string } }>(`select action, payload from public.action_log where id = '${res.action_id}'`);
    expect(log.rows[0]).toMatchObject({ action: 'Pravilo Python', payload: { kind: 'rules' } });
    // A manual decision afterwards takes the video away from the rule for good.
    const v = await byId();
    await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { decision: 'keep' } }]);
    expect((await byId()).get(vid(1))!.decision_source).toBe('manual');
    expect(planRuleChanges(await videos(), [{ ...rules[0]!, decision: 'delete' }], { kind: 'manual', ruleIds: new Set([r.rule.id]) }).skippedManual).toHaveLength(1);
  });
});

describe('watch plans and group corrections', () => {
  it('save with items, replace order and outcomes, unknown videos rejected, per owner', async () => {
    await importWithRules(exp([[1, 'A'], [2, 'B'], [3, 'C']]));
    const plan = await rpc<{ id: string }>(db, OWNER, 'save_watch_plan', [j({ name: 'Vikend', budget_minutes: 90, items: [{ video_id: vid(1) }, { video_id: vid(2) }] })]);
    await rpc(db, OWNER, 'save_watch_plan', [j({ id: plan.id, name: 'Vikend', budget_minutes: 60, items: [{ video_id: vid(3) }, { video_id: vid(1), outcome: 'watched' }] })]);
    const plans = await rpc<{ id: string; name: string; budget_minutes: number; items: { video_id: string; position: number; outcome: string }[] }[]>(db, OWNER, 'get_watch_plans');
    expect(plans).toHaveLength(1);
    expect(plans[0]!.budget_minutes).toBe(60);
    expect(plans[0]!.items.map((i) => [i.video_id, i.position, i.outcome])).toEqual([
      [vid(3), 0, 'pending'],
      [vid(1), 1, 'watched'],
    ]);
    await expect(rpc(db, OWNER, 'save_watch_plan', [j({ name: 'Drug', items: [{ video_id: 'zzzzzzzzzzz' }] })])).rejects.toThrow(/unknown video/);
    await expect(rpc(db, OWNER, 'save_watch_plan', [j({ name: 'Vikend' })])).rejects.toThrow(/already exists/);
    await expect(rpc(db, STRANGER, 'save_watch_plan', [j({ name: 'X', items: [{ video_id: vid(1) }] })])).rejects.toThrow(/unknown video/);
    expect(await rpc(db, STRANGER, 'get_watch_plans')).toEqual([]);
    await rpc(db, OWNER, 'delete_watch_plan', [plan.id]);
    expect(await rpc(db, OWNER, 'get_watch_plans')).toEqual([]);
  });

  it('group corrections are validated', async () => {
    const ok = await rpc<{ id: string; kind: string }>(db, OWNER, 'save_group_override', [j({ kind: 'merge', payload: { video_ids: [vid(1), vid(2)], title: 'Skupaj' } })]);
    expect(ok.kind).toBe('merge');
    await rpc(db, OWNER, 'save_group_override', [j({ kind: 'alias', payload: { channel_key: '@kanal', from: 'tlou', to: 'the last of us' } })]);
    await expect(rpc(db, OWNER, 'save_group_override', [j({ kind: 'merge', payload: { video_ids: ['bad'] } })])).rejects.toThrow(/video ids/);
    await expect(rpc(db, OWNER, 'save_group_override', [j({ kind: 'alias', payload: { from: 'x' } })])).rejects.toThrow(/alias/);
    await expect(rpc(db, OWNER, 'save_group_override', [j({ kind: 'other', payload: {} })])).rejects.toThrow(/kind/);
    await rpc(db, OWNER, 'delete_group_override', [ok.id]);
    await expect(rpc(db, OWNER, 'delete_group_override', [ok.id])).rejects.toThrow(/not found/);
  });
});

describe('activity for statistics', () => {
  it('counts manual decisions per day; undone actions, undo entries and rules are not counted', async () => {
    await importWithRules(exp([[1, 'A'], [2, 'B'], [3, 'C'], [4, 'Trailer']]));
    let v = await byId();
    await decide([
      { video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { decision: 'keep' } },
      { video_id: vid(2), expected_version: v.get(vid(2))!.version, patch: { decision: 'delete' } },
    ]);
    v = await byId();
    const undone = await decide([{ video_id: vid(3), expected_version: v.get(vid(3))!.version, patch: { decision: 'maybe' } }]);
    await rpc(db, OWNER, 'undo_action', [uuid(), undone.action_id]);
    v = await byId();
    await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { add_tags: ['x'] } }]);
    const r = await saveRule({ name: 'T', kind: 'keyword', config: { keywords: ['trailer'] }, decision: 'delete', mode: 'suggest' });
    const plan = planRuleChanges(await videos(), (await getRules()).rules, { kind: 'manual', ruleIds: new Set([r.rule.id]) });
    await rpc(db, OWNER, 'apply_rule_changes', [uuid(), 'Pravilo', r.revision, j(ruleChangesPayload(plan.changes))]);
    const activity = await rpc<{ day: string; keep: number; maybe: number; delete: number; undecided: number }[]>(db, OWNER, 'get_activity');
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({ keep: 1, delete: 1, maybe: 0, undecided: 0 });
    expect(await rpc(db, STRANGER, 'get_activity')).toEqual([]);
  });
});

describe('backup', () => {
  it('new tables are in the backup; a backup from before prompt 04 restores with manual decisions', async () => {
    await importWithRules(exp([[1, 'A'], [2, 'B']]));
    const v = await byId();
    await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!.version, patch: { decision: 'keep' } }]);
    await saveRule({ name: 'R', kind: 'keyword', config: { ...emptyRuleConfig(), keywords: ['b'] }, tag: 'b' });
    await rpc(db, OWNER, 'save_watch_plan', [j({ name: 'P', items: [{ video_id: vid(2) }] })]);
    await rpc(db, OWNER, 'save_group_override', [j({ kind: 'exclude', payload: { video_ids: [vid(2)] } })]);
    const tables = await rpc<Record<string, unknown[]>>(db, OWNER, 'get_backup_tables');
    expect([tables.rules!.length, tables.group_overrides!.length, tables.watch_plans!.length, tables.watch_plan_items!.length]).toEqual([1, 1, 1, 1]);

    const backup = { format: 'watchlater-hub-backup', version: 1, exportedAt: '2026-12-05T00:00:00Z', tables };
    await rpc(db, OWNER, 'restore_backup', [j(backup), 'replace']);
    expect(await rpc<Record<string, unknown[]>>(db, OWNER, 'get_backup_tables')).toEqual(tables);

    // Older backup: no new tables, no decision_source.
    const old = {
      ...backup,
      tables: {
        imports: tables.imports,
        videos: (tables.videos as Record<string, unknown>[]).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'decision_source'))),
        import_changes: tables.import_changes,
        saved_views: [],
        action_log: [],
        cleanup_runs: [],
        reconciliations: [],
      },
    };
    await rpc(db, STRANGER, 'restore_backup', [j(old), 'empty']);
    const restored = new Map((await videos(STRANGER)).map((x) => [x.video_id, x]));
    expect(restored.get(vid(1))).toMatchObject({ decision: 'keep', decision_source: 'manual' });
    expect(restored.get(vid(2))).toMatchObject({ decision: 'undecided', decision_source: null });
  });
});
