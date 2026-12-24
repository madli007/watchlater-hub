import { z } from 'zod';
import { channelKey, channelLabel } from './channel';
import type { Decision } from './decision';
import { normalizeSeriesName, WRAPPER_TERMS, type GroupingResult } from './grouping';
import { keywordNeedle, wordList, wordText } from './rules';
import { cleanText, foldText } from './text';
import type { VideoRow } from './video';

/**
 * Topics (franchise, world, theme). Membership is computed from the definition, never stored:
 * phrases in the title, channels, series (by name, on every channel) and manual corrections.
 * Every membership keeps its reasons. Tags are deliberately not read: a rule could tag by topic
 * and the tag would feed the topic again.
 */
export const topicConfigSchema = z.object({
  /** Whole words or phrases in the title, `word*` = prefix (as in rules). */
  phrases: wordList(50),
  /** Cancel a phrase match only; channels, series and manual additions stay. */
  negative: wordList(50),
  channels: wordList(50),
  channelLabels: z.record(z.string(), z.string()).catch({}),
  /** Series names as in VideoGroup.base (group ids differ per channel and change with an alias). */
  series: wordList(100).transform((list) => [...new Set(list.map(normalizeSeriesName).filter(Boolean))]),
});
export type TopicConfig = z.infer<typeof topicConfigSchema>;
export type Topic = { id: string; name: string; config: TopicConfig; created_at?: string; updated_at?: string };
export type TopicOverride = { topic_id: string; video_id: string; kind: 'include' | 'exclude' };

export const emptyTopicConfig = (): TopicConfig => topicConfigSchema.parse({});

export function normalizeTopic(value: unknown): Topic | null {
  const r = z
    .object({ id: z.string(), name: z.string(), config: z.unknown(), created_at: z.string().optional(), updated_at: z.string().optional() })
    .safeParse(value);
  if (!r.success) return null;
  return { ...r.data, config: topicConfigSchema.parse(r.data.config && typeof r.data.config === 'object' ? r.data.config : {}) };
}

export function normalizeTopicOverride(value: unknown): TopicOverride | null {
  const r = z.object({ topic_id: z.string(), video_id: z.string(), kind: z.enum(['include', 'exclude']) }).safeParse(value);
  return r.success ? r.data : null;
}

/** A topic without conditions is fine only while it has manual corrections. */
export function validateTopic(t: Pick<Topic, 'name' | 'config'>, manualCount = 0): string[] {
  const errors: string[] = [];
  if (!cleanText(t.name)) errors.push('Tematika potrebuje ime.');
  if (!manualCount && !t.config.phrases.length && !t.config.channels.length && !t.config.series.length) errors.push('Dodaj vsaj en izraz, kanal ali serijo.');
  if (t.config.phrases.length > 50 || t.config.negative.length > 50) errors.push('Največ 50 izrazov.');
  if (t.config.channels.length > 50 || t.config.series.length > 100) errors.push('Največ 50 kanalov in 100 serij.');
  return errors;
}

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------
export type TopicReason = { kind: 'phrase' | 'channel' | 'series' | 'manual'; value: string };
export type TopicHit = { topicId: string; reasons: TopicReason[] };

export type TopicAssignment = {
  /** video id → topic ids (what filters and rules use) */
  topicsOf: Map<string, string[]>;
  /** video id → topics with every reason */
  hits: Map<string, TopicHit[]>;
  /** topic id → video ids */
  byTopic: Map<string, string[]>;
};

export const REASON_LABELS: Record<TopicReason['kind'], string> = { phrase: 'izraz', channel: 'kanal', series: 'serija', manual: 'ročno' };

const titleCache = new WeakMap<object, { title: string; text: string }>();
function titleText(v: Pick<VideoRow, 'title'>): string {
  let c = titleCache.get(v);
  if (!c || c.title !== v.title) titleCache.set(v, (c = { title: v.title, text: wordText(v.title) }));
  return c.text;
}

type IndexedPhrase = { topic: number; phrase: string; needle: string; negative: boolean };

/** Phrases by first word (single `word*` by first letter), so a title is compared only with phrases that can match it. */
function indexPhrases(topics: readonly Topic[]) {
  const byWord = new Map<string, IndexedPhrase[]>();
  const byLetter = new Map<string, IndexedPhrase[]>();
  topics.forEach((t, topic) => {
    for (const [list, negative] of [[t.config.phrases, false], [t.config.negative, true]] as const) {
      for (const phrase of list) {
        const needle = keywordNeedle(phrase);
        if (!needle) continue;
        const entry = { topic, phrase, needle, negative };
        // The first word is complete unless the phrase is a single `word*`.
        const end = needle.indexOf(' ', 1);
        const [map, key] = end < 0 ? [byLetter, needle.charAt(1)] : [byWord, needle.slice(1, end)];
        if (map.has(key)) map.get(key)!.push(entry);
        else map.set(key, [entry]);
      }
    }
  });
  return { byWord, byLetter };
}

export function assignTopics(
  videos: readonly VideoRow[],
  topics: readonly Topic[],
  overrides: readonly TopicOverride[],
  grouping: Pick<GroupingResult, 'groupOf' | 'byId'>,
): TopicAssignment {
  const out: TopicAssignment = { topicsOf: new Map(), hits: new Map(), byTopic: new Map(topics.map((t) => [t.id, []])) };
  if (!topics.length) return out;
  const { byWord, byLetter } = indexPhrases(topics);
  const push = <K>(m: Map<K, number[]>, k: K, i: number) => (m.has(k) ? m.get(k)!.push(i) : m.set(k, [i]));
  const byChannel = new Map<string, number[]>();
  const bySeries = new Map<string, number[]>();
  topics.forEach((t, i) => {
    for (const c of new Set(t.config.channels)) push(byChannel, c, i);
    for (const s of new Set(t.config.series)) push(bySeries, s, i);
  });
  const index = new Map(topics.map((t, i) => [t.id, i]));
  const manual = new Map<string, TopicOverride[]>();
  for (const o of overrides) {
    if (!index.has(o.topic_id)) continue;
    if (manual.has(o.video_id)) manual.get(o.video_id)!.push(o);
    else manual.set(o.video_id, [o]);
  }

  for (const v of videos) {
    const found = new Map<number, TopicReason[]>();
    const add = (i: number, r: TopicReason) => (found.has(i) ? found.get(i)!.push(r) : found.set(i, [r]));
    const text = titleText(v);
    const cancelled = new Set<number>();
    const phraseHits: IndexedPhrase[] = [];
    const test = (e: IndexedPhrase) => {
      if (!text.includes(e.needle)) return;
      if (e.negative) cancelled.add(e.topic);
      else phraseHits.push(e);
    };
    const words = new Set(text.trim().split(' '));
    for (const w of words) byWord.get(w)?.forEach(test);
    if (byLetter.size) for (const c of new Set([...words].map((w) => w.charAt(0)))) byLetter.get(c)?.forEach(test);
    for (const e of phraseHits) if (!cancelled.has(e.topic)) add(e.topic, { kind: 'phrase', value: e.phrase });
    if (byChannel.size) byChannel.get(channelKey(v))?.forEach((i) => add(i, { kind: 'channel', value: channelLabel(v) }));
    if (bySeries.size) {
      const g = grouping.byId.get(grouping.groupOf.get(v.video_id) ?? '');
      if (g?.kind === 'series' && g.base) bySeries.get(g.base)?.forEach((i) => add(i, { kind: 'series', value: g.title }));
    }
    for (const o of manual.get(v.video_id) ?? []) {
      const i = index.get(o.topic_id)!;
      if (o.kind === 'exclude') found.delete(i);
      else found.set(i, [{ kind: 'manual', value: 'dodano ročno' }, ...(found.get(i) ?? [])]);
    }
    if (!found.size) continue;
    const hits = [...found].sort((a, b) => a[0] - b[0]).map(([i, reasons]) => ({ topicId: topics[i]!.id, reasons }));
    out.hits.set(v.video_id, hits);
    out.topicsOf.set(v.video_id, hits.map((h) => h.topicId));
    for (const h of hits) out.byTopic.get(h.topicId)!.push(v.video_id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Numbers for the list, statistics and data quality
// ---------------------------------------------------------------------------
export type TopicRow = { id: string; name: string; count: number; seconds: number; decisions: Record<Decision, number> };
export type TopicStats = { rows: TopicRow[]; total: number; covered: number; multiple: number };

/** Present videos only. A video in several topics counts in each of them. */
export function topicStats(videos: readonly VideoRow[], topics: readonly Topic[], topicsOf: ReadonlyMap<string, readonly string[]>): TopicStats {
  const rows = new Map<string, TopicRow>(
    topics.map((t) => [t.id, { id: t.id, name: t.name, count: 0, seconds: 0, decisions: { undecided: 0, keep: 0, maybe: 0, delete: 0 } }]),
  );
  let total = 0;
  let covered = 0;
  let multiple = 0;
  for (const v of videos) {
    if (!v.present) continue;
    total++;
    const ids = topicsOf.get(v.video_id) ?? [];
    if (ids.length) covered++;
    if (ids.length > 1) multiple++;
    for (const id of ids) {
      const r = rows.get(id);
      if (!r) continue;
      r.count++;
      r.seconds += v.duration_s ?? 0;
      r.decisions[v.decision]++;
    }
  }
  return { rows: [...rows.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'sl')), total, covered, multiple };
}

export type TopicDiagnostic = { topic: Topic; missingVideos: string[]; missingSeries: string[] };

/** Corrections of videos that left the list and series that no longer exist. */
export function topicDiagnostics(
  topics: readonly Topic[],
  overrides: readonly TopicOverride[],
  videos: readonly VideoRow[],
  grouping: Pick<GroupingResult, 'groups'>,
): TopicDiagnostic[] {
  const present = new Set(videos.filter((v) => v.present).map((v) => v.video_id));
  const bases = new Set(grouping.groups.filter((g) => g.kind === 'series').map((g) => g.base));
  return topics
    .map((topic) => ({
      topic,
      missingVideos: overrides.filter((o) => o.topic_id === topic.id && !present.has(o.video_id)).map((o) => o.video_id),
      missingSeries: topic.config.series.filter((s) => !bases.has(s)),
    }))
    .filter((d) => d.missingVideos.length || d.missingSeries.length);
}

// ---------------------------------------------------------------------------
// Suggestions (never applied without the user)
// ---------------------------------------------------------------------------
/** Abbreviations that are ordinary words ("GOT", "DC") are left out on purpose. */
export const TOPIC_PRESETS: { name: string; phrases: string[]; negative?: string[] }[] = [
  {
    name: 'Marvel',
    phrases: ['marvel', 'MCU', 'avengers', 'avenger', 'iron man', 'ironman', 'captain america', 'thor', 'loki', 'hulk', 'she-hulk', 'black widow', 'black panther', 'wakanda', 'spider-man', 'spiderman', 'doctor strange', 'dr strange', 'ant-man', 'guardians of the galaxy', 'thanos', 'wandavision', 'agatha all along', 'moon knight', 'ms marvel', 'secret invasion', 'eternals', 'shang-chi', 'hawkeye', 'daredevil', 'punisher', 'jessica jones', 'luke cage', 'deadpool', 'wolverine', 'x-men', 'fantastic four', 'thunderbolts'],
  },
  {
    name: 'Vojna zvezd',
    phrases: ['star wars', 'mandalorian', 'grogu', 'jedi', 'sith', 'ahsoka', 'andor', 'obi-wan', 'clone wars', 'bad batch', 'acolyte', 'book of boba fett', 'boba fett', 'darth vader', 'darth maul', 'skywalker', 'skeleton crew', 'rogue one', 'vojna zvezd'],
  },
  {
    name: 'Igra prestolov',
    phrases: ['game of thrones', 'house of the dragon', 'hotd', 'westeros', 'targaryen', 'targaryens', 'a song of ice and fire', 'asoiaf', 'daenerys', 'jon snow', 'knight of the seven kingdoms', 'igra prestolov', 'hiša zmaja'],
  },
  { name: 'Zvezdna vrata', phrases: ['stargate', 'SG-1', 'zvezdna vrata'] },
  { name: 'The Last of Us', phrases: ['the last of us', 'last of us', 'tlou'] },
  {
    name: 'Tolkien',
    phrases: ['lord of the rings', 'lotr', 'rings of power', 'hobbit', 'tolkien', 'gandalf', 'sauron', 'middle-earth', 'silmarillion', 'gospodar prstanov', 'hobit'],
  },
  {
    name: 'DC',
    phrases: ['DCEU', 'DCU', 'DC comics', 'DC studios', 'batman', 'superman', 'supergirl', 'joker', 'harley quinn', 'peacemaker', 'wonder woman', 'aquaman', 'justice league', 'gotham', 'black adam', 'shazam', 'suicide squad'],
  },
  { name: 'Harry Potter', phrases: ['harry potter', 'hogwarts', 'voldemort', 'dumbledore', 'fantastic beasts'] },
  { name: 'Doctor Who', phrases: ['doctor who', 'dr who', 'tardis', 'daleks'] },
  { name: 'Šah', phrases: ['šah', 'chess', 'chessboxing', 'grandmaster', 'magnus carlsen', 'hikaru nakamura', 'stockfish', 'šahovski', 'šahovska', 'velemojster'] },
];

export type TopicSuggestion = { name: string; source: 'preset' | 'series' | 'phrase'; config: TopicConfig; count: number; channels: number };

const STOP = new Set(
  `a an and are as at be but by do does for from he her his how i if in into is it its me my no not of off on one or our out she so that the their them they this to up us was we what when who why will with you your
   s t m re ve ll d
   in je na se za z s po pri kako kaj kdo ne pa ob od do iz ki smo sem si so ali tudi moj moja
   first time watching watch watches movie film show series season episode ep part chapter finale trailer teaser clip clips scene scenes ending spoilers spoiler discussion commentary
   live stream podcast highlights shorts short new best worst great bad good top every all more most ever just got get
   sezona epizoda del poglavje serija napovednik v živo zivo nov nova novo prvi prva prvič prvic
   wife husband girlfriend boyfriend group chronological order private deleted zasebni izbrisani videoposnetek ${WRAPPER_TERMS.join(' ')}`
    .split(/\s+/)
    .map((w) => foldText(w))
    .filter(Boolean),
);
const meaningful = (w: string) => w.length > 1 && !STOP.has(w) && !/^\d/.test(w) && !/^(?:s|e|ep|pt)\d+/.test(w);

/** Built-in topics that match something and are not used yet. */
export function presetSuggestions(videos: readonly VideoRow[], topics: readonly Topic[], grouping: Pick<GroupingResult, 'groupOf' | 'byId'>): TopicSuggestion[] {
  const used = new Set(topics.map((t) => foldText(t.name)));
  const candidates: Topic[] = TOPIC_PRESETS.filter((p) => !used.has(foldText(p.name))).map((p) => ({ id: p.name, name: p.name, config: topicConfigSchema.parse(p) }));
  const present = videos.filter((v) => v.present);
  const byId = new Map(present.map((v) => [v.video_id, v]));
  const { byTopic } = assignTopics(present, candidates, [], grouping);
  return candidates
    .map((t) => {
      const ids = byTopic.get(t.id)!;
      return { name: t.name, source: 'preset' as const, config: t.config, count: ids.length, channels: new Set(ids.map((id) => channelKey(byId.get(id)!))).size };
    })
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count);
}

/**
 * "Maybe a topic?" from the user's own list: series present on several channels and frequent phrases
 * of titles that are in no topic yet. `skip` holds phrases already offered elsewhere.
 */
export function suggestTopics(
  videos: readonly VideoRow[],
  grouping: Pick<GroupingResult, 'groups'>,
  topicsOf: ReadonlyMap<string, readonly string[]>,
  opts: { minVideos?: number; limit?: number; skip?: readonly string[] } = {},
): TopicSuggestion[] {
  const min = opts.minVideos ?? 8;
  const open = videos.filter((v) => v.present && !v.is_unavailable && !topicsOf.has(v.video_id));
  const openIds = new Set(open.map((v) => v.video_id));
  const out: (TopicSuggestion & { text: string })[] = [];
  const skip = (opts.skip ?? []).map((p) => wordText(p.replace(/\*+$/, '')));
  const nameOf = (text: string) => text.replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());
  const taken = (text: string) => {
    const t = ` ${text} `;
    return skip.some((s) => s.trim() && (t.includes(s) || s.includes(t))) || out.some((o) => t.includes(` ${o.text} `) || ` ${o.text} `.includes(t));
  };

  const series = new Map<string, { title: string; count: number; channels: number }>();
  for (const g of grouping.groups) {
    if (g.kind !== 'series' || !g.base || !g.base.split(' ').some(meaningful)) continue;
    const n = g.members.filter((m) => openIds.has(m.video_id)).length;
    if (!n) continue;
    const e = series.get(g.base) ?? { title: g.title, count: 0, channels: 0 };
    e.count += n;
    e.channels++;
    series.set(g.base, e);
  }
  for (const [base, e] of [...series].sort((a, b) => b[1].count - a[1].count)) {
    if (e.count < min || e.channels < 2 || taken(base)) continue;
    out.push({ name: e.title, source: 'series', config: topicConfigSchema.parse({ phrases: [base], series: [base] }), count: e.count, channels: e.channels, text: base });
  }

  const grams = new Map<string, { count: number; channels: Set<string> }>();
  for (const v of open) {
    const w = titleText(v).trim().split(' ');
    const seen = new Set<string>();
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i + n <= w.length; i++) if (meaningful(w[i]!) && meaningful(w[i + n - 1]!)) seen.add(w.slice(i, i + n).join(' '));
    }
    for (const g of seen) {
      let e = grams.get(g);
      if (!e) grams.set(g, (e = { count: 0, channels: new Set() }));
      e.count++;
      e.channels.add(channelKey(v));
    }
  }
  const frequent = [...grams].filter(([, e]) => e.count >= min && e.channels.size >= 2);
  // Prefer "squid game season" only if it is nearly as frequent as "squid game".
  frequent.sort((a, b) => b[1].count - a[1].count || b[0].length - a[0].length);
  for (const [text, e] of frequent) {
    if (taken(text)) continue;
    out.push({ name: nameOf(text), source: 'phrase', config: topicConfigSchema.parse({ phrases: [text] }), count: e.count, channels: e.channels.size, text });
  }
  return out
    .sort((a, b) => b.count - a.count)
    .slice(0, opts.limit ?? 12)
    .map(({ name, source, config, count, channels }) => ({ name, source, config, count, channels }));
}
