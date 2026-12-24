import { describe, expect, it } from 'vitest';
import { parseExport } from './export-format';
import { fakeRow, fakeVideoId } from './fake';
import { DEFAULT_FILTERS, filtersFromParams, filtersToParams, filterVideos } from './filters';
import { buildGroups } from './grouping';
import { buildImportPreview } from './import-diff';
import { planImportRules } from './import-rules';
import { buildQuality } from './quality';
import { emptyRuleConfig, planRuleChanges, ruleMatches, validateRule, type Rule } from './rules';
import {
  assignTopics,
  normalizeTopic,
  presetSuggestions,
  suggestTopics,
  topicConfigSchema,
  topicDiagnostics,
  topicStats,
  validateTopic,
  type Topic,
  type TopicConfig,
  type TopicOverride,
} from './topics';
import type { VideoRow } from './video';

let n = 0;
const v = (title: string, channel = 'A', p: Partial<VideoRow> = {}) =>
  fakeRow({ video_id: fakeVideoId(++n), title, channel_name: channel, channel_handle: '@' + channel.toLowerCase(), duration_s: 600 + n * 7, position: n, ...p });
const topic = (id: string, config: Partial<TopicConfig>): Topic => ({ id, name: id, config: topicConfigSchema.parse(config) });
const run = (videos: VideoRow[], topics: Topic[], overrides: TopicOverride[] = [], groupOverrides: Parameters<typeof buildGroups>[1] = []) =>
  assignTopics(videos, topics, overrides, buildGroups(videos, groupOverrides));
const inTopic = (title: string, config: Partial<TopicConfig>) => {
  const x = v(title);
  return run([x], [topic('t', config)]).topicsOf.has(x.video_id);
};

describe('phrases', () => {
  it.each([
    ['Thor: Ragnarok reaction', ['thor'], true],
    ['A thorough review', ['thor'], false],
    ['Spider-Man explained', ['spider man'], true],
    ['Spider Man explained', ['Spider-Man'], true],
    ['The Rings of Power lore', ['rings of power'], true],
    ['A ring with power', ['rings of power'], false],
    ['Kraljevi sah', ['šah'], true],
    ['ŠAH za začetnike', ['sah'], true],
    ['Sahara documentary', ['šah'], false],
    ['Reacting again', ['react*'], true],
    ['Overreacting', ['react*'], false],
    ['star wars theory', ['star war*'], true],
    ['...!?', ['thor', '*'], false],
  ])('%s / %j → %s', (title, phrases, want) => expect(inTopic(title, { phrases })).toBe(want));

  it('negative cancels a phrase, not a channel, series or manual membership', () => {
    const a = v('Loki my cat', 'Pets');
    const b = v('Loki my cat', 'Studio');
    const c = v('Loki cat two', 'Pets');
    const t = topic('m', { phrases: ['loki'], negative: ['cat'], channels: ['@studio'] });
    const r = run([a, b, c], [t], [{ topic_id: 'm', video_id: c.video_id, kind: 'include' }]);
    expect(r.byTopic.get('m')).toEqual([b.video_id, c.video_id]);
    expect(r.hits.get(b.video_id)![0]!.reasons).toEqual([{ kind: 'channel', value: 'Studio' }]);
  });

  it('presets do not contain ordinary words: "I got …" is not Game of Thrones', () => {
    const vids = [v('I got scammed by a DC adapter'), v('Game of Thrones S01E01'), v('House of the Dragon finale')];
    expect(presetSuggestions(vids, [], buildGroups(vids))).toMatchObject([{ name: 'Igra prestolov', count: 2 }]);
    expect(presetSuggestions(vids, [topic('igra PRESTOLOV', {})], buildGroups(vids))).toEqual([]);
  });

  it('tags are ignored (a rule tag must not feed the topic)', () => {
    const x = v('Nothing', 'A', { tags: ['loki'], rule_tags: ['loki'] });
    expect(run([x], [topic('m', { phrases: ['loki'] })]).topicsOf.size).toBe(0);
  });
});

describe('series, channels, manual', () => {
  const lost = [v('LOST S01E01 reaction', 'A'), v('LOST S01E02 reaction', 'A'), v('Lost 1x01', 'B'), v('Lost 1x02', 'B'), v('Dark S01E01', 'A'), v('Dark S01E02', 'A')];

  it('a series belongs to the topic on every channel', () => {
    const r = run(lost, [topic('t', { series: ['Lost'] })]);
    expect(r.byTopic.get('t')).toEqual(lost.slice(0, 4).map((x) => x.video_id));
    expect(r.hits.get(lost[2]!.video_id)![0]!.reasons[0]!.kind).toBe('series');
  });

  it('follows a series alias', () => {
    const vids = [...lost.slice(0, 2), v('Ostrov S01E03', 'A'), v('Ostrov S01E04', 'A')];
    const alias = [{ id: 'o', kind: 'alias' as const, payload: { channel_key: '@a', from: 'ostrov', to: 'lost' } }];
    expect(run(vids, [topic('t', { series: ['lost'] })]).byTopic.get('t')).toHaveLength(2);
    expect(run(vids, [topic('t', { series: ['lost'] })], [], alias).byTopic.get('t')).toHaveLength(4);
  });

  it('manual corrections win; several topics and all reasons are kept', () => {
    const topics = [topic('a', { phrases: ['lost', 'reaction'], series: ['lost'] }), topic('b', { channels: ['@a'] })];
    const r = run(lost, topics, [
      { topic_id: 'a', video_id: lost[1]!.video_id, kind: 'exclude' },
      { topic_id: 'a', video_id: lost[4]!.video_id, kind: 'include' },
      { topic_id: 'gone', video_id: lost[0]!.video_id, kind: 'include' },
    ]);
    expect(r.topicsOf.get(lost[0]!.video_id)).toEqual(['a', 'b']);
    expect(r.hits.get(lost[0]!.video_id)![0]!.reasons.map((x) => x.kind)).toEqual(['phrase', 'phrase', 'series']);
    expect(r.topicsOf.get(lost[1]!.video_id)).toEqual(['b']);
    expect(r.hits.get(lost[4]!.video_id)![0]!.reasons[0]!.kind).toBe('manual');
  });

  it('stats count present videos in every topic; diagnostics list what is gone', () => {
    const topics = [topic('a', { series: ['lost', 'nekaj'] }), topic('b', { channels: ['@a'] })];
    const vids = lost.map((x, i) => (i === 5 ? { ...x, present: false } : i === 0 ? { ...x, decision: 'keep' as const } : x));
    const present = vids.filter((x) => x.present);
    const grouping = buildGroups(present);
    const s = topicStats(vids, topics, assignTopics(vids, topics, [], grouping).topicsOf);
    expect(s).toMatchObject({ total: 5, covered: 5, multiple: 2 });
    expect(s.rows.map((r) => [r.id, r.count, r.decisions.keep])).toEqual([['a', 4, 1], ['b', 3, 1]]);
    const d = topicDiagnostics(topics, [{ topic_id: 'b', video_id: lost[5]!.video_id, kind: 'exclude' }], vids, grouping);
    expect(d.map((x) => [x.topic.id, x.missingVideos.length, x.missingSeries])).toEqual([['a', 0, ['nekaj']], ['b', 1, []]]);
    const q = buildQuality(vids, { today: '2026-12-24', importDays: new Map(), topicDiagnostics: d });
    expect(q.find((c) => c.key === 'orphan_topics')).toMatchObject({ count: 2 });
  });
});

describe('definition', () => {
  it('normalizes and validates', () => {
    expect(normalizeTopic({ id: '1', name: 'X', config: { phrases: [' Loki ', 'loki', 3], series: ['The Lost reaction', 'the lost'] } })!.config).toMatchObject({ phrases: ['Loki'], series: ['the lost'], channels: [] });
    expect(normalizeTopic({ name: 'X' })).toBeNull();
    expect(validateTopic({ name: ' ', config: topicConfigSchema.parse({}) })).toHaveLength(2);
    expect(validateTopic({ name: 'X', config: topicConfigSchema.parse({ channels: ['@a'] }) })).toEqual([]);
  });

  it('suggests series and phrases that are in no topic, without generic wrappers', () => {
    const vids = ['A', 'B', 'C'].flatMap((c) => [1, 2, 3, 4].flatMap((e) => [v(`First time watching Dark S01E0${e} reaction`, c), v(`Squid Game ${e} movie reaction part ${e}`, c)]));
    const names = (r: ReturnType<typeof suggestTopics>) => r.map((s) => s.name.toLowerCase());
    const all = names(suggestTopics(vids, buildGroups(vids), new Map()));
    expect(all.some((x) => x.includes('dark'))).toBe(true);
    expect(all.some((x) => x.includes('squid game'))).toBe(true);
    expect(all.some((x) => /first time|part|movie reaction/.test(x) && !/dark|squid/.test(x))).toBe(false);
    const t = [topic('d', { phrases: ['dark'] })];
    expect(names(suggestTopics(vids, buildGroups(vids), run(vids, t).topicsOf)).some((x) => x.includes('dark'))).toBe(false);
  });
});

describe('filter and rules', () => {
  const rule = (config: Partial<Rule['config']>, p: Partial<Rule> = {}): Rule => ({ id: 'r', name: 'R', kind: 'keyword', config: { ...emptyRuleConfig(), ...config }, decision: 'delete', tag: null, mode: 'apply_undecided', priority: 0, enabled: true, ...p });

  it('filters by topic and round-trips in the URL; an unknown topic matches nothing', () => {
    const vids = [v('Loki'), v('Drugo')];
    const { topicsOf } = run(vids, [topic('m', { phrases: ['loki'] })]);
    const ctx = { today: '2026-12-24', latestImportId: null, topicsOf };
    const f = { ...DEFAULT_FILTERS, topic: 'm' };
    expect(filterVideos(vids, f, ctx)).toEqual([vids[0]]);
    expect(filtersFromParams(filtersToParams(f))).toEqual(f);
    expect(filterVideos(vids, { ...f, topic: 'gone' }, ctx)).toEqual([]);
  });

  it('a topic can be the only condition or restrict keywords', () => {
    const vids = [v('Loki recap'), v('Loki trailer'), v('Other recap')];
    const { topicsOf } = run(vids, [topic('m', { phrases: ['loki'] })]);
    const only = rule({ topics: ['x', 'm'] });
    expect(validateRule(only)).toEqual([]);
    expect(vids.map((x) => ruleMatches(only, x, topicsOf))).toEqual([true, true, false]);
    expect(vids.map((x) => ruleMatches(rule({ topics: ['m'], keywords: ['recap'] }), x, topicsOf))).toEqual([true, false, false]);
    expect(vids.map((x) => ruleMatches(only, x))).toEqual([false, false, false]);
    expect(ruleMatches(rule({ topics: ['gone'] }), vids[0]!, topicsOf)).toBe(false);
    expect(planRuleChanges(vids, [only], { kind: 'manual', ruleIds: new Set(['r']) }, topicsOf).decisions).toHaveLength(2);
  });

  it('an import computes topics on the list after the import (new videos, series formed by them)', () => {
    const parsed = parseExport({
      schemaVersion: 1,
      exportedAt: '2026-12-24T10:00:00Z',
      videos: ['Dark S01E01', 'Dark S01E02', 'Loki S01E01', 'Other'].map((title, i) => ({ videoId: fakeVideoId(9000 + i), title, channel: 'A', channelUrl: 'https://www.youtube.com/@a', durationSeconds: 100 + i })),
    });
    if (!parsed.ok) throw new Error(parsed.error);
    const current = [fakeRow({ video_id: fakeVideoId(9000), title: 'Dark S01E01', channel_name: 'A', channel_handle: '@a' })];
    const preview = buildImportPreview(parsed.data, current, null);
    const inputs = { topics: [topic('m', { phrases: ['loki'], series: ['dark'] })], topicOverrides: [], groupOverrides: [] };
    const res = planImportRules(preview, current, [rule({ topics: ['m'] })], 'rev', inputs);
    expect(res.payload.changes.map((c) => c.video_id)).toEqual([fakeVideoId(9001), fakeVideoId(9002)]);
  });
});

describe('speed', () => {
  it('20k videos, 20 topics with 30 phrases', () => {
    const vids = Array.from({ length: 20_000 }, (_, i) => fakeRow({ video_id: fakeVideoId(i), title: `Beseda${i % 97} izraz${i % 600} reaction del ${i % 40} kaj ${i}`, channel_handle: '@k' + (i % 200) }));
    const topics = Array.from({ length: 20 }, (_, t) => topic('t' + t, { phrases: Array.from({ length: 30 }, (_, p) => `izraz${t * 30 + p} reaction`) }));
    const grouping = buildGroups(vids.slice(0, 1));
    const t0 = performance.now();
    const r = assignTopics(vids, topics, [], grouping);
    const ms = performance.now() - t0;
    console.info(`assignTopics 20k × 600: ${ms.toFixed(0)} ms`);
    expect(r.topicsOf.size).toBe(20_000);
    expect(ms).toBeLessThan(1500);
  });
});
