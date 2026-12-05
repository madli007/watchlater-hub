import type { PGlite } from '@electric-sql/pglite';
import { buildImportPreview, fakeExportV1, fakeVideoId, parseExport, type ImportPreview, type VideoRow } from '@wlh/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER, STRANGER, createDb, rpc } from './harness';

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

async function videos(sub = OWNER): Promise<VideoRow[]> {
  return rpc<VideoRow[]>(db, sub, 'get_videos');
}

async function overview(sub = OWNER) {
  return rpc<{ latest_import_id: string | null; latest_import_exported_at: string | null; latest_import_fingerprint: string | null; videos_present: number; new_undecided: number }>(db, sub, 'get_overview');
}

/** The same steps the web app does: preview against the current state, stage in chunks, commit. */
async function importExport(exp: unknown, opts: { sub?: string; chunkSize?: number; baseline?: string | null; requestId?: string } = {}) {
  const sub = opts.sub ?? OWNER;
  const parsed = parseExport(exp);
  if (!parsed.ok) throw new Error(parsed.error);
  const ov = await overview(sub);
  const preview: ImportPreview = buildImportPreview(parsed.data, await videos(sub), ov.latest_import_id ? { id: ov.latest_import_id, exported_at: ov.latest_import_exported_at, fingerprint: ov.latest_import_fingerprint } : null);
  const begin = await rpc<{ import_id: string }>(db, sub, 'begin_import', [
    opts.requestId ?? uuid(),
    j({ item_count: preview.rows.length, schema_version: parsed.data.schemaVersion, exported_at: parsed.data.exportedAt, fingerprint: preview.fingerprint }),
  ]);
  const size = opts.chunkSize ?? 2000;
  for (let i = 0, c = 0; i < preview.rows.length; i += size, c++) {
    await rpc(db, sub, 'stage_import_items', [begin.import_id, c, j(preview.rows.slice(i, i + size))]);
  }
  const baseline = opts.baseline === undefined ? preview.baselineImportId : opts.baseline;
  const result = await rpc<Record<string, unknown>>(db, sub, 'commit_import', [begin.import_id, baseline]);
  return { preview, importId: begin.import_id, result };
}

const vid = (n: number) => fakeVideoId(n);
const exp = (ids: number[], exportedAt = '2026-12-01T10:00:00.000Z', title = (n: number) => `Video ${n}`) => ({
  schemaVersion: 1,
  exportedAt,
  videos: ids.map((n) => ({ videoId: vid(n), title: title(n), channel: 'Kanal', channelUrl: 'https://www.youtube.com/@kanal', durationSeconds: 60 + n, uploaded: 'pred 2 leti' })),
});

async function decide(changes: { video_id: string; expected_version: number; patch: Record<string, unknown> }[], requestId = uuid(), sub = OWNER) {
  return rpc<{ action_id: string; applied: { video_id: string; version: number }[]; conflicts: { video_id: string; reason: string; server: { decision: string; version: number } | null }[]; changed: number; replayed: boolean }>(
    db,
    sub,
    'apply_decisions',
    [requestId, 'test', j(changes)],
  );
}

describe('commit_import', () => {
  it('imports, then diffs a second export; decisions, tags, notes and protection survive', async () => {
    const first = await importExport(exp([1, 2, 3, 4]));
    expect(first.result).toMatchObject({ status: 'committed', added: 4, removed: 0, present_after: 4 });

    let rows = await videos();
    const v2 = rows.find((r) => r.video_id === vid(2))!;
    await decide([{ video_id: vid(2), expected_version: v2.version, patch: { decision: 'keep', protected: true, tags: ['serija'], note: 'pogledati' } }]);

    // 1 removed, 5 added, 3 renamed
    const second = await importExport(exp([2, 3, 4, 5], '2026-12-05T10:00:00.000Z', (n) => (n === 3 ? 'Renamed' : `Video ${n}`)));
    expect(second.result).toMatchObject({ status: 'committed', added: 1, removed: 1, changed: 1, returned: 0, unchanged: 2, present_after: 4 });
    expect(second.preview.counts).toMatchObject({ added: 1, removed: 1, changed: 1, returned: 0, unchanged: 2 });

    rows = await videos();
    const byId = new Map(rows.map((r) => [r.video_id, r]));
    expect(byId.get(vid(1))!.present).toBe(false);
    expect(byId.get(vid(2))).toMatchObject({ decision: 'keep', protected: true, tags: ['serija'], note: 'pogledati', present: true });
    expect(byId.get(vid(3))!.title).toBe('Renamed');
    expect(byId.get(vid(5))!.first_seen_import).toBe(second.importId);

    const changes = await db.query<{ video_id: string; change_type: string; fields: Record<string, unknown> }>(
      `select video_id, change_type, fields from public.import_changes where import_id = $1 order by change_type, video_id`,
      [second.importId],
    );
    expect(changes.rows.map((r) => [r.video_id, r.change_type])).toEqual([
      [vid(5), 'added'],
      [vid(1), 'removed'],
      [vid(3), 'changed'],
    ]); // enum order: added, removed, returned, changed
    expect(changes.rows.find((r) => r.change_type === 'changed')!.fields).toEqual({ title: { before: 'Video 3', after: 'Renamed' } });

    // A removed video that comes back keeps everything.
    await decide([{ video_id: vid(1), expected_version: byId.get(vid(1))!.version, patch: { decision: 'maybe', note: 'x' } }]);
    const third = await importExport(exp([1, 2, 3, 4, 5], '2026-12-06T10:00:00.000Z', (n) => (n === 3 ? 'Renamed' : `Video ${n}`)));
    expect(third.result).toMatchObject({ returned: 1, added: 0, removed: 0 });
    const back = (await videos()).find((r) => r.video_id === vid(1))!;
    expect(back).toMatchObject({ present: true, decision: 'maybe', note: 'x' });
  });

  it('nothing is visible before commit, even after all chunks are staged', async () => {
    const parsed = parseExport(exp([1, 2, 3]));
    if (!parsed.ok) throw new Error();
    const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [uuid(), j({ item_count: 3, schema_version: 1, exported_at: parsed.data.exportedAt })]);
    const preview = buildImportPreview(parsed.data, [], null);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j(preview.rows.slice(0, 2))]);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 1, j(preview.rows.slice(2))]);
    expect(await videos()).toEqual([]);
    expect((await overview()).latest_import_id).toBeNull();
  });

  it('refuses to commit an incomplete upload and allows retrying a chunk', async () => {
    const parsed = parseExport(exp([1, 2, 3]));
    if (!parsed.ok) throw new Error();
    const rows = buildImportPreview(parsed.data, [], null).rows;
    const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [uuid(), j({ item_count: 3, schema_version: 1, exported_at: parsed.data.exportedAt })]);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j(rows.slice(0, 2))]);
    await expect(rpc(db, OWNER, 'commit_import', [begin.import_id, null])).rejects.toThrow(/staged 2 of 3/);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j(rows.slice(0, 2))]); // retry, no duplicates
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 1, j(rows.slice(2))]);
    expect(await rpc(db, OWNER, 'commit_import', [begin.import_id, null])).toMatchObject({ status: 'committed', added: 3 });
  });

  it('a repeated commit (double click, lost response) does not create a second import', async () => {
    const requestId = uuid();
    const first = await importExport(exp([1, 2]), { requestId });
    const again = await rpc(db, OWNER, 'commit_import', [first.importId, null]);
    expect(again).toMatchObject({ status: 'committed', replayed: true, added: 2 });
    // begin with the same request id returns the same import
    expect(await rpc(db, OWNER, 'begin_import', [requestId, j({ item_count: 2, schema_version: 1, exported_at: '2026-12-01T10:00:00Z' })])).toMatchObject({
      import_id: first.importId,
      replayed: true,
    });
    const count = await db.query<{ n: number }>(`select count(*)::int as n from public.imports where status = 'committed'`);
    expect(count.rows[0]!.n).toBe(1);
  });

  it('rejects a stale baseline (another import committed meanwhile)', async () => {
    await importExport(exp([1, 2]));
    const parsedA = parseExport(exp([1, 2, 3], '2026-12-02T00:00:00Z'));
    const parsedB = parseExport(exp([1, 2, 4], '2026-12-02T00:00:00Z'));
    if (!parsedA.ok || !parsedB.ok) throw new Error();
    const baseline = (await overview()).latest_import_id;
    const stage = async (p: typeof parsedA) => {
      if (!p.ok) throw new Error();
      const rows = buildImportPreview(p.data, await videos(), null).rows;
      const b = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [uuid(), j({ item_count: rows.length, schema_version: 1, exported_at: p.data.exportedAt })]);
      await rpc(db, OWNER, 'stage_import_items', [b.import_id, 0, j(rows)]);
      return b.import_id;
    };
    const a = await stage(parsedA);
    const b = await stage(parsedB);
    expect(await rpc(db, OWNER, 'commit_import', [a, baseline])).toMatchObject({ status: 'committed' });
    expect(await rpc(db, OWNER, 'commit_import', [b, baseline])).toMatchObject({ status: 'rejected', reason: 'stale_baseline' });
    expect((await videos()).map((v) => v.video_id)).not.toContain(vid(4));
  });

  it('validates on the server: id format, duplicates, sizes', async () => {
    const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [uuid(), j({ item_count: 2, schema_version: 1, exported_at: '2026-12-01T00:00:00Z' })]);
    const good = { video_id: vid(1), position: 0, title: 'A' };
    await expect(rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j([{ ...good, video_id: 'bad' }])])).rejects.toThrow(/video_id format/);
    await expect(rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j([good, good])])).rejects.toThrow(/duplicate video_id in chunk/);
    await rpc(db, OWNER, 'stage_import_items', [begin.import_id, 0, j([good])]);
    await expect(rpc(db, OWNER, 'stage_import_items', [begin.import_id, 1, j([good])])).rejects.toThrow(/across chunks/);
    await expect(rpc(db, OWNER, 'stage_import_items', [begin.import_id, 1, j([{ ...good, video_id: vid(2), title: 'x'.repeat(1001) }])])).rejects.toThrow(/invalid item fields/);
    await expect(rpc(db, OWNER, 'stage_import_items', [begin.import_id, 1, j([{ ...good, video_id: vid(2), channel_id: 'nope' }])])).rejects.toThrow(/invalid item fields/);
    const tooMany = Array.from({ length: 5001 }, (_, i) => ({ video_id: vid(100 + i) }));
    await expect(rpc(db, OWNER, 'stage_import_items', [begin.import_id, 2, j(tooMany)])).rejects.toThrow(/1 to 5000/);
    await expect(rpc(db, OWNER, 'begin_import', [uuid(), j({ item_count: 50001, schema_version: 1, exported_at: '2026-12-01T00:00:00Z' })])).rejects.toThrow(/item_count/);
  });

  it('a stranger cannot stage into or commit the owner import', async () => {
    const begin = await rpc<{ import_id: string }>(db, OWNER, 'begin_import', [uuid(), j({ item_count: 1, schema_version: 1, exported_at: '2026-12-01T00:00:00Z' })]);
    await expect(rpc(db, STRANGER, 'stage_import_items', [begin.import_id, 0, j([{ video_id: vid(1) }])])).rejects.toThrow(/import not found/);
    await expect(rpc(db, STRANGER, 'commit_import', [begin.import_id, null])).rejects.toThrow(/import not found/);
  });

  it('handles 20,000 videos in chunks (timing printed)', async () => {
    const big = fakeExportV1({ count: 20_000, seed: 7 });
    const t0 = performance.now();
    const first = await importExport(big, { chunkSize: 2000 });
    const t1 = performance.now();
    expect(first.result).toMatchObject({ added: 20_000, present_after: 20_000 });
    const second = await importExport({ ...fakeExportV1({ count: 19_000, seed: 7 }), exportedAt: '2026-12-02T10:00:00.000Z' }, { chunkSize: 2000 });
    const t2 = performance.now();
    expect(second.result).toMatchObject({ removed: 1000, present_after: 19_000 });
    console.log(`[perf] PGlite import 20k: first ${Math.round(t1 - t0)} ms, second (diff) ${Math.round(t2 - t1)} ms`);
  }, 300_000);
});

describe('apply_decisions / undo_action', () => {
  beforeEach(async () => {
    await importExport(exp([1, 2, 3, 4, 5]));
  });

  const versions = async () => new Map((await videos()).map((v) => [v.video_id, v.version]));

  it('applies, bumps the version and is idempotent per request id', async () => {
    const v = await versions();
    const req = uuid();
    const res = await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'delete', add_tags: ['a', 'A', ' b '] } }], req);
    expect(res).toMatchObject({ changed: 1, conflicts: [], replayed: false });
    expect(res.applied[0]!.version).toBe(v.get(vid(1))! + 1);
    const again = await decide([{ video_id: vid(1), expected_version: 999, patch: { decision: 'keep' } }], req);
    expect(again).toMatchObject({ replayed: true, action_id: res.action_id, changed: 1 });
    const row = (await videos()).find((x) => x.video_id === vid(1))!;
    expect(row).toMatchObject({ decision: 'delete', tags: ['a', 'b'] });
  });

  it('a version conflict is not overwritten silently', async () => {
    const v = await versions();
    await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'keep' } }]); // other device
    const res = await decide([
      { video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'delete' } },
      { video_id: vid(2), expected_version: v.get(vid(2))!, patch: { decision: 'delete' } },
    ]);
    expect(res.applied.map((a) => a.video_id)).toEqual([vid(2)]);
    expect(res.conflicts).toEqual([{ video_id: vid(1), reason: 'version', server: expect.objectContaining({ decision: 'keep', version: v.get(vid(1))! + 1 }) }]);
    expect((await videos()).find((x) => x.video_id === vid(1))!.decision).toBe('keep');
    // "Use mine": resend with the server version
    const mine = await decide([{ video_id: vid(1), expected_version: res.conflicts[0]!.server!.version, patch: { decision: 'delete' } }]);
    expect(mine.changed).toBe(1);
  });

  it('an import does not change versions (no false conflicts with pending decisions)', async () => {
    const before = await versions();
    await importExport(exp([1, 2, 3, 4, 5, 6], '2026-12-03T00:00:00Z', (n) => `Nov naslov ${n}`));
    const after = await versions();
    for (const [id, version] of before) expect(after.get(id)).toBe(version);
  });

  it('undo restores a bulk action and skips videos changed since', async () => {
    const v = await versions();
    const bulk = await decide([1, 2, 3].map((n) => ({ video_id: vid(n), expected_version: v.get(vid(n))!, patch: { decision: 'delete' } })));
    expect(bulk.changed).toBe(3);
    const v2 = await versions();
    await decide([{ video_id: vid(2), expected_version: v2.get(vid(2))!, patch: { decision: 'keep' } }]);

    const undo = await rpc<{ status: string; restored: { video_id: string }[]; skipped: { video_id: string; server: { decision: string } }[] }>(db, OWNER, 'undo_action', [uuid(), bulk.action_id]);
    expect(undo.status).toBe('undone');
    expect(undo.restored.map((r) => r.video_id).sort()).toEqual([vid(1), vid(3)].sort());
    expect(undo.skipped).toEqual([{ video_id: vid(2), server: expect.objectContaining({ decision: 'keep' }) }]);
    const rows = new Map((await videos()).map((r) => [r.video_id, r]));
    expect(rows.get(vid(1))!.decision).toBe('undecided');
    expect(rows.get(vid(2))!.decision).toBe('keep');
    expect(rows.get(vid(3))!.decision).toBe('undecided');

    // undo twice → already undone; undo by request id works too
    expect(await rpc(db, OWNER, 'undo_action', [uuid(), bulk.action_id])).toMatchObject({ status: 'already_undone' });
    const log = await db.query<{ action: string; undone_at: string | null }>(`select action, undone_at from public.action_log order by created_at`);
    expect(log.rows.at(-1)!.action).toMatch(/^Razveljavljeno/);
  });

  it('undo by the original request id (the client knows it before the server answers)', async () => {
    const v = await versions();
    const req = uuid();
    await decide([{ video_id: vid(4), expected_version: v.get(vid(4))!, patch: { note: 'opomba' } }], req);
    expect(await rpc(db, OWNER, 'undo_action', [uuid(), req])).toMatchObject({ status: 'undone' });
    expect((await videos()).find((x) => x.video_id === vid(4))!.note).toBe('');
  });

  it('rejects invalid patches and never touches other users', async () => {
    const v = await versions();
    await expect(decide([{ video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'destroy' } }])).rejects.toThrow(/invalid change/);
    await expect(decide([{ video_id: vid(1), expected_version: 1, patch: { present: false } }])).rejects.toThrow(/invalid change/);
    await expect(
      decide([
        { video_id: vid(1), expected_version: 1, patch: {} },
        { video_id: vid(1), expected_version: 1, patch: {} },
      ]),
    ).rejects.toThrow(/duplicate/);
    const res = await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'delete' } }], uuid(), STRANGER);
    expect(res.conflicts).toEqual([{ video_id: vid(1), reason: 'missing', server: null }]);
    expect((await videos()).find((x) => x.video_id === vid(1))!.decision).toBe('undecided');
    await expect(rpc(db, STRANGER, 'undo_action', [uuid(), res.action_id ? uuid() : uuid()])).rejects.toThrow(/action not found/);
  });
});

describe('cleanup and reconciliation', () => {
  beforeEach(async () => {
    await importExport(exp([1, 2, 3, 4, 5, 6]));
    const v = new Map((await videos()).map((x) => [x.video_id, x.version]));
    await decide([
      { video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'delete' } },
      { video_id: vid(2), expected_version: v.get(vid(2))!, patch: { decision: 'delete' } },
      { video_id: vid(3), expected_version: v.get(vid(3))!, patch: { decision: 'delete', protected: true } },
      { video_id: vid(4), expected_version: v.get(vid(4))!, patch: { decision: 'keep' } },
    ]);
  });

  type Run = { id: string; status: string; video_ids: string[] };

  it('draft → review → approve (frozen) → export → reconcile; nothing physically deleted', async () => {
    const draft = await rpc<Run>(db, OWNER, 'create_cleanup_draft', [uuid()]);
    expect(draft).toMatchObject({ status: 'draft', video_ids: [vid(1), vid(2)] });

    await expect(rpc(db, OWNER, 'update_cleanup_draft', [draft.id, [vid(1), vid(4)]])).rejects.toThrow(/only removing/);
    await expect(rpc(db, OWNER, 'approve_cleanup_run', [draft.id, 5])).rejects.toThrow(/changed since/);
    const approved = await rpc<Run>(db, OWNER, 'approve_cleanup_run', [draft.id, 2]);
    expect(approved.status).toBe('approved');
    await expect(rpc(db, OWNER, 'update_cleanup_draft', [draft.id, [vid(1)]])).rejects.toThrow(/only drafts/);
    await expect(db.exec(`update public.cleanup_runs set video_ids = '{}' where id = '${draft.id}'`)).rejects.toThrow(/frozen/);

    expect(await rpc<Run>(db, OWNER, 'mark_cleanup_exported', [draft.id])).toMatchObject({ status: 'executing' });

    await expect(rpc(db, OWNER, 'commit_reconciliation', [uuid(), draft.id, [vid(1), vid(5)], [], [], j({})])).rejects.toThrow(/not in this plan/);
    const req = uuid();
    const rec = await rpc(db, OWNER, 'commit_reconciliation', [req, draft.id, [vid(1)], [vid(2)], [vid(4)], j({ runId: 'script-run' })]);
    expect(rec).toMatchObject({ marked_absent: 1, replayed: false });
    expect(await rpc(db, OWNER, 'commit_reconciliation', [req, draft.id, [vid(1)], [vid(2)], [vid(4)], j({})])).toMatchObject({ replayed: true });

    const rows = new Map((await videos()).map((r) => [r.video_id, r]));
    expect(rows.get(vid(1))).toMatchObject({ present: false, decision: 'delete' });
    expect(rows.get(vid(1))!.archived_at).not.toBeNull();
    expect(rows.get(vid(2))!.present).toBe(true);
    expect(rows.size).toBe(6);
    const run = await db.query<{ status: string }>(`select status from public.cleanup_runs where id = $1`, [draft.id]);
    expect(run.rows[0]!.status).toBe('reconciled');
  });

  it('approval re-checks the rule and a new draft cancels the old one', async () => {
    const draft = await rpc<Run>(db, OWNER, 'create_cleanup_draft', [uuid()]);
    const v = new Map((await videos()).map((x) => [x.video_id, x.version]));
    await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'keep' } }]);
    await expect(rpc(db, OWNER, 'approve_cleanup_run', [draft.id, 2])).rejects.toThrow(/no longer delete candidates/);
    const second = await rpc<Run>(db, OWNER, 'create_cleanup_draft', [uuid()]);
    expect(second.video_ids).toEqual([vid(2)]);
    const first = await db.query<{ status: string }>(`select status from public.cleanup_runs where id = $1`, [draft.id]);
    expect(first.rows[0]!.status).toBe('cancelled');
  });
});

describe('backup restore', () => {
  it('restore into an empty account gives the same state; into a full one only with replace', async () => {
    await importExport(exp([1, 2, 3]));
    const v = new Map((await videos()).map((x) => [x.video_id, x.version]));
    const act = await decide([{ video_id: vid(1), expected_version: v.get(vid(1))!, patch: { decision: 'keep', tags: ['x'], note: 'n' } }]);
    await rpc(db, OWNER, 'undo_action', [uuid(), act.action_id]);
    await decide([{ video_id: vid(2), expected_version: v.get(vid(2))!, patch: { decision: 'delete' } }]);
    await rpc(db, OWNER, 'create_cleanup_draft', [uuid()]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claims', '{"sub":"${OWNER}","role":"authenticated"}', false);
      insert into public.saved_views (name, filters, is_default) values ('Moj', '{"q":"x"}', true); reset role;`);

    const tables = await rpc<Record<string, unknown[]>>(db, OWNER, 'get_backup_tables');
    const backup = { format: 'watchlater-hub-backup', version: 1, exportedAt: '2026-12-05T00:00:00Z', tables };

    await expect(rpc(db, OWNER, 'restore_backup', [j(backup), 'empty'])).rejects.toThrow(/not empty/);

    // Into another (empty) account: identical state.
    const counts = await rpc(db, STRANGER, 'restore_backup', [j(backup), 'empty']);
    expect(counts).toMatchObject({ videos: 3, imports: 1, saved_views: 1, cleanup_runs: 1 });
    const strip = (rows: unknown[]) => JSON.stringify(rows);
    const restored = await rpc<Record<string, unknown[]>>(db, STRANGER, 'get_backup_tables');
    for (const key of Object.keys(tables)) expect(strip(restored[key]!), key).toBe(strip(tables[key]!));

    // Replace the owner's own data after changes: back to the backup.
    await decide([{ video_id: vid(3), expected_version: v.get(vid(3))!, patch: { decision: 'maybe' } }]);
    await rpc(db, OWNER, 'restore_backup', [j(backup), 'replace']);
    const after = await rpc<Record<string, unknown[]>>(db, OWNER, 'get_backup_tables');
    for (const key of Object.keys(tables)) expect(strip(after[key]!), key).toBe(strip(tables[key]!));

    await expect(rpc(db, OWNER, 'restore_backup', [j({ format: 'x' }), 'replace'])).rejects.toThrow(/not a Watch Later Hub backup/);
  });
});
