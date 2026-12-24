import { describe, expect, it } from 'vitest';
import { backupCounts, makeBackup, parseBackup } from './backup';
import { buildCleanupDraft, buildReconciliationPreview, buildScriptCleanupFile, checkPlanDrift, parseReconciliationReport } from './cleanup';
import { applyPatch, normalizeTags } from './decision';
import { parseExport, parseExportText, type ParsedExport } from './export-format';
import { fakeExportV1, fakeVideoId } from './fake';
import { DEFAULT_FILTERS, filterVideos, filtersFromParams, filtersToParams, normalizeFilters, type Filters } from './filters';
import { buildImportPreview, chunk, importFingerprint } from './import-diff';
import type { VideoRow } from './video';

const NOW = '2026-08-15T10:30:00.000Z';
const id = (n: number) => fakeVideoId(n);

const v1 = (videoId: string, title: string, extra: Record<string, unknown> = {}) => ({
  videoId,
  title,
  channel: 'Channel A',
  channelUrl: 'https://www.youtube.com/@ChannelA',
  duration: '12:00',
  durationSeconds: 720,
  uploaded: '2 months ago',
  ...extra,
});

function parsed(videos: unknown[], extra: Record<string, unknown> = {}): ParsedExport {
  const res = parseExport({ schemaVersion: 1, exportedAt: NOW, videos, ...extra });
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

function row(p: Partial<VideoRow> & { video_id: string }): VideoRow {
  return {
    position: 0,
    title: 'T',
    channel_id: null,
    channel_name: 'Channel A',
    channel_handle: '@ChannelA',
    duration_s: 720,
    published_at_approx: null,
    published_text: null,
    view_count: null,
    views_text: null,
    thumbnail_url: null,
    is_unavailable: false,
    watch_progress_pct: null,
    badges: [],
    decision: 'undecided',
    protected: false,
    tags: [],
    rule_tags: [],
    decision_source: null,
    note: '',
    present: true,
    archived_at: null,
    first_seen_import: 'imp-1',
    last_seen_import: 'imp-1',
    version: 1,
    updated_at: NOW,
    ...p,
  };
}

describe('parseExport', () => {
  it('reads the userscript 0.9.0 format (v1) into the internal shape', () => {
    const res = parsed([
      v1(id(1), 'Alpha', { views: '42 tis. ogledov', viewCountApprox: null, metadata: ['42 tis. ogledov', 'pred 1 letom'], uploaded: '' }),
    ]);
    expect(res.schemaVersion).toBe(1);
    expect(res.videos[0]).toMatchObject({
      video_id: id(1),
      position: 0,
      title: 'Alpha',
      channel_handle: '@ChannelA',
      channel_id: null,
      duration_s: 720,
      published_text: 'pred 1 letom',
      published_at_approx: '2025-02-13',
      view_count: 42000,
      is_unavailable: false,
    });
  });

  it('reads v2 including channelId, watch progress and reportedTotal', () => {
    const res = parseExport({
      schemaVersion: 2,
      exportedAt: NOW,
      source: { script: 'wl-toolbox', version: '1.0.0', method: 'dom', locale: 'sl' },
      reportedTotal: 10,
      hiddenUnavailable: 1,
      videos: [
        {
          videoId: id(2),
          position: 1,
          title: 'Beta',
          channelId: 'UCabcdefghijklmnopqrstuv',
          channelName: 'B',
          channelHandle: 'bee',
          durationSeconds: 1529,
          publishedText: 'pred 5 leti',
          viewsText: '1,2 tis. ogledov',
          viewCount: 1200,
          watchProgressPct: 85,
          isUnavailable: false,
          badges: [],
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toMatchObject({ schemaVersion: 2, scriptVersion: '1.0.0', reportedTotal: 10, hiddenUnavailable: 1 });
    expect(res.data.videos[0]).toMatchObject({ channel_id: 'UCabcdefghijklmnopqrstuv', channel_handle: '@bee', watch_progress_pct: 85, view_count: 1200 });
  });

  it('skips invalid and duplicate entries and reports them', () => {
    const res = parsed([v1(id(1), 'A'), v1(id(1), 'Dup'), { title: 'no id' }, v1('short', 'Bad id'), 'garbage']);
    expect(res.videos.map((v) => v.video_id)).toEqual([id(1)]);
    expect(res.duplicates).toEqual([id(1)]);
    expect(res.invalid.map((i) => i.reason)).toEqual(['manjka videoId', 'neveljaven videoId', 'manjka videoId']);
    expect(res.totalCount).toBe(5);
  });

  it('keeps unavailable videos without a title instead of dropping them', () => {
    const res = parsed([v1(id(1), '', { isUnavailable: true })]);
    expect(res.videos[0]).toMatchObject({ title: '', is_unavailable: true });
  });

  it('only keeps thumbnails from i.ytimg.com (CSP)', () => {
    const res = parsed([v1(id(1), 'A', { thumbnailUrl: 'https://i.ytimg.com/vi/x/hq.jpg?sqp=1' }), v1(id(2), 'B', { thumbnailUrl: 'https://evil.example/x.jpg' })]);
    expect(res.videos.map((v) => v.thumbnail_url)).toEqual(['https://i.ytimg.com/vi/x/hq.jpg?sqp=1', null]);
  });

  it('rejects broken envelopes with readable messages', () => {
    expect(parseExportText('{')).toEqual({ ok: false, error: 'Datoteka ni veljaven JSON.' });
    expect(parseExport([]).ok).toBe(false);
    expect(parseExport({ schemaVersion: 3, exportedAt: NOW, videos: [] })).toMatchObject({ ok: false, error: expect.stringContaining('3') });
    expect(parseExport({ schemaVersion: 1, exportedAt: 'yesterday', videos: [] })).toMatchObject({ ok: false, error: expect.stringContaining('exportedAt') });
    expect(parseExport({ schemaVersion: 1, exportedAt: NOW, videos: [] })).toMatchObject({ ok: false });
    expect(parseExport({ mode: 'delete-reconciliation-report' })).toMatchObject({ ok: false, error: expect.stringContaining('Čiščenje') });
  });

  it('truncates overlong fields to the database limits', () => {
    const res = parsed([v1(id(1), 'x'.repeat(5000), { channel: 'y'.repeat(900) })]);
    expect(res.videos[0]!.title.length).toBe(1000);
    expect(res.videos[0]!.channel_name!.length).toBe(500);
  });
});

describe('buildImportPreview (from the old domain-workflows tests)', () => {
  it('validates, deduplicates and compares without mutating inputs', () => {
    const p = parsed([v1(id(1), 'Alpha'), v1(id(2), 'Beta'), v1(id(2), 'Duplicate'), { title: 'missing id' }]);
    const current = [row({ video_id: id(1), title: 'Old Alpha', decision: 'keep' }), row({ video_id: id(9), title: 'Gone' })];
    const snapshot = structuredClone(current);
    const preview = buildImportPreview(p, current, { id: 'run-previous', exported_at: '2026-08-01T00:00:00Z', fingerprint: 'x' });
    expect(preview.counts).toMatchObject({ valid: 2, duplicates: 1, invalid: 1, added: 1, removed: 1, changed: 1, returned: 0 });
    expect(preview.preserved.decisions).toBe(1);
    expect(preview.baselineImportId).toBe('run-previous');
    expect(current).toEqual(snapshot);
  });

  it('keeps only concrete tracked differences', () => {
    const p = parsed([v1(id(1), 'Updated title'), v1(id(2), 'Added')]);
    const preview = buildImportPreview(p, [row({ video_id: id(1), title: 'Old title' }), row({ video_id: id(3), title: 'Removed' })], null);
    expect(preview.changed).toHaveLength(1);
    expect(preview.changed[0]!.fields).toEqual({ title: { before: 'Old title', after: 'Updated title' } });
    expect(preview.added.map((v) => v.video_id)).toEqual([id(2)]);
    expect(preview.removed.map((v) => v.video_id)).toEqual([id(3)]);
  });

  it('returned videos get everything back and are not counted as changed', () => {
    const p = parsed([v1(id(1), 'Back')]);
    const preview = buildImportPreview(p, [row({ video_id: id(1), title: 'Back', present: false, decision: 'maybe', tags: ['x'], note: 'n' })], null);
    expect(preview.counts).toMatchObject({ returned: 1, changed: 0, added: 0 });
    expect(preview.preserved).toEqual({ decisions: 1, tags: 1, notes: 1, protected: 0 });
  });

  it('a new handle with the same UC… is not a channel change', () => {
    const UC = 'UCabcdefghijklmnopqrstuv';
    const p = parsed([v1(id(1), 'T', { channelUrl: `https://www.youtube.com/channel/${UC}`, channel: 'Channel A' })]);
    const preview = buildImportPreview(p, [row({ video_id: id(1), channel_id: UC, channel_handle: '@old' })], null);
    expect(preview.counts.channelChanged).toBe(0);
    expect(preview.changed).toHaveLength(0);
    const moved = parsed([v1(id(1), 'T', { channelUrl: 'https://www.youtube.com/@other' })]);
    const p2 = buildImportPreview(moved, [row({ video_id: id(1), channel_handle: '@ChannelA' })], null);
    expect(p2.counts.channelChanged).toBe(1);
    expect(p2.warnings.map((w) => w.code)).toContain('channel_changed');
  });

  it('keeps the known channel id when v1 only has the same handle', () => {
    const UC = 'UCabcdefghijklmnopqrstuv';
    const p = parsed([v1(id(1), 'T')]);
    const preview = buildImportPreview(p, [row({ video_id: id(1), channel_id: UC, channel_handle: '@ChannelA' })], null);
    expect(preview.rows[0]!.channel_id).toBe(UC);
  });

  it('warns about ≥ 35 % disappearing, incomplete, same and older exports', () => {
    const current = Array.from({ length: 10 }, (_, i) => row({ video_id: id(i), title: 'T' + i }));
    const p = parsed(Array.from({ length: 6 }, (_, i) => v1(id(i), 'T' + i)), { schemaVersion: 1 });
    const fp = importFingerprint(p.videos);
    const preview = buildImportPreview(p, current, { id: 'last', exported_at: '2026-09-01T00:00:00Z', fingerprint: fp });
    const codes = preview.warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(['mass_removal', 'same_import', 'older_than_last']));
    expect(preview.warnings.find((w) => w.code === 'mass_removal')!.message).toContain('4 od 10');

    const under = buildImportPreview(parsed(Array.from({ length: 7 }, (_, i) => v1(id(i), 'T' + i))), current, null);
    expect(under.warnings.map((w) => w.code)).not.toContain('mass_removal');

    const v2 = parseExport({ schemaVersion: 2, exportedAt: NOW, reportedTotal: 12, hiddenUnavailable: 1, videos: [{ videoId: id(1), title: 'A' }] });
    if (!v2.ok) throw new Error();
    const inc = buildImportPreview(v2.data, [], null);
    expect(inc.warnings.find((w) => w.code === 'incomplete')!.message).toContain('manjka 10');
  });

  it('fingerprint ignores order and changes with content', () => {
    const a = parsed([v1(id(1), 'A'), v1(id(2), 'B')]).videos;
    const b = parsed([v1(id(2), 'B'), v1(id(1), 'A')]).videos;
    const c = parsed([v1(id(2), 'B'), v1(id(1), 'A2')]).videos;
    expect(importFingerprint(a)).toBe(importFingerprint(b));
    expect(importFingerprint(a)).not.toBe(importFingerprint(c));
  });

  it('merges the publish date with the previous estimate', () => {
    const p = parsed([v1(id(1), 'T', { uploaded: '5 years ago' })]);
    const preview = buildImportPreview(p, [row({ video_id: id(1), published_at_approx: '2020-12-01' })], null);
    expect(preview.rows[0]!.published_at_approx).toBe('2020-12-01');
    const fresh = buildImportPreview(p, [], null);
    expect(fresh.rows[0]!.published_at_approx).toBe('2021-02-13');
  });

  it('chunks rows', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('filters', () => {
  const ctx = { today: '2026-12-01', latestImportId: 'imp-2' };
  const videos = [
    row({ video_id: id(1), position: 2, title: 'LOST reaction', channel_name: 'Blind Wave', channel_handle: '@blindwave', published_at_approx: '2021-06-01', duration_s: 1500, view_count: 20000, tags: ['series'], note: 'watch' }),
    row({ video_id: id(2), position: 1, title: 'Črni čaj', decision: 'keep', duration_s: 300, view_count: 50, first_seen_import: 'imp-2' }),
    row({ video_id: id(3), position: 0, title: 'Gone', present: false, decision: 'delete' }),
    row({ video_id: id(4), position: 3, title: 'Unavailable', is_unavailable: true, protected: true, duration_s: null }),
  ];
  const f = (p: Partial<Filters>) => ({ ...DEFAULT_FILTERS, ...p });
  const ids = (p: Partial<Filters>) => filterVideos(videos, f(p), ctx).map((v) => v.video_id);

  it('shows present videos in playlist order by default', () => {
    expect(ids({})).toEqual([id(2), id(1), id(4)]);
    expect(ids({ presence: 'absent' })).toEqual([id(3)]);
    expect(ids({ presence: 'all', sort: 'playlist-desc' })).toEqual([id(4), id(1), id(2), id(3)]);
  });

  it('advanced filters compose', () => {
    expect(ids({ channel: '@blindwave', age: '2-5y', durMin: 20, viewsMin: 10000, tag: 'SERIES', note: 'yes' })).toEqual([]);
    expect(ids({ channel: '@blindwave', age: '5y+', durMin: 20, viewsMin: 10000, tag: 'SERIES', note: 'yes' })).toEqual([id(1)]);
    expect(ids({ decisions: ['keep'] })).toEqual([id(2)]);
    expect(ids({ availability: 'unavailable' })).toEqual([id(4)]);
    expect(ids({ protection: 'yes' })).toEqual([id(4)]);
    expect(ids({ durMax: 10 })).toEqual([id(2)]);
  });

  it('text search ignores case and diacritics and covers notes and tags', () => {
    expect(ids({ q: 'crni CAJ' })).toEqual([id(2)]);
    expect(ids({ q: 'watch series' })).toEqual([id(1)]);
  });

  it('latest import filter isolates new videos and composes with decision', () => {
    expect(ids({ latest: true })).toEqual([id(2)]);
    expect(ids({ latest: true, decisions: ['undecided'] })).toEqual([]);
  });

  it('round-trips through the URL and drops defaults', () => {
    const value = f({ q: 'lost', decisions: ['undecided', 'maybe'], channel: '@x', durMin: 5, age: '1-2y', latest: true, sort: 'oldest', note: 'no' });
    const params = filtersToParams(value);
    expect(filtersFromParams(new URLSearchParams(params.toString()))).toEqual(value);
    expect(filtersToParams(DEFAULT_FILTERS).toString()).toBe('');
    expect(normalizeFilters({ sort: 'nonsense', decisions: ['bad'], durMin: -1 })).toEqual(DEFAULT_FILTERS);
  });

  it('filters 5,000 videos in under 100 ms', () => {
    const p = parsed(fakeExportV1({ count: 5000 }).videos);
    const many = p.videos.map((v, i) => row({ ...v, decision: i % 3 === 0 ? 'keep' : 'undecided', tags: i % 7 ? [] : ['x'] }));
    filterVideos(many, f({ q: 'kanal' }), ctx); // warm the search cache like the app does
    const t0 = performance.now();
    for (const q of ['koncert', 'kanal 12', 'zgraditi mizo']) filterVideos(many, f({ q, decisions: ['undecided'], sort: 'longest' }), ctx);
    const per = (performance.now() - t0) / 3;
    expect(per).toBeLessThan(100);
  });
});

describe('decision patches', () => {
  it('applies like the server and never touches metadata', () => {
    const v = row({ video_id: id(1), tags: ['a', 'B'] });
    const out = applyPatch(v, { decision: 'delete', add_tags: ['b', 'c '], remove_tags: ['A'] });
    expect(out).toMatchObject({ decision: 'delete', tags: ['B', 'c'], title: 'T' });
    expect(normalizeTags([' x ', 'X', '', 'y'])).toEqual(['x', 'y']);
  });
});

describe('cleanup plan', () => {
  const videos = [
    row({ video_id: id(1), decision: 'delete', position: 1 }),
    row({ video_id: id(2), decision: 'delete', protected: true }),
    row({ video_id: id(3), decision: 'delete', present: false }),
    row({ video_id: id(4), decision: 'keep' }),
    row({ video_id: id(5), decision: 'maybe' }),
    row({ video_id: id(6), decision: 'undecided' }),
    row({ video_id: id(7), decision: 'delete', position: 0 }),
  ];

  it('drafts only present, unprotected delete videos', () => {
    expect(buildCleanupDraft(videos)).toEqual({ ids: [id(7), id(1)], excluded: { protectedDelete: 1, absentDelete: 1 } });
  });

  it('detects drift after approval', () => {
    const byId = new Map(videos.map((v) => [v.video_id, v]));
    expect(checkPlanDrift([id(1), id(4), id(2), id(3), 'zzzzzzzzzzz'], byId).map((d) => d.reason)).toEqual(['not_delete', 'protected', 'absent', 'missing']);
  });

  it('builds the scoped file for userscript 0.9.0 with protected videos listed', () => {
    const file = buildScriptCleanupFile({ id: 'abcdef12-0000', video_ids: [id(7), id(1)] }, videos, NOW);
    expect(file.mode).toBe('scoped-videos');
    expect(file.videos.filter((v) => v.status === 'delete').map((v) => v.videoId)).toEqual([id(7), id(1)]);
    expect(file.videos.filter((v) => v.status !== 'delete').map((v) => [v.videoId, v.status])).toEqual([
      [id(2), 'keep'],
      [id(4), 'keep'],
      [id(5), 'maybe'],
    ]);
  });
});

describe('reconciliation report', () => {
  it('only a reconciliation report is authoritative', () => {
    expect(parseReconciliationReport({ mode: 'delete-execution-report', successes: [] })).toMatchObject({ ok: false, error: expect.stringContaining('preverjanju') });
    const res = parseReconciliationReport({
      mode: 'delete-reconciliation-report',
      runId: 'run-1',
      confirmedRemoved: [{ videoId: 'removed0001' }],
      remainingCandidates: [{ videoId: 'retry000001' }],
      protectedPresent: [{ videoId: 'safe0000001' }, { videoId: 'missing0001' }],
      missingProtected: [{ videoId: 'missing0001' }],
    });
    expect(res).toEqual({
      ok: true,
      data: {
        runId: 'run-1',
        reconciledAt: null,
        confirmedRemoved: ['removed0001'],
        stillPresent: ['retry000001'],
        protectedPresent: ['safe0000001'],
        protectedMissing: ['missing0001'],
      },
    });
    expect(parseReconciliationReport({ mode: 'delete-reconciliation-report' }).ok).toBe(false);
  });

  it('matches the report against the plan', () => {
    const preview = buildReconciliationPreview(
      { runId: null, reconciledAt: null, confirmedRemoved: ['a', 'x'], stillPresent: ['b'], protectedPresent: [], protectedMissing: ['k'] },
      ['a', 'b', 'c'],
    );
    expect(preview).toMatchObject({ confirmedRemoved: ['a'], stillPresent: ['b'], notInPlan: ['x'], notInReport: ['c'], protectedMissing: ['k'] });
    expect(preview.problems).toHaveLength(4);
  });
});

describe('backup format', () => {
  it('round-trips and validates', () => {
    const backup = makeBackup(
      { imports: [{ id: 'i', source: 'file', status: 'committed' }], videos: [{ video_id: id(1), decision: 'keep' }], import_changes: [], saved_views: [], action_log: [], cleanup_runs: [], reconciliations: [], rules: [], group_overrides: [], watch_plans: [], watch_plan_items: [], topics: [], topic_overrides: [] },
      NOW,
    );
    const res = parseBackup(JSON.parse(JSON.stringify(backup)));
    expect(res.ok).toBe(true);
    if (res.ok) expect(backupCounts(res.data.tables)).toMatchObject({ imports: 1, videos: 1 });
    // A backup from before prompt 04 (no rules/groups/plans) is still valid.
    const NEW = ['rules', 'group_overrides', 'watch_plans', 'watch_plan_items', 'topics', 'topic_overrides'];
    const oldTables = Object.fromEntries(Object.entries(backup.tables).filter(([k]) => !NEW.includes(k)));
    const old = parseBackup({ ...backup, tables: oldTables });
    expect(old.ok && backupCounts(old.data.tables)).toMatchObject({ rules: 0, watch_plans: 0, videos: 1 });
    expect(parseBackup({ format: 'x' }).ok).toBe(false);
    expect(parseBackup({ ...backup, tables: { ...backup.tables, videos: [{ title: 'no id' }] } }).ok).toBe(false);
  });
});
