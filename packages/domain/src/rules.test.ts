import { describe, expect, it } from 'vitest';
import { fakeRow } from './fake';
import { buildImportPreview } from './import-diff';
import { parseExport } from './export-format';
import { planImportRules, videosAfterImport } from './import-rules';
import {
  applyRuleChanges,
  emptyRuleConfig,
  evaluateRules,
  keywordMatches,
  normalizeRule,
  planRuleChanges,
  ruleCanDecide,
  ruleChangesPayload,
  ruleMatches,
  sortRules,
  validateRule,
  type Rule,
} from './rules';

const R1 = '00000000-0000-4000-8000-000000000001';
const R2 = '00000000-0000-4000-8000-000000000002';
const R3 = '00000000-0000-4000-8000-000000000003';

function rule(p: Omit<Partial<Rule>, 'config'> & { config?: Partial<Rule['config']> }): Rule {
  return {
    id: R1,
    name: 'Pravilo',
    kind: 'keyword',
    decision: null,
    tag: null,
    mode: 'apply_undecided',
    priority: 0,
    enabled: true,
    ...p,
    config: { ...emptyRuleConfig(), ...p.config },
  };
}

const v = (id: string, title: string, extra: Partial<Parameters<typeof fakeRow>[0]> = {}) => fakeRow({ video_id: id.padEnd(11, 'x'), title, ...extra });

describe('matching (ported from the old hub tests)', () => {
  it('positive and negative keywords, as whole words', () => {
    const essays = rule({ config: { keywords: ['essay'], negative: ['short'] }, tag: 'research', decision: 'maybe' });
    expect(ruleMatches(essays, v('a', 'A long video essay'))).toBe(true);
    expect(ruleMatches(essays, v('b', 'Short essay'))).toBe(false);
    expect(ruleMatches(essays, v('c', 'News'))).toBe(false);
    // The old hub matched substrings: "art" matched "party".
    const art = rule({ config: { keywords: ['art'] }, tag: 'x' });
    expect(ruleMatches(art, v('d', 'Birthday party'))).toBe(false);
    expect(ruleMatches(art, v('e', 'Pixel art tutorial'))).toBe(true);
  });

  it('prefix wildcard, phrases and diacritics', () => {
    const hay = ' reacting to the last of us zgodba o crnem macku ';
    expect(keywordMatches(hay, 'react*')).toBe(true);
    expect(keywordMatches(hay, 'react')).toBe(false);
    expect(keywordMatches(hay, 'The Last of Us')).toBe(true);
    expect(keywordMatches(hay, 'črnem')).toBe(true);
  });

  it('channels restrict keyword rules; channel rules use the stable channel key', () => {
    const a = { channel_id: 'UC' + 'a'.repeat(22), channel_handle: '@a', channel_name: 'Channel A' };
    const b = { channel_id: null, channel_handle: '@chb', channel_name: 'Channel B' };
    const multi = rule({ config: { keywords: ['essay'], negative: ['trailer'], channels: [a.channel_id, '@chb'], tags: ['research', 'weekend'], tagLogic: 'and' }, tag: 'curated' });
    const videos = [
      v('match', 'Essay', { ...a, tags: ['research', 'weekend'] }),
      v('wrongch', 'Essay', { channel_id: null, channel_handle: '@c', channel_name: 'C', tags: ['research', 'weekend'] }),
      v('negative', 'Essay trailer', { ...a, tags: ['research', 'weekend'] }),
      v('missingtag', 'Essay', { ...b, tags: ['Research'] }),
    ];
    expect(videos.filter((x) => ruleMatches(multi, x)).map((x) => x.video_id[0])).toEqual(['m']);
    const or = { ...multi, config: { ...multi.config, tagLogic: 'or' as const } };
    expect(videos.filter((x) => ruleMatches(or, x)).map((x) => x.video_id.slice(0, 4))).toEqual(['matc', 'miss']);
    // A renamed handle with the same UC id is still the same channel.
    const ch = rule({ kind: 'channel', config: { channels: [a.channel_id] }, decision: 'keep' });
    expect(ruleMatches(ch, v('renamed', 'Anything', { ...a, channel_handle: '@new' }))).toBe(true);
  });

  it('tag rules', () => {
    const t = rule({ kind: 'tag', config: { tags: ['glasba'] }, decision: 'keep' });
    expect(ruleMatches(t, v('a', 'x', { tags: ['Glasba'] }))).toBe(true);
    expect(ruleMatches(t, v('b', 'x', { tags: [] }))).toBe(false);
  });

  it('normalizes rows and validates drafts', () => {
    expect(normalizeRule({ id: R1, name: 'x', kind: 'keyword', config: { keywords: [' a ', 'A', '', 5] }, decision: 'nope', mode: 'bad', tag: '  t  ' })).toMatchObject({
      config: { keywords: ['a'] },
      decision: null,
      mode: 'suggest',
      tag: 't',
    });
    expect(normalizeRule({ id: R1, kind: 'other' })).toBeNull();
    expect(validateRule(rule({ name: '', config: {} }))).toHaveLength(3);
    expect(validateRule(rule({ config: { keywords: ['x'] }, decision: 'keep' }))).toEqual([]);
  });
});

describe('priority and conflicts', () => {
  const keep = rule({ id: R1, name: 'Keep essays', config: { keywords: ['essay'] }, decision: 'keep', tag: 'essay', priority: 1 });
  const del = rule({ id: R2, name: 'Delete reactions', config: { keywords: ['reaction'] }, decision: 'delete', priority: 5 });

  it('higher priority wins, the conflict is reported', () => {
    const ev = evaluateRules(v('both', 'Essay reaction'), sortRules([keep, del]));
    expect(ev.decision).toBe('delete');
    expect(ev.decisionRule?.id).toBe(R2);
    expect(ev.conflict).toBe(true);
    expect(ev.tags).toEqual(['essay']);
  });

  it('equal priority: the older rule wins (deterministic)', () => {
    const a = { ...keep, priority: 0, created_at: '2026-01-02' };
    const b = { ...del, priority: 0, created_at: '2026-01-01' };
    expect(sortRules([a, b]).map((r) => r.id)).toEqual([R2, R1]);
  });

  it('import preview reports matches and conflicting decisions (old hub test)', () => {
    const videos = [v('both', 'Essay reaction'), v('essay', 'Video essay'), v('other', 'News')];
    const plan = planRuleChanges(videos, [keep, del], { kind: 'import', newIds: new Set(videos.map((x) => x.video_id)) });
    expect(plan.conflicts.map((c) => c.video_id[0])).toEqual(['b']);
    expect(plan.matched.get(R1)).toBe(2);
    expect(plan.matched.get(R2)).toBe(1);
    expect(plan.decisions.map((d) => [d.video.video_id[0], d.to])).toEqual([
      ['b', 'delete'],
      ['e', 'keep'],
    ]);
  });
});

describe('modes and the decision source', () => {
  const del = rule({ id: R1, config: { keywords: ['trailer'] }, decision: 'delete', tag: 'napovednik', mode: 'apply_undecided' });
  const always = rule({ id: R2, config: { keywords: ['trailer'] }, decision: 'maybe', mode: 'always', priority: 9 });
  const suggest = rule({ id: R3, config: { keywords: ['trailer'] }, decision: 'keep', mode: 'suggest', priority: 99 });

  const videos = [
    v('new', 'Trailer new'),
    v('old', 'Trailer old'),
    v('manual', 'Trailer manual', { decision: 'keep', decision_source: 'manual' }),
    v('manualund', 'Trailer manual undecided', { decision: 'undecided', decision_source: 'manual' }),
    v('protected', 'Trailer protected', { protected: true }),
    v('ruled', 'Trailer ruled', { decision: 'delete', decision_source: 'rule:' + R1 }),
    v('maybe', 'Trailer maybe', { decision: 'maybe', decision_source: 'manual' }),
    v('absent', 'Trailer absent', { present: false }),
  ];
  const ids = (xs: { video: { video_id: string } }[]) => xs.map((d) => d.video.video_id.replace(/x+$/, ''));

  it('ruleCanDecide: never protected, never a manual decision', () => {
    expect(videos.map((x) => [x.video_id.replace(/x+$/, ''), ruleCanDecide(x)])).toEqual([
      ['new', true],
      ['old', true],
      ['manual', false],
      ['manualund', false],
      ['protected', false],
      ['ruled', true],
      ['maybe', false],
      ['absent', false],
    ]);
  });

  it('apply_undecided only touches new/returned videos at import; suggest never writes', () => {
    const plan = planRuleChanges(videos, [del, suggest], { kind: 'import', newIds: new Set([videos[0]!.video_id, videos[2]!.video_id]) });
    expect(ids(plan.decisions)).toEqual(['new']);
    expect(plan.decisions[0]!.to).toBe('delete');
    expect(plan.skippedManual.map((x) => x.video_id.replace(/x+$/, ''))).toEqual(['manual']);
  });

  it('always: every import, undecided and rule-decided videos only', () => {
    const plan = planRuleChanges(videos, [del, always], { kind: 'import', newIds: new Set() });
    expect(ids(plan.decisions)).toEqual(['new', 'old', 'ruled']);
    expect(plan.decisions.every((d) => d.to === 'maybe')).toBe(true);
    expect(plan.skippedProtected.map((x) => x.video_id.replace(/x+$/, ''))).toEqual(['protected']);
    expect(plan.skippedManual.map((x) => x.video_id.replace(/x+$/, '')).sort()).toEqual(['manual', 'manualund']);
  });

  it('manual "apply to existing" uses the chosen rule in any mode', () => {
    const plan = planRuleChanges(videos, [del, always, suggest], { kind: 'manual', ruleIds: new Set([R3]) });
    expect(ids(plan.decisions)).toEqual(['new', 'old', 'ruled']);
    expect(plan.decisions[0]!.to).toBe('keep');
  });

  it('applyRuleChanges sets the source and tags; payload has no extra keys', () => {
    const plan = planRuleChanges(videos, [del], { kind: 'manual', ruleIds: new Set([R1]) });
    const after = applyRuleChanges(videos, plan.changes);
    const n = after.find((x) => x.video_id.startsWith('new'))!;
    expect(n).toMatchObject({ decision: 'delete', decision_source: 'rule:' + R1, rule_tags: ['napovednik'] });
    const m = after.find((x) => x.video_id.startsWith('manualx'))!;
    expect(m).toMatchObject({ decision: 'keep', decision_source: 'manual', rule_tags: ['napovednik'] });
    expect(Object.keys(ruleChangesPayload(plan.changes)[0]!).sort()).toEqual(['add_rule_tags', 'decision', 'rule_id', 'video_id']);
    // Second run: nothing left to do.
    expect(planRuleChanges(after, [del], { kind: 'manual', ruleIds: new Set([R1]) }).changes).toEqual([]);
  });
});

describe('rules at import', () => {
  it('new and returned videos get the rule outcome; preview state = state after the import', () => {
    const exp = (titles: [number, string][]) =>
      parseExport({
        schemaVersion: 1,
        exportedAt: '2026-12-01T10:00:00.000Z',
        videos: titles.map(([n, title]) => ({ videoId: `vid${String(n).padStart(8, '0')}`, title, channel: 'Kanal', channelUrl: 'https://www.youtube.com/@kanal' })),
      });
    const current = [
      fakeRow({ video_id: 'vid00000001', title: 'Trailer kept', decision: 'keep', decision_source: 'manual' }),
      fakeRow({ video_id: 'vid00000002', title: 'Trailer gone', present: false }),
      fakeRow({ video_id: 'vid00000003', title: 'Trailer old undecided' }),
    ];
    const parsed = exp([
      [1, 'Trailer kept'],
      [2, 'Trailer gone'],
      [3, 'Trailer old undecided'],
      [4, 'Trailer new'],
    ]);
    if (!parsed.ok) throw new Error(parsed.error);
    const preview = buildImportPreview(parsed.data, current, null);
    const after = videosAfterImport(preview, current);
    expect(after.every((x) => x.present)).toBe(true);
    const del = rule({ config: { keywords: ['trailer'] }, decision: 'delete' });
    const res = planImportRules(preview, current, [del], 'rev-1');
    expect(res.plan.decisions.map((d) => d.video.video_id)).toEqual(['vid00000002', 'vid00000004']);
    expect(res.payload).toEqual({
      revision: 'rev-1',
      changes: [
        { video_id: 'vid00000002', rule_id: R1, decision: 'delete' },
        { video_id: 'vid00000004', rule_id: R1, decision: 'delete' },
      ],
    });
  });
});
