import { describe, expect, it } from 'vitest';
import { fakeRow } from './fake';
import {
  buildGroups,
  chooseGroupWinner,
  groupStats,
  normalizeOverrides,
  overrideDiagnostics,
  parseEpisode,
  parseSeriesTitle,
  planGroupKeep,
  type GroupOverride,
} from './grouping';
import type { VideoRow } from './video';

let n = 0;
const v = (title: string, channel = 'Channel A', extra: Partial<VideoRow> = {}) =>
  fakeRow({ video_id: `v${String(++n).padStart(10, '0')}`, title, channel_name: channel, channel_handle: '@' + channel.toLowerCase().replace(/\W/g, ''), ...extra });

describe('title parser (toolbox fixtures)', () => {
  const cases: [string, string | null, string, number | null, number[]][] = [
    // title, channel, base, season, episodes
    ['The Last of Us S01E02 Reaction', 'Reactors', 'the last of us', 1, [2]],
    ['The Last of Us S1 E2', 'Reactors', 'the last of us', 1, [2]],
    ['The Last of Us 1x03', 'Reactors', 'the last of us', 1, [3]],
    ['The Last of Us Season 2 Episode 4 Review', 'Reactors', 'the last of us', 2, [4]],
    ['The Last of Us Ep. 5', 'Reactors', 'the last of us', null, [5]],
    ['The Last of Us #6', 'Reactors', 'the last of us', null, [6]],
    ['Build Log — Chapter 6', 'Maker', 'build log', null, [6]],
    ['Andor Episodes 3 & 4 Reaction', 'Reactors', 'andor', null, [3, 4]],
    ['Andor Episodes 5-7 Reaction', 'Reactors', 'andor', null, [5, 7]],
    ['Andor S01E03/E04 Reaction', 'Reactors', 'andor', 1, [3, 4]],
    ['Reacting to The Last of Us Episode 7', 'Reactors', 'the last of us', null, [7]],
    ['Reactors — The Last of Us Episode 8', 'Reactors', 'the last of us', null, [8]],
    ['Dune Movie Part 2 Review', 'Cinema Club', 'dune movie', null, [2]],
    ['LOST S02E13 — Full Reaction', null, 'lost', 2, [13]],
    ['Stargate SG-1 9x01 - "Avalon: Part 1" Reaction', 'After Show Reacts', 'stargate sg 1', 9, [1]],
    // Slovenian
    ['Gospodar prstanov, 2. del', 'Kino', 'gospodar prstanov', null, [2]],
    ['Ena žlahtna štorija 1. sezona, 3. epizoda', 'RTV', 'ena zlahtna storija', 1, [3]],
    ['Ena žlahtna štorija – epizoda 12', 'RTV', 'ena zlahtna storija', null, [12]],
    ['Kuhinja Del 4', 'Kuhar', 'kuhinja', null, [4]],
  ];
  for (const [title, channel, base, season, episodes] of cases) {
    it(title, () => {
      const p = parseSeriesTitle(title, channel);
      expect(p.base).toBe(base);
      expect(p.sequence?.season ?? null).toBe(season);
      expect(p.sequence?.episodes).toEqual(episodes);
    });
  }

  it('years and resolutions are not episodes', () => {
    expect(parseEpisode('Best Movies of 2024')).toBeNull();
    expect(parseEpisode('Wallpaper 1920x1080')).toBeNull();
    expect(parseEpisode('#2024 recap')).toBeNull();
    expect(parseEpisode('LOST 2x12 Reaction')).toMatchObject({ season: 2, episodes: [12], token: '2x12' });
  });
});

describe('groups', () => {
  it('a series per channel; different series and channels stay apart (old hub + toolbox)', () => {
    const videos = [v('LOST 2x12 Reaction'), v('LOST 2x13 Reaction'), v('Different title')];
    const { groups } = buildGroups(videos);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.kind).toBe('series');
    expect(groups[0]!.title).toBe('LOST');

    expect(buildGroups([v('Star Trek Picard Episode 1', 'Trekkies'), v('Star Trek Discovery Episode 2', 'Trekkies')]).groups).toEqual([]);
    expect(buildGroups([v('Shared Show Episode 1', 'Channel A'), v('Shared Show Episode 2', 'Channel B')]).groups).toEqual([]);
  });

  it('episode subtitles do not split a show (Stargate)', () => {
    const titles = ['Stargate SG-1 9x01 - "Avalon: Part 1" Reaction', 'Stargate SG-1 9x02 - "Avalon: Part 2" Reaction', 'Stargate SG-1 10x06 - "200" Reaction', 'Stargate SG-1 10x16 - "Bad Guys" Reaction'];
    const { groups } = buildGroups(titles.map((t) => v(t, 'After Show Reacts')));
    expect(groups).toHaveLength(1);
    expect(groups[0]!.title).toBe('Stargate SG 1');
    expect(groups[0]!.members).toHaveLength(4);
  });
it('the series name keeps diacritics and case from the titles', () => {    const { groups } = buildGroups([v('Čaj in kava #1', 'Kuhinja'), v('Čaj in kava #2', 'Kuhinja')]);    expect(groups[0]!.title).toBe('Čaj in kava');  });

  it('unambiguous initialisms join the full name, ambiguous ones do not (toolbox)', () => {
    const tlou = [v('The Last of Us Season 1 Episode 1 Reaction', 'Reactors'), v('TLOU Episode 2 Reaction', 'Reactors'), v('The Last of Us 1x03', 'Reactors')];
    const { groups } = buildGroups(tlou);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.members).toHaveLength(3);
    expect(groups[0]!.reasons).toContain('nedvoumna kratica');

    const amb = [v('TLOU Episode 1', 'One'), v('TLOU Episode 4', 'One'), v('The Last of Us Episode 2', 'One'), v('The Last of Us Episode 5', 'One'), v('The League of Unicorns Episode 3', 'One'), v('The League of Unicorns Episode 6', 'One')];
    const g = buildGroups(amb).groups;
    expect(g).toHaveLength(3);
    expect(g.every((x) => x.members.length === 2)).toBe(true);
  });

  it('duplicates: same channel copies yes, reaction videos of other channels no; re-uploads by length', () => {
    const a = v('Venom: The Last Dance | Official Trailer Reaction', 'Blind Wave', { duration_s: 900 });
    const b = v('Venom: The Last Dance | Official Trailer Reaction', 'Heroes Reforged', { duration_s: 1250 });
    expect(buildGroups([a, b]).groups).toEqual([]);
    const copy = v('Venom: The Last Dance | Trailer Reaction', 'Blind Wave');
    const dup = buildGroups([a, copy]).groups;
    expect(dup).toHaveLength(1);
    expect(dup[0]!.kind).toBe('duplicate');

    const up1 = v('Koncert Siddharta 2005 celoten', 'Kanal X', { duration_s: 5400 });
    const up2 = v('Koncert Siddharta 2005 celoten', 'Kanal Y', { duration_s: 5402 });
    const other = v('Koncert Siddharta 2005 celoten', 'Kanal Z', { duration_s: 3000 });
    const re = buildGroups([up1, up2, other]).groups;
    expect(re).toHaveLength(1);
    expect(re[0]!.kind).toBe('reupload');
    expect(re[0]!.members.map((m) => m.video_id).sort()).toEqual([up1.video_id, up2.video_id].sort());
    expect(re[0]!.channelKey).toBeNull();
  });

  it('ids are deterministic and every video is in at most one group', () => {
    const videos = [v('Show S01E01'), v('Show S01E02'), v('Show S01E01'), v('Clip'), v('Clip')];
    const a = buildGroups(videos);
    const b = buildGroups([...videos].reverse());
    expect(a.groups.map((g) => g.id).sort()).toEqual(b.groups.map((g) => g.id).sort());
    const seen = a.groups.flatMap((g) => g.members.map((m) => m.video_id));
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe('manual corrections', () => {
  const videos = [v('Alpha Show Episode 1'), v('Alpha Show Episode 2'), v('Beta Show Episode 1'), v('Beta Show Episode 2'), v('Galactic Tales Episode 1'), v('Galactic Tales Episode 2'), v('Cosmic Saga Episode 3')];
  const [a1, a2, b1, b2, g1, g2, c3] = videos as [VideoRow, VideoRow, VideoRow, VideoRow, VideoRow, VideoRow, VideoRow];
  const ck = '@channela';
  const o = (p: Omit<GroupOverride, 'created_at'>, t: string): GroupOverride => ({ ...p, created_at: t });

  it('merge, split, alias, exclude (and removing a split restores the merge)', () => {
    expect(buildGroups(videos).groups.filter((g) => g.kind === 'series')).toHaveLength(3);

    const merge = o({ id: 'm1', kind: 'merge', payload: { video_ids: [a1.video_id, a2.video_id, b1.video_id, b2.video_id], title: 'Alpha + Beta' } }, '1');
    const merged = buildGroups(videos, [merge]);
    const mg = merged.byId.get('merge:m1')!;
    expect(mg.members).toHaveLength(4);
    expect(mg.title).toBe('Alpha + Beta');
    expect(merged.groups.some((g) => g.members.some((m) => m.video_id === a1.video_id) && g.id !== 'merge:m1')).toBe(false);

    const split = o({ id: 's1', kind: 'split', payload: { video_ids: [b1.video_id, b2.video_id] } }, '2');
    const splitRes = buildGroups(videos, [merge, split]);
    expect(splitRes.byId.get('split:s1')!.members).toHaveLength(2);
    expect(splitRes.byId.get('merge:m1')!.members).toHaveLength(2);
    expect(buildGroups(videos, [merge]).byId.get('merge:m1')!.members).toHaveLength(4);

    const alias = o({ id: 'al', kind: 'alias', payload: { channel_key: ck, from: 'Galactic Tales', to: 'Cosmic Saga', title: 'Cosmic Saga' } }, '3');
    const aliased = buildGroups(videos, [alias]).groups.find((g) => g.overrideIds.includes('al'))!;
    expect(aliased.members.map((m) => m.video_id)).toEqual([g1.video_id, g2.video_id, c3.video_id]);
    expect(aliased.title).toBe('Cosmic Saga');

    const exclude = o({ id: 'ex', kind: 'exclude', payload: { video_ids: [a1.video_id] } }, '4');
    expect(buildGroups(videos, [exclude]).groups.some((g) => g.members.some((m) => m.video_id === a1.video_id))).toBe(false);
  });

  it('orphaned corrections are reported, not an error', () => {
    const rows = [
      { id: 'm1', kind: 'merge', payload: { video_ids: [a1.video_id, 'gone0000000'] }, created_at: '1' },
      { id: 'al', kind: 'alias', payload: { channel_key: ck, from: 'Nothing here', to: 'x' }, created_at: '2' },
      { id: 'bad', kind: 'weird', payload: {} },
    ];
    const overrides = normalizeOverrides(rows);
    expect(overrides).toHaveLength(2);
    expect(() => buildGroups(videos, overrides)).not.toThrow();
    const diag = overrideDiagnostics(overrides, videos);
    expect(diag.map((d) => [d.override.id, d.stale, d.missingIds])).toEqual([
      ['m1', true, ['gone0000000']],
      ['al', true, []],
    ]);
  });
});

describe('group actions', () => {
  it('keep earliest uses the episode order, not the playlist position (old hub test)', () => {
    const later = v('LOST S02E10 Reaction', 'Blind Wave', { position: 1, published_at_approx: '2018-01-01' });
    const earliest = v('LOST S02E02 Reaction', 'Blind Wave', { position: 90, published_at_approx: '2017-01-01' });
    const [g] = buildGroups([later, earliest]).groups;
    expect(chooseGroupWinner(g!, 'earliest')!.video_id).toBe(earliest.video_id);
    expect(chooseGroupWinner(g!, 'newest')!.video_id).toBe(later.video_id);
  });

  it('without episode numbers: publish date (old hub gave nothing); most viewed needs view counts', () => {
    const a = v('Trailer', 'X', { published_at_approx: '2020-01-01', view_count: 10 });
    const b = v('Trailer', 'X', { published_at_approx: '2019-01-01', view_count: 500 });
    expect(chooseGroupWinner({ members: [a, b] }, 'earliest')!.video_id).toBe(b.video_id);
    expect(chooseGroupWinner({ members: [a, b] }, 'most_viewed')!.video_id).toBe(b.video_id);
    expect(chooseGroupWinner({ members: [v('T', 'X'), v('T', 'X')] }, 'earliest')).toBeNull();
    expect(chooseGroupWinner({ members: [v('T', 'X'), v('T', 'X')] }, 'most_viewed')).toBeNull();
  });

  it('protected and manually decided members are exempt', () => {
    const e1 = v('Show S01E01');
    const e2 = v('Show S01E02', 'Channel A', { protected: true });
    const e3 = v('Show S01E03', 'Channel A', { decision: 'maybe', decision_source: 'manual' });
    const e4 = v('Show S01E04', 'Channel A', { decision: 'keep', decision_source: 'rule:00000000-0000-4000-8000-000000000001' });
    const e5 = v('Show S01E05', 'Channel A', { decision: 'delete', decision_source: 'manual' });
    const plan = planGroupKeep({ members: [e1, e2, e3, e4, e5] }, 'earliest');
    expect(plan.winner!.video_id).toBe(e1.video_id);
    expect(plan.keep.map((x) => x.video_id)).toEqual([e1.video_id]);
    expect(plan.delete.map((x) => x.video_id)).toEqual([e4.video_id]);
    expect(plan.exempt.map((x) => x.video_id)).toEqual([e2.video_id, e3.video_id, e5.video_id]);
    expect(groupStats({ members: [e1, e2, e3] })).toMatchObject({ count: 3, durationS: 1800, protected: 1, decisions: { undecided: 2, maybe: 1 } });
  });
});
