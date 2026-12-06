import { channelKey, channelLabel } from './channel';
import { normalizeTags } from './decision';
import { cleanText, foldText, hash64 } from './text';
import type { VideoRow } from './video';

/**
 * Deterministic series and duplicate grouping (ported from the old hub's grouping.mjs and the
 * toolbox's parser fixtures, rewritten). Each video is in at most one group:
 * manual (merge/split) > series > same-channel duplicate > re-upload across channels.
 */

// ---------------------------------------------------------------------------
// Title parsing
// ---------------------------------------------------------------------------
export type EpisodeFormat = 'season-episode' | 'season-x-episode' | 'season-episode-words' | 'episode' | 'part' | 'hash-episode';

export type Sequence = {
  format: EpisodeFormat;
  season: number | null;
  /** First (and for ranges/lists the last) episode or part number. */
  episodes: number[];
  /** The matched text, e.g. "s02e13". */
  token: string;
};

export type ParsedTitle = {
  /** Folded series name (lowercase, no diacritics, words only), e.g. "the last of us". */
  base: string;
  sequence: Sequence | null;
  /** Folded full title without wrapper words (for duplicates). */
  signature: string;
};

/** Words around the series name that say nothing about the series ("Reacting to …", "… Full Reaction"). */
export const WRAPPER_TERMS = [
  'first time watching',
  'reacting to',
  'reaction to',
  'reaction',
  'reactions',
  'reacts',
  'react',
  'review',
  'recap',
  'breakdown',
  'explained',
  'full',
  'official',
  'video',
  'hd',
  '4k',
  'odziv',
  'reakcija',
  'ocena',
  'pregled',
  'analiza',
] as const;

const WRAPPER_RE = new RegExp(`(?:^| )(?:${[...WRAPPER_TERMS].sort((a, b) => b.length - a.length).join('|')})(?= |$)`, 'g');

const SEQ_PATTERNS: { re: RegExp; format: EpisodeFormat; build(m: RegExpMatchArray): Pick<Sequence, 'season' | 'episodes'> }[] = [
  {
    // S01E02, S1 E2, S01E03/E04, s01e03-e04
    re: /\bs(\d{1,2})\s*e(\d{1,3})(?:\s*(?:[-/&+]|and|in)\s*e?(\d{1,3}))?\b/,
    format: 'season-episode',
    build: (m) => ({ season: +m[1]!, episodes: m[3] ? [+m[2]!, +m[3]] : [+m[2]!] }),
  },
  {
    // 2x12 (not 1920x1080: at most two digits before the x)
    re: /(?<![\d.])(\d{1,2})x(\d{1,3})\b/,
    format: 'season-x-episode',
    build: (m) => ({ season: +m[1]!, episodes: [+m[2]!] }),
  },
  {
    // Season 2 Episode 4, Sezona 1 epizoda 3
    re: /\b(?:season|sezona|series)\s*(\d{1,2})\W*(?:episode|epizoda|ep)\s*(\d{1,3})\b/,
    format: 'season-episode-words',
    build: (m) => ({ season: +m[1]!, episodes: [+m[2]!] }),
  },
  {
    // 1. sezona, 3. epizoda / 2. sezona 4. del
    re: /\b(\d{1,2})\s*\.\s*sezona\W*(\d{1,3})\s*\.\s*(?:epizoda|del)\b/,
    format: 'season-episode-words',
    build: (m) => ({ season: +m[1]!, episodes: [+m[2]!] }),
  },
  {
    // Episode 7, Ep. 5, Episodes 3 & 4, Episodes 5-7, Epizoda 2, epizodi 3 in 4
    re: /\b(?:episodes?|epizod[aeio]?|eps?)\s*\.?\s*(\d{1,3})(?:\s*(?:-|–|&|and|in|to|do)\s*(\d{1,3}))?\b/,
    format: 'episode',
    build: (m) => ({ season: null, episodes: m[2] ? [+m[1]!, +m[2]] : [+m[1]!] }),
  },
  {
    // 3. del, 2. epizoda, 4. poglavje (Slovenian ordinal before the word)
    re: /\b(\d{1,3})\s*\.\s*(?:del|epizoda|poglavje|nadaljevanje)\b/,
    format: 'part',
    build: (m) => ({ season: null, episodes: [+m[1]!] }),
  },
  {
    // Part 3, Pt. 2, Chapter 6, Del 4, Poglavje 2
    re: /\b(?:part|pt|chapter|del|poglavje)\s*\.?\s*(\d{1,3})\b/,
    format: 'part',
    build: (m) => ({ season: null, episodes: [+m[1]!] }),
  },
  {
    // #6 (not #2024: years are not episodes)
    re: /#\s*(\d{1,3})\b/,
    format: 'hash-episode',
    build: (m) => ({ season: null, episodes: [+m[1]!] }),
  },
];

/** Lowercase, no diacritics, punctuation as spaces (keeps `#` and `.` for the patterns). */
function foldForParse(title: string): string {
  return foldText(cleanText(title)).replace(/[“”"„«»'’`|:;!?()[\]{}—–_~*,]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function words(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function stripWrappers(text: string): string {
  let prev = '';
  let out = ' ' + text + ' ';
  while (prev !== out) {
    prev = out;
    out = out.replace(WRAPPER_RE, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** The channel name repeated at the start of the title ("Reactors — The Last of Us …"). */
function stripChannel(text: string, channelName: string | null | undefined): string {
  const ch = words(foldText(channelName ?? ''));
  if (ch.length >= 3 && (text === ch || text.startsWith(ch + ' '))) return text.slice(ch.length).trim();
  return text;
}

export function parseEpisode(title: string): Sequence | null {
  const text = foldForParse(title);
  for (const p of SEQ_PATTERNS) {
    const m = text.match(p.re);
    if (m) return { format: p.format, token: m[0], ...p.build(m) };
  }
  return null;
}

export function parseSeriesTitle(title: string, channelName?: string | null): ParsedTitle {
  const text = foldForParse(title);
  let sequence: Sequence | null = null;
  let before = '';
  let rest = text;
  for (const p of SEQ_PATTERNS) {
    const m = text.match(p.re);
    if (m && m.index !== undefined) {
      sequence = { format: p.format, token: m[0], ...p.build(m) };
      before = text.slice(0, m.index);
      rest = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
      break;
    }
  }
  const clean = (s: string) => stripWrappers(stripChannel(words(s), channelName));
  const signature = clean(text);
  let base = sequence ? clean(before) : '';
  // Series name after the episode ("Episode 3 - The Last of Us") or too short before it.
  if (sequence && base.length < 3) base = clean(rest);
  if (!sequence) base = signature;
  return { base, sequence, signature };
}

/** Initials of a multi-word base: "the last of us" → "tlou". */
function initials(base: string): string {
  return base
    .split(' ')
    .filter(Boolean)
    .map((w) => w[0])
    .join('');
}

// ---------------------------------------------------------------------------
// Overrides (manual corrections)
// ---------------------------------------------------------------------------
export type GroupOverrideKind = 'merge' | 'split' | 'alias' | 'exclude';

export type GroupOverride = {
  id: string;
  kind: GroupOverrideKind;
  payload: {
    video_ids?: string[];
    title?: string;
    /** alias: per channel, series `from` is treated as `to`. */
    channel_key?: string;
    from?: string;
    to?: string;
  };
  created_at?: string;
};

export function normalizeOverrides(rows: readonly unknown[]): GroupOverride[] {
  const out: GroupOverride[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== 'string' || !['merge', 'split', 'alias', 'exclude'].includes(r.kind as string)) continue;
    const p = (r.payload && typeof r.payload === 'object' ? r.payload : {}) as GroupOverride['payload'];
    out.push({
      id: r.id,
      kind: r.kind as GroupOverrideKind,
      payload: {
        ...p,
        video_ids: Array.isArray(p.video_ids) ? p.video_ids.filter((x): x is string => typeof x === 'string') : undefined,
      },
      created_at: typeof r.created_at === 'string' ? r.created_at : undefined,
    });
  }
  return out.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));
}

/** Normalizes a series name the same way the parser does (for aliases typed by the user). */
export function normalizeSeriesName(name: string): string {
  return stripWrappers(words(foldText(cleanText(name))));
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------
export type GroupKind = 'series' | 'duplicate' | 'reupload' | 'manual';

export const GROUP_KIND_LABELS: Record<GroupKind, string> = {
  series: 'Serija',
  duplicate: 'Podvojeno na kanalu',
  reupload: 'Ponovno naloženo (več kanalov)',
  manual: 'Ročno',
};

export type VideoGroup = {
  id: string;
  kind: GroupKind;
  title: string;
  /** null when the members come from several channels. */
  channelKey: string | null;
  channelLabel: string;
  /** Folded series name (series groups), for aliases. */
  base: string | null;
  members: VideoRow[];
  reasons: string[];
  overrideIds: string[];
};

export type GroupingResult = {
  groups: VideoGroup[];
  /** video_id → group id */
  groupOf: Map<string, string>;
  byId: Map<string, VideoGroup>;
};

/** Series name for display: the words of `base` as written in a member title (keeps diacritics and case). */
function displayTitle(base: string, titles: readonly string[] = []): string {
  if (!base) return 'Povezani videi';
  const want = base.split(' ');
  for (const title of titles) {
    const raw = words(cleanText(title)).split(' ');
    const folded = raw.map((w) => foldText(w));
    for (let i = 0; i + want.length <= raw.length; i++) {
      if (want.every((w, j) => folded[i + j] === w)) {
        const found = raw.slice(i, i + want.length).join(' ');
        return found[0]!.toUpperCase() + found.slice(1);
      }
    }
  }
  return base[0]!.toUpperCase() + base.slice(1);
}

function episodeKey(v: VideoRow, minSeason: number): [number, number] | null {
  const s = parseEpisode(v.title);
  if (!s) return null;
  return [s.season ?? minSeason, s.episodes[0]!];
}

/** Episode order (season, episode), then publish date, then playlist position. */
export function sortGroupMembers(members: readonly VideoRow[]): VideoRow[] {
  const seasons = members.map((v) => parseEpisode(v.title)?.season).filter((s): s is number => typeof s === 'number');
  const minSeason = seasons.length ? Math.min(...seasons) : 0;
  const keyed = members.map((v) => ({ v, k: episodeKey(v, minSeason) }));
  return keyed
    .sort((a, b) => {
      if (a.k && b.k) return a.k[0] - b.k[0] || a.k[1] - b.k[1] || cmpDate(a.v, b.v) || cmpPos(a.v, b.v);
      if (a.k) return -1;
      if (b.k) return 1;
      return cmpDate(a.v, b.v) || cmpPos(a.v, b.v);
    })
    .map((x) => x.v);
}

function cmpDate(a: VideoRow, b: VideoRow): number {
  if (a.published_at_approx && b.published_at_approx) return a.published_at_approx.localeCompare(b.published_at_approx);
  if (a.published_at_approx) return -1;
  if (b.published_at_approx) return 1;
  return 0;
}
function cmpPos(a: VideoRow, b: VideoRow): number {
  return (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) || a.video_id.localeCompare(b.video_id);
}

const DUPLICATE_DURATION_TOLERANCE_S = 3;

/**
 * Builds the groups for the given (present) videos. Pure and deterministic: the same input gives
 * the same groups and ids, so a group id can live in the URL.
 */
export function buildGroups(videos: readonly VideoRow[], overrides: readonly GroupOverride[] = []): GroupingResult {
  const parsed = new Map<string, { ck: string; p: ParsedTitle }>();
  for (const v of videos) parsed.set(v.video_id, { ck: channelKey(v), p: parseSeriesTitle(v.title, v.channel_name) });

  // Aliases: manual ones first, then unambiguous initialisms ("TLOU" → "the last of us") per channel.
  const alias = new Map<string, { to: string; id: string; title?: string }>();
  for (const o of overrides) {
    if (o.kind !== 'alias' || !o.payload.channel_key || !o.payload.from || !o.payload.to) continue;
    alias.set(o.payload.channel_key + '\u001f' + normalizeSeriesName(o.payload.from), { to: normalizeSeriesName(o.payload.to), id: o.id, title: o.payload.title });
  }
  const basesByChannel = new Map<string, Set<string>>();
  for (const { ck, p } of parsed.values()) {
    if (!p.sequence || !p.base) continue;
    let set = basesByChannel.get(ck);
    if (!set) basesByChannel.set(ck, (set = new Set()));
    set.add(p.base);
  }
  const initialismAlias = new Map<string, string>();
  for (const [ck, bases] of basesByChannel) {
    const byInitials = new Map<string, string[]>();
    for (const b of bases) if (b.includes(' ')) byInitials.set(initials(b), [...(byInitials.get(initials(b)) ?? []), b]);
    for (const b of bases) {
      if (b.includes(' ') || b.length < 2 || b.length > 6 || !/^\p{L}+$/u.test(b)) continue;
      const candidates = byInitials.get(b);
      if (candidates?.length === 1) initialismAlias.set(ck + '\u001f' + b, candidates[0]!);
    }
  }
  const canonical = (ck: string, base: string): { base: string; aliasId?: string; aliasTitle?: string; initialism?: boolean } => {
    const manual = alias.get(ck + '\u001f' + base);
    if (manual) return { base: manual.to, aliasId: manual.id, aliasTitle: manual.title };
    const ini = initialismAlias.get(ck + '\u001f' + base);
    if (ini) return { base: ini, initialism: true };
    return { base };
  };

  const groups: VideoGroup[] = [];
  const taken = new Set<string>();

  // Series: same channel, same (canonical) series name, at least two numbered episodes/parts.
  const series = new Map<string, { ck: string; base: string; members: VideoRow[]; aliasIds: Set<string>; aliasTitle?: string; initialism: boolean }>();
  for (const v of videos) {
    const { ck, p } = parsed.get(v.video_id)!;
    if (!p.sequence || p.base.length < 2) continue;
    const c = canonical(ck, p.base);
    const key = ck + '\u001f' + c.base;
    let s = series.get(key);
    if (!s) series.set(key, (s = { ck, base: c.base, members: [], aliasIds: new Set(), initialism: false }));
    s.members.push(v);
    if (c.aliasId) s.aliasIds.add(c.aliasId);
    if (c.aliasTitle) s.aliasTitle = c.aliasTitle;
    if (c.initialism) s.initialism = true;
  }
  for (const [key, s] of series) {
    if (s.members.length < 2) continue;
    const reasons = ['isti kanal', 'zaporedje epizod ali delov'];
    if (s.aliasIds.size) reasons.push('ročni vzdevek serije');
    if (s.initialism) reasons.push('nedvoumna kratica');
    groups.push({
      id: 'series:' + hash64([key]),
      kind: 'series',
      title: s.aliasTitle || displayTitle(s.base, s.members.map((m) => m.title)),
      channelKey: s.ck,
      channelLabel: channelLabel(s.members[0]!),
      base: s.base,
      members: sortGroupMembers(s.members),
      reasons,
      overrideIds: [...s.aliasIds],
    });
    s.members.forEach((v) => taken.add(v.video_id));
  }

  // Same-channel duplicates: same title without wrapper words, no episode number.
  const dupes = new Map<string, VideoRow[]>();
  for (const v of videos) {
    if (taken.has(v.video_id)) continue;
    const { ck, p } = parsed.get(v.video_id)!;
    if (p.sequence || p.signature.length < 4) continue;
    const key = ck + '\u001f' + p.signature;
    dupes.set(key, [...(dupes.get(key) ?? []), v]);
  }
  for (const [key, members] of dupes) {
    if (members.length < 2) continue;
    groups.push({
      id: 'dup:' + hash64([key]),
      kind: 'duplicate',
      title: members[0]!.title || 'Podvojeni videi',
      channelKey: parsed.get(members[0]!.video_id)!.ck,
      channelLabel: channelLabel(members[0]!),
      base: null,
      members: sortGroupMembers(members),
      reasons: ['isti kanal', 'enak naslov brez dodatkov (reaction, official …)'],
      overrideIds: [],
    });
    members.forEach((v) => taken.add(v.video_id));
  }

  // Re-uploads across channels: the exact same title and the same length (±3 s). Reaction videos of
  // the same trailer share a title but not the length, so they are not grouped (toolbox fixture).
  const exact = new Map<string, VideoRow[]>();
  for (const v of videos) {
    if (taken.has(v.video_id) || v.duration_s === null) continue;
    const t = words(foldText(cleanText(v.title)));
    if (t.length < 4) continue;
    exact.set(t, [...(exact.get(t) ?? []), v]);
  }
  for (const [t, list] of exact) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.duration_s! - b.duration_s!);
    let cluster: VideoRow[] = [sorted[0]!];
    const flush = () => {
      const channels = new Set(cluster.map((v) => parsed.get(v.video_id)!.ck));
      if (cluster.length >= 2 && channels.size >= 2) {
        groups.push({
          id: 'reup:' + hash64([t, String(cluster[0]!.duration_s)]),
          kind: 'reupload',
          title: cluster[0]!.title,
          channelKey: null,
          channelLabel: `${channels.size} kanali`,
          base: null,
          members: sortGroupMembers(cluster),
          reasons: ['enak naslov', 'enako trajanje (±3 s)', 'različni kanali'],
          overrideIds: [],
        });
        cluster.forEach((v) => taken.add(v.video_id));
      }
    };
    for (const v of sorted.slice(1)) {
      if (v.duration_s! - cluster[cluster.length - 1]!.duration_s! <= DUPLICATE_DURATION_TOLERANCE_S) cluster.push(v);
      else {
        flush();
        cluster = [v];
      }
    }
    flush();
  }

  // Manual corrections, in the order they were made.
  const byVideo = new Map(videos.map((v) => [v.video_id, v]));
  let current = groups;
  const removeIds = (ids: Set<string>) => {
    current = current.map((g) => (g.members.some((m) => ids.has(m.video_id)) ? { ...g, members: g.members.filter((m) => !ids.has(m.video_id)) } : g));
  };
  for (const o of overrides) {
    if (o.kind === 'alias') continue;
    const ids = new Set((o.payload.video_ids ?? []).filter((id) => byVideo.has(id)));
    if (!ids.size) continue;
    removeIds(ids);
    if (o.kind === 'exclude' || ids.size < 2) continue;
    const members = [...ids].map((id) => byVideo.get(id)!);
    const channels = new Set(members.map((v) => parsed.get(v.video_id)!.ck));
    const first = sortGroupMembers(members)[0]!;
    current.push({
      id: `${o.kind}:${o.id}`,
      kind: 'manual',
      title: cleanText(o.payload.title) || displayTitle(parsed.get(first.video_id)!.p.base, [first.title]) || first.title,
      channelKey: channels.size === 1 ? [...channels][0]! : null,
      channelLabel: channels.size === 1 ? channelLabel(first) : `${channels.size} kanali`,
      base: null,
      members: sortGroupMembers(members),
      reasons: [o.kind === 'merge' ? 'ročno združeno' : 'ročno razdeljeno'],
      overrideIds: [o.id],
    });
  }

  const final = current
    .filter((g) => g.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length || a.title.localeCompare(b.title, 'sl') || a.id.localeCompare(b.id));
  const groupOf = new Map<string, string>();
  for (const g of final) for (const m of g.members) groupOf.set(m.video_id, g.id);
  return { groups: final, groupOf, byId: new Map(final.map((g) => [g.id, g])) };
}

// ---------------------------------------------------------------------------
// Diagnostics (orphaned corrections are shown in Kakovost, never an error)
// ---------------------------------------------------------------------------
export type OverrideDiagnostic = { override: GroupOverride; missingIds: string[]; stale: boolean };

export function overrideDiagnostics(overrides: readonly GroupOverride[], presentVideos: readonly VideoRow[]): OverrideDiagnostic[] {
  const present = new Set(presentVideos.map((v) => v.video_id));
  const basesByChannel = new Map<string, Set<string>>();
  for (const v of presentVideos) {
    const ck = channelKey(v);
    const p = parseSeriesTitle(v.title, v.channel_name);
    if (!p.sequence) continue;
    let set = basesByChannel.get(ck);
    if (!set) basesByChannel.set(ck, (set = new Set()));
    set.add(p.base);
  }
  return overrides.map((o) => {
    if (o.kind === 'alias') {
      const stale = !basesByChannel.get(o.payload.channel_key ?? '')?.has(normalizeSeriesName(o.payload.from ?? ''));
      return { override: o, missingIds: [], stale };
    }
    const missingIds = (o.payload.video_ids ?? []).filter((id) => !present.has(id));
    return { override: o, missingIds, stale: missingIds.length > 0 };
  });
}

// ---------------------------------------------------------------------------
// Group actions: keep one, mark the others for deletion
// ---------------------------------------------------------------------------
export type KeepMode = 'earliest' | 'newest' | 'most_viewed';

export const KEEP_MODE_LABELS: Record<KeepMode, string> = {
  earliest: 'Obdrži najzgodnejšega',
  newest: 'Obdrži najnovejšega',
  most_viewed: 'Obdrži najbolj gledanega',
};

/**
 * earliest/newest: by episode order when the group has numbered episodes, otherwise by publish date
 * (the old hub returned nothing without episode numbers). most_viewed: highest view count.
 */
export function chooseGroupWinner(group: Pick<VideoGroup, 'members'>, mode: KeepMode): VideoRow | null {
  const m = group.members;
  if (!m.length) return null;
  if (mode === 'most_viewed') {
    const known = m.filter((v) => v.view_count !== null);
    if (!known.length) return null;
    return [...known].sort((a, b) => b.view_count! - a.view_count! || cmpPos(a, b))[0]!;
  }
  const withSeq = m.filter((v) => parseEpisode(v.title));
  if (withSeq.length) {
    const ordered = sortGroupMembers(withSeq);
    return mode === 'earliest' ? ordered[0]! : ordered[ordered.length - 1]!;
  }
  const dated = m.filter((v) => v.published_at_approx);
  if (!dated.length) return null;
  const ordered = [...dated].sort((a, b) => cmpDate(a, b) || cmpPos(a, b));
  return mode === 'earliest' ? ordered[0]! : ordered[ordered.length - 1]!;
}

/** Protected videos and decisions the user made are never changed by a group action. */
export function groupActionExempt(v: Pick<VideoRow, 'protected' | 'decision' | 'decision_source'>): boolean {
  return v.protected || (v.decision !== 'undecided' && v.decision_source === 'manual');
}

export type GroupKeepPlan = { winner: VideoRow | null; keep: VideoRow[]; delete: VideoRow[]; exempt: VideoRow[]; unchanged: VideoRow[] };

export function planGroupKeep(group: Pick<VideoGroup, 'members'>, mode: KeepMode): GroupKeepPlan {
  const winner = chooseGroupWinner(group, mode);
  const plan: GroupKeepPlan = { winner, keep: [], delete: [], exempt: [], unchanged: [] };
  if (!winner) return plan;
  for (const v of group.members) {
    if (groupActionExempt(v)) plan.exempt.push(v);
    else if (v.video_id === winner.video_id) (v.decision === 'keep' ? plan.unchanged : plan.keep).push(v);
    else (v.decision === 'delete' ? plan.unchanged : plan.delete).push(v);
  }
  return plan;
}

export type GroupStats = { count: number; durationS: number; decisions: Record<'undecided' | 'keep' | 'maybe' | 'delete', number>; protected: number };

export function groupStats(group: Pick<VideoGroup, 'members'>): GroupStats {
  const s: GroupStats = { count: group.members.length, durationS: 0, decisions: { undecided: 0, keep: 0, maybe: 0, delete: 0 }, protected: 0 };
  for (const v of group.members) {
    s.durationS += v.duration_s ?? 0;
    s.decisions[v.decision]++;
    if (v.protected) s.protected++;
  }
  return s;
}

/** Tags of all members (for the group detail). */
export function groupTags(group: Pick<VideoGroup, 'members'>): string[] {
  return normalizeTags(group.members.flatMap((v) => v.tags));
}
