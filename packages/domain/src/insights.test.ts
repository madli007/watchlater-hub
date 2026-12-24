import { describe, expect, it } from 'vitest';
import { fakeExportV1, fakeRow } from './fake';
import { filterVideos, filtersFromParams, filtersToParams, DEFAULT_FILTERS } from './filters';
import { buildGroups, overrideDiagnostics, type GroupOverride } from './grouping';
import { buildImportPreview } from './import-diff';
import { parseExport } from './export-format';
import { planImportRules } from './import-rules';
import { addToPlan, moveItem, planToMarkdown, planTotals, todaySelection, youtubeWatchLinks, YOUTUBE_LINK_MAX } from './plans';
import { buildQuality } from './quality';
import { emptyRuleConfig, type Rule } from './rules';
import { buildScoreContext, cleanupScore, likelyDeletes, scoreAll } from './score';
import { ageMatrix, channelStats, cohortsByMonth, computeKpis, topChannels, weeklyFlow, weekStart, type ActivityDay } from './stats';
import type { VideoRow } from './video';

const TODAY = '2026-12-05'; // Saturday
let n = 0;
const v = (p: Partial<VideoRow> = {}) => fakeRow({ video_id: `q${String(++n).padStart(10, '0')}`, ...p });

describe('cleanup score', () => {
  it('explains itself and never needs a decision (old hub test, adapted)', () => {
    const big = Array.from({ length: 21 }, () => v({ channel_name: 'Large channel', channel_handle: '@large' }));
    const candidate = v({ channel_name: 'Large channel', channel_handle: '@large', published_at_approx: '2021-06-01', duration_s: 7200, is_unavailable: true, watch_progress_pct: 95, first_seen_import: 'i1' });
    const videos = [...big, candidate];
    const ctx = buildScoreContext(videos, { today: TODAY, importIds: ['i1', 'i2', 'i3', 'i4', 'i5'] });
    const s = cleanupScore(candidate, ctx);
    expect(s.reasons.map((r) => r.code).sort()).toEqual(['channel_large', 'lingering', 'long', 'old', 'unavailable', 'watched'].sort());
    expect(s.score).toBe(100);
    expect(s.reasons[0]!.code).toBe('unavailable');
    const fresh = cleanupScore(v({ channel_name: 'Small', channel_handle: '@small', published_at_approx: '2026-11-01' }), ctx);
    expect(fresh).toEqual({ score: 0, reasons: [] });
  });

  it('channel history: mostly deleted channels score higher; likely deletes skip decided and protected', () => {
    const ch = { channel_name: 'Noise', channel_handle: '@noise' };
    const videos = [
      v({ ...ch, decision: 'delete' }),
      v({ ...ch, decision: 'delete' }),
      v({ ...ch, decision: 'delete' }),
      v({ ...ch, decision: 'keep' }),
      v({ ...ch, is_unavailable: true }),
      v({ ...ch, is_unavailable: true, protected: true }),
      v({ ...ch, is_unavailable: true, decision: 'keep' }),
    ];
    const ctx = buildScoreContext(videos, { today: TODAY });
    const scores = scoreAll(videos, ctx);
    expect(scores.get(videos[4]!.video_id)!.reasons.map((r) => r.code)).toEqual(['unavailable', 'channel_deleted', 'channel_large']);
    expect(likelyDeletes(videos, scores).map((x) => x.video_id)).toEqual([videos[4]!.video_id]);
  });
});

describe('statistics (known results)', () => {
  const imports = [
    { id: 'i1', committed_at: '2026-10-05T10:00:00Z' },
    { id: 'i2', committed_at: '2026-11-20T10:00:00Z' },
    { id: 'i3', committed_at: '2026-12-01T10:00:00Z' },
  ];
  const A = { channel_name: 'A', channel_handle: '@a' };
  const B = { channel_name: 'B', channel_handle: '@b' };
  const videos = [
    v({ ...A, duration_s: 3600, first_seen_import: 'i1', published_at_approx: '2026-12-01' }),
    v({ ...A, duration_s: 1800, first_seen_import: 'i1', decision: 'keep', published_at_approx: '2020-01-01' }),
    v({ ...A, duration_s: 1800, first_seen_import: 'i3', published_at_approx: '2020-01-01' }),
    v({ ...B, duration_s: 9000, first_seen_import: 'i2', decision: 'delete' }),
    v({ ...B, duration_s: 600, first_seen_import: 'i1', present: false, archived_at: '2026-12-02T08:00:00Z', decision: 'delete' }),
    v({ ...B, duration_s: 600, first_seen_import: 'i2', present: false, archived_at: null }),
  ];
  const activity: ActivityDay[] = [
    { day: '2026-11-20', keep: 10, maybe: 0, delete: 4, undecided: 0 }, // 15 days before: outside 14-day window
    { day: '2026-11-25', keep: 2, maybe: 1, delete: 3, undecided: 1 }, // last week
    { day: '2026-12-01', keep: 1, maybe: 0, delete: 0, undecided: 0 }, // Monday of this week
    { day: '2026-12-04', keep: 3, maybe: 2, delete: 1, undecided: 5 },
  ];

  it('KPI and time to zero', () => {
    const k = computeKpis(videos, activity, TODAY);
    expect(k).toMatchObject({ present: 4, undecided: 2, hours: 4.5, undecidedHours: 1.5, decidedThisWeek: 7, deletedConfirmed: 1 });
    expect(k.ratePerDay).toBeCloseTo(13 / 14);
    expect(k.timeToZeroDays).toBe(3);
    expect(k.timeToZeroDate).toBe('2026-12-08');
    expect(computeKpis(videos, [], TODAY).timeToZeroDays).toBeNull();
  });

  it('weeks start on Monday', () => {
    expect(weekStart('2026-12-05')).toBe('2026-11-30');
    expect(weekStart('2026-11-30')).toBe('2026-11-30');
    expect(weekStart('2026-12-06')).toBe('2026-11-30');
  });

  it('channels, growth since the latest import, decided share', () => {
    const rows = channelStats(videos, 'i3');
    const a = rows.find((r) => r.key === '@a')!;
    expect(a).toMatchObject({ count: 3, hours: 2, decided: 1, undecided: 2, added: 1 });
    expect(a.decidedShare).toBeCloseTo(1 / 3);
    expect(topChannels(rows, 'hours').map((r) => r.key)).toEqual(['@b', '@a']);
    expect(topChannels(rows, 'count').map((r) => r.key)).toEqual(['@a', '@b']);
  });

  it('channel × age matrix', () => {
    const m = ageMatrix(videos, TODAY);
    expect(m.channels.map((c) => c.key)).toEqual(['@a', '@b']);
    const col = (k: string) => m.buckets.findIndex((b) => b.key === k);
    expect(m.cells[0]![col('0-7d')]).toBe(1);
    expect(m.cells[0]![col('5y+')]).toBe(2);
    expect(m.cells[1]![col('unknown')]).toBe(1);
    expect(m.max).toBe(2);
  });

  it('flow per week and cohorts', () => {
    const flow = weeklyFlow(videos, imports, activity, TODAY, 3);
    expect(flow).toEqual([
      { week: '2026-11-16', added: 2, decided: 14, deleted: 0 },
      { week: '2026-11-23', added: 0, decided: 6, deleted: 0 },
      { week: '2026-11-30', added: 1, decided: 7, deleted: 1 },
    ]);
    expect(cohortsByMonth(videos, imports)).toEqual([
      { month: '2026-10', added: 3, present: 2, undecided: 1, deleted: 1 },
      { month: '2026-11', added: 2, present: 1, undecided: 0, deleted: 0 },
      { month: '2026-12', added: 1, present: 1, undecided: 1, deleted: 0 },
    ]);
  });

  it('filters for the statistics links: cohort month, score, group, watched (round trip through the URL)', () => {
    const f = { ...DEFAULT_FILTERS, added: '2026-10', scoreMin: 40, group: 'series:abc', watched: true };
    expect(filtersFromParams(filtersToParams(f))).toEqual(f);
    const importDays = new Map(imports.map((i) => [i.id, i.committed_at.slice(0, 10)]));
    expect(filterVideos(videos, { ...DEFAULT_FILTERS, added: '2026-10' }, { today: TODAY, latestImportId: 'i3', importDays }).map((x) => x.video_id)).toEqual([videos[0]!.video_id, videos[1]!.video_id]);
    const w = [v({ watch_progress_pct: 95 }), v({ watch_progress_pct: 50 }), v()];
    expect(filterVideos(w, { ...DEFAULT_FILTERS, watched: true }, { today: TODAY, latestImportId: null }).length).toBe(1);
    expect(filterVideos(w, { ...DEFAULT_FILTERS, watched: true }, { today: TODAY, latestImportId: null, watchedThreshold: 50 }).length).toBe(2);
    const tagged = [v({ rule_tags: ['napovednik'] }), v({ tags: ['Napovednik'] }), v()];
    expect(filterVideos(tagged, { ...DEFAULT_FILTERS, tag: 'napovednik' }, { today: TODAY, latestImportId: null }).length).toBe(2);
    expect(filterVideos(tagged, { ...DEFAULT_FILTERS, q: 'napoved' }, { today: TODAY, latestImportId: null }).length).toBe(2);
  });
});

describe('plans', () => {
  it('YouTube links: at most 50 ids each', () => {
    const ids = Array.from({ length: 120 }, (_, i) => `id${String(i).padStart(9, '0')}`);
    const links = youtubeWatchLinks(ids);
    expect(links).toHaveLength(3);
    expect(links[0]!.startsWith('https://www.youtube.com/watch_videos?video_ids=id000000000,id000000001')).toBe(true);
    expect(links.map((l) => new URL(l).searchParams.get('video_ids')!.split(',').length)).toEqual([YOUTUBE_LINK_MAX, YOUTUBE_LINK_MAX, 20]);
    expect(youtubeWatchLinks([])).toEqual([]);
  });

  it('today: in order while the budget lasts; add, move, totals, Markdown', () => {
    const a = v({ title: 'Prvi [del]', duration_s: 1800 });
    const b = v({ title: 'Drugi', duration_s: 3600 });
    const c = v({ title: 'Tretji', duration_s: 600 });
    const byId = new Map([a, b, c].map((x) => [x.video_id, x]));
    let items = addToPlan({ items: [] }, [a.video_id, b.video_id, c.video_id, a.video_id]);
    expect(items.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(todaySelection({ items, budget_minutes: 45 }, byId).map((i) => i.video_id)).toEqual([a.video_id, c.video_id]);
    expect(todaySelection({ items, budget_minutes: 10 }, byId).map((i) => i.video_id)).toEqual([a.video_id]);
    items = moveItem(items, c.video_id, -2);
    expect(items.map((i) => i.video_id)).toEqual([c.video_id, a.video_id, b.video_id]);
    items = items.map((i) => (i.video_id === c.video_id ? { ...i, outcome: 'watched' as const } : i));
    expect(planTotals({ items }, byId)).toMatchObject({ count: 3, watched: 1, pending: 2, seconds: 6000, pendingSeconds: 5400 });
    const md = planToMarkdown({ name: 'Vikend', budget_minutes: 90, items }, byId);
    expect(md).toContain('# Vikend');
    expect(md).toContain(`- [x] [Tretji](https://www.youtube.com/watch?v=${c.video_id})`);
    expect(md).toContain('Prvi \\[del\\]');
    expect(md).toContain(`watch_videos?video_ids=${a.video_id},${b.video_id}`);
  });
});

describe('data quality', () => {
  it('categories with known counts', () => {
    const uc = 'UC' + 'q'.repeat(22);
    const videos = [
      v({ is_unavailable: true }),
      v({ title: '' }),
      v({ duration_s: null, badges: ['LIVE'] }), // live streams have no duration: fine
      v({ duration_s: null }),
      v({ published_text: 'pred nekaj časa', published_at_approx: null }),
      v({ views_text: 'veliko ogledov', view_count: null }),
      v({ channel_id: uc, channel_handle: '@old' }),
      v({ channel_id: uc, channel_handle: '@new' }),
      v({ present: false, last_seen_import: 'old' }),
      v({ present: false, last_seen_import: 'recent' }),
      v({ present: false, last_seen_import: 'old', archived_at: '2026-09-01T00:00:00Z' }),
    ];
    const overrides: GroupOverride[] = [{ id: 'o1', kind: 'exclude', payload: { video_ids: ['gone0000000'] } }];
    const q = buildQuality(videos, {
      today: TODAY,
      importDays: new Map([
        ['old', '2026-08-01'],
        ['recent', '2026-11-30'],
      ]),
      overrideDiagnostics: overrideDiagnostics(overrides, videos.filter((x) => x.present)),
    });
    const count = Object.fromEntries(q.map((c) => [c.key, c.count]));
    expect(count).toEqual({ unavailable: 1, missing_metadata: 2, unparsed_date: 1, unparsed_views: 1, handle_changed: 1, orphan_overrides: 1, orphan_topics: 0, long_absent: 1 });
    expect(q.find((c) => c.key === 'handle_changed')!.channels![0]!.handles).toEqual(['@new', '@old']);
    expect(q.find((c) => c.key === 'handle_changed')!.info).toBe(true);
  });
});

describe('performance (5,000 and 20,000 videos)', () => {
  const rules: Rule[] = [
    { id: '00000000-0000-4000-8000-000000000001', name: 'Reakcije', kind: 'keyword', config: { ...emptyRuleConfig(), keywords: ['reaction', 'pregled'] }, decision: 'delete', tag: 'reakcija', mode: 'apply_undecided', priority: 1, enabled: true },
    { id: '00000000-0000-4000-8000-000000000002', name: 'Python', kind: 'keyword', config: { ...emptyRuleConfig(), keywords: ['python'], negative: ['live'] }, decision: 'keep', tag: null, mode: 'always', priority: 2, enabled: true },
    { id: '00000000-0000-4000-8000-000000000003', name: 'Kanal 7', kind: 'channel', config: { ...emptyRuleConfig(), channels: ['@kanal7'] }, decision: 'maybe', tag: null, mode: 'always', priority: 0, enabled: true },
  ];
  for (const count of [5000, 20000]) {
    it(`${count}: import preview with rules, grouping, statistics, scores`, () => {
      const parsed = parseExport(fakeExportV1({ count, seed: 4 }));
      if (!parsed.ok) throw new Error(parsed.error);
      const t0 = performance.now();
      const preview = buildImportPreview(parsed.data, [], null);
      const t1 = performance.now();
      const res = planImportRules(preview, [], rules, 'rev');
      const t2 = performance.now();
      const videos = preview.rows.map((m) => fakeRow({ ...m, first_seen_import: 'i1' }));
      const grouping = buildGroups(videos);
      const t3 = performance.now();
      computeKpis(videos, [], TODAY);
      ageMatrix(videos, TODAY);
      channelStats(videos, 'i1');
      weeklyFlow(videos, [{ id: 'i1', committed_at: '2026-12-01T00:00:00Z' }], [], TODAY);
      const t4 = performance.now();
      scoreAll(videos, buildScoreContext(videos, { today: TODAY, groups: grouping.groups, importIds: ['i1'] }));
      const t5 = performance.now();
      const ms = (a: number, b: number) => Math.round(b - a);
      console.log(`[perf ${count}] preview ${ms(t0, t1)} ms, rules ${ms(t1, t2)} ms (${res.plan.changes.length} changes), grouping ${ms(t2, t3)} ms (${grouping.groups.length} groups), stats ${ms(t3, t4)} ms, scores ${ms(t4, t5)} ms`);
      expect(res.plan.changes.length).toBeGreaterThan(0);
      expect(t5 - t0).toBeLessThan(count === 5000 ? 3000 : 10000);
    });
  }
});
