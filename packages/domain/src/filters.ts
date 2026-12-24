import { z } from 'zod';
import { AGE_BUCKETS, ageBucket, ageInDays, type AgeBucketKey } from './age';
import { channelKey } from './channel';
import { DECISIONS, type Decision } from './decision';
import { foldText } from './text';
import type { VideoRow } from './video';

export const SORT_KEYS = ['playlist', 'playlist-desc', 'oldest', 'newest', 'shortest', 'longest', 'views', 'title', 'channel', 'score'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export const SORT_LABELS: Record<SortKey, string> = {
  playlist: 'Vrstni red seznama',
  'playlist-desc': 'Seznam obrnjeno',
  oldest: 'Najstarejši',
  newest: 'Najnovejši',
  shortest: 'Najkrajši',
  longest: 'Najdaljši',
  views: 'Največ ogledov',
  title: 'Naslov',
  channel: 'Kanal',
  score: 'Ocena čiščenja',
};

const AGE_KEYS = [...AGE_BUCKETS.map((b) => b.key), 'unknown'] as unknown as [AgeBucketKey, ...AgeBucketKey[]];
const tri = z.enum(['all', 'yes', 'no']);
const num = z.number().finite().nonnegative().nullable();

/** Filters as stored in saved views and the URL. Unknown or broken values fall back to defaults. */
export const filtersSchema = z.object({
  q: z.string().max(200).catch(''),
  decisions: z.array(z.enum(DECISIONS)).catch([]),
  channel: z.string().max(300).nullable().catch(null),
  tag: z.string().max(100).nullable().catch(null),
  durMin: num.catch(null),
  durMax: num.catch(null),
  age: z.enum(AGE_KEYS).nullable().catch(null),
  viewsMin: num.catch(null),
  viewsMax: num.catch(null),
  availability: z.enum(['all', 'available', 'unavailable']).catch('all'),
  note: tri.catch('all'),
  protection: tri.catch('all'),
  latest: z.boolean().catch(false),
  presence: z.enum(['present', 'absent', 'all']).catch('present'),
  /** watch_progress_pct ≥ threshold (FilterContext.watchedThreshold). */
  watched: z.boolean().catch(false),
  /** Cleanup score at least … (needs FilterContext.scores). */
  scoreMin: num.catch(null),
  /** Month (YYYY-MM) of the import that first contained the video (needs FilterContext.importDays). */
  added: z.string().regex(/^\d{4}-\d{2}$/).nullable().catch(null),
  /** Series/group id (needs FilterContext.groupOf). */
  group: z.string().max(200).nullable().catch(null),
  /** Topic id (needs FilterContext.topicsOf). */
  topic: z.string().max(100).nullable().catch(null),
  sort: z.enum(SORT_KEYS).catch('playlist'),
});

export type Filters = z.infer<typeof filtersSchema>;

export const DEFAULT_FILTERS: Filters = filtersSchema.parse({});

export function normalizeFilters(value: unknown): Filters {
  const obj = value && typeof value === 'object' ? value : {};
  return filtersSchema.parse(obj);
}

/** Number of filters that differ from the defaults (sort does not count). */
export function activeFilterCount(f: Filters): number {
  let n = 0;
  for (const key of Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]) {
    if (key === 'sort') continue;
    if (JSON.stringify(f[key]) !== JSON.stringify(DEFAULT_FILTERS[key])) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// URL (hash query) round trip
// ---------------------------------------------------------------------------
const NUM_KEYS = ['durMin', 'durMax', 'viewsMin', 'viewsMax'] as const;

export function filtersToParams(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.decisions.length) p.set('d', f.decisions.join(','));
  if (f.channel) p.set('ch', f.channel);
  if (f.tag) p.set('tag', f.tag);
  for (const k of NUM_KEYS) if (f[k] !== null) p.set(k, String(f[k]));
  if (f.age) p.set('age', f.age);
  if (f.availability !== 'all') p.set('av', f.availability);
  if (f.note !== 'all') p.set('note', f.note);
  if (f.protection !== 'all') p.set('prot', f.protection);
  if (f.latest) p.set('new', '1');
  if (f.presence !== 'present') p.set('pres', f.presence);
  if (f.watched) p.set('w', '1');
  if (f.scoreMin !== null) p.set('score', String(f.scoreMin));
  if (f.added) p.set('added', f.added);
  if (f.group) p.set('grp', f.group);
  if (f.topic) p.set('topic', f.topic);
  if (f.sort !== 'playlist') p.set('sort', f.sort);
  return p;
}

export function filtersFromParams(p: URLSearchParams): Filters {
  const numOrNull = (v: string | null) => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return normalizeFilters({
    q: p.get('q') ?? '',
    decisions: (p.get('d') ?? '').split(',').filter(Boolean),
    channel: p.get('ch'),
    tag: p.get('tag'),
    durMin: numOrNull(p.get('durMin')),
    durMax: numOrNull(p.get('durMax')),
    viewsMin: numOrNull(p.get('viewsMin')),
    viewsMax: numOrNull(p.get('viewsMax')),
    age: p.get('age'),
    availability: p.get('av') ?? 'all',
    note: p.get('note') ?? 'all',
    protection: p.get('prot') ?? 'all',
    latest: p.get('new') === '1',
    presence: p.get('pres') ?? 'present',
    watched: p.get('w') === '1',
    scoreMin: numOrNull(p.get('score')),
    added: p.get('added'),
    group: p.get('grp'),
    topic: p.get('topic'),
    sort: p.get('sort') ?? 'playlist',
  });
}

/** True if the URL carries any filter (then the default saved view is not applied). */
export function paramsHaveFilters(p: URLSearchParams): boolean {
  return filtersToParams(filtersFromParams(p)).size > 0;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------
export type FilterContext = {
  /** Today as YYYY-MM-DD (passed in so tests are deterministic). */
  today: string;
  latestImportId: string | null;
  /** watch_progress_pct at or above counts as watched (default 90). */
  watchedThreshold?: number;
  scores?: ReadonlyMap<string, { score: number }>;
  /** import id → YYYY-MM-DD of its commit */
  importDays?: ReadonlyMap<string, string>;
  /** video id → group id */
  groupOf?: ReadonlyMap<string, string>;
  /** video id → topic ids */
  topicsOf?: ReadonlyMap<string, readonly string[]>;
};

const searchCache = new WeakMap<VideoRow, string>();
function searchText(v: VideoRow): string {
  let s = searchCache.get(v);
  if (s === undefined) {
    s = foldText([v.title, v.channel_name, v.channel_handle, v.note, ...v.tags, ...v.rule_tags, v.video_id].filter(Boolean).join(' \u0001 '));
    searchCache.set(v, s);
  }
  return s;
}

export function isFromLatestImport(v: VideoRow, latestImportId: string | null): boolean {
  return latestImportId !== null && v.first_seen_import === latestImportId;
}

export function matchVideo(v: VideoRow, f: Filters, ctx: FilterContext, terms: string[]): boolean {
  if (f.presence === 'present' && !v.present) return false;
  if (f.presence === 'absent' && v.present) return false;
  if (f.decisions.length && !f.decisions.includes(v.decision)) return false;
  if (f.latest && !isFromLatestImport(v, ctx.latestImportId)) return false;
  if (f.channel && channelKey(v) !== f.channel) return false;
  if (f.tag && !v.tags.some((t) => t.toLowerCase() === f.tag!.toLowerCase()) && !v.rule_tags.some((t) => t.toLowerCase() === f.tag!.toLowerCase())) return false;
  if (f.watched && (v.watch_progress_pct === null || v.watch_progress_pct < (ctx.watchedThreshold ?? 90))) return false;
  if (f.scoreMin !== null && (ctx.scores?.get(v.video_id)?.score ?? 0) < f.scoreMin) return false;
  if (f.added) {
    const d = v.first_seen_import ? ctx.importDays?.get(v.first_seen_import) : undefined;
    if (!d || d.slice(0, 7) !== f.added) return false;
  }
  if (f.group && ctx.groupOf?.get(v.video_id) !== f.group) return false;
  if (f.topic && !ctx.topicsOf?.get(v.video_id)?.includes(f.topic)) return false;
  if (f.availability === 'available' && v.is_unavailable) return false;
  if (f.availability === 'unavailable' && !v.is_unavailable) return false;
  if (f.note === 'yes' && !v.note.trim()) return false;
  if (f.note === 'no' && v.note.trim()) return false;
  if (f.protection === 'yes' && !v.protected) return false;
  if (f.protection === 'no' && v.protected) return false;
  if (f.durMin !== null || f.durMax !== null) {
    if (v.duration_s === null) return false;
    const minutes = v.duration_s / 60;
    if (f.durMin !== null && minutes < f.durMin) return false;
    if (f.durMax !== null && minutes > f.durMax) return false;
  }
  if (f.viewsMin !== null || f.viewsMax !== null) {
    if (v.view_count === null) return false;
    if (f.viewsMin !== null && v.view_count < f.viewsMin) return false;
    if (f.viewsMax !== null && v.view_count > f.viewsMax) return false;
  }
  if (f.age && ageBucket(ageInDays(v.published_at_approx, ctx.today)) !== f.age) return false;
  if (terms.length) {
    const text = searchText(v);
    for (const t of terms) if (!text.includes(t)) return false;
  }
  return true;
}

function cmpNullable(a: number | string | null, b: number | string | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'string' && typeof b === 'string') return dir * a.localeCompare(b, 'sl');
  return dir * ((a as number) - (b as number));
}

export function compareVideos(sort: SortKey, ctx?: Pick<FilterContext, 'scores'>): (a: VideoRow, b: VideoRow) => number {
  switch (sort) {
    case 'score': {
      const s = (v: VideoRow) => ctx?.scores?.get(v.video_id)?.score ?? 0;
      return (a, b) => s(b) - s(a) || cmpNullable(a.position, b.position, 1);
    }
    case 'playlist':
      return (a, b) => cmpNullable(a.position, b.position, 1);
    case 'playlist-desc':
      return (a, b) => cmpNullable(a.position, b.position, -1);
    case 'oldest':
      return (a, b) => cmpNullable(a.published_at_approx, b.published_at_approx, 1);
    case 'newest':
      return (a, b) => cmpNullable(a.published_at_approx, b.published_at_approx, -1);
    case 'shortest':
      return (a, b) => cmpNullable(a.duration_s, b.duration_s, 1);
    case 'longest':
      return (a, b) => cmpNullable(a.duration_s, b.duration_s, -1);
    case 'views':
      return (a, b) => cmpNullable(a.view_count, b.view_count, -1);
    case 'title':
      return (a, b) => a.title.localeCompare(b.title, 'sl');
    case 'channel':
      return (a, b) => (a.channel_name ?? '').localeCompare(b.channel_name ?? '', 'sl') || cmpNullable(a.position, b.position, 1);
  }
}

/** Filters and sorts without mutating the input. Array.prototype.sort is stable. */
export function filterVideos(videos: readonly VideoRow[], f: Filters, ctx: FilterContext): VideoRow[] {
  const terms = foldText(f.q).split(/\s+/).filter(Boolean);
  const out = videos.filter((v) => matchVideo(v, f, ctx, terms));
  return out.sort(compareVideos(f.sort, ctx));
}

export type ChannelOption = { key: string; label: string; count: number };

export function channelOptions(videos: readonly VideoRow[]): ChannelOption[] {
  const map = new Map<string, ChannelOption>();
  for (const v of videos) {
    if (!v.present) continue;
    const key = channelKey(v);
    const entry = map.get(key);
    if (entry) entry.count++;
    else map.set(key, { key, label: v.channel_name || v.channel_handle || 'Neznan kanal', count: 1 });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'sl'));
}

export function tagOptions(videos: readonly VideoRow[]): { tag: string; count: number }[] {
  const map = new Map<string, number>();
  for (const v of videos) for (const t of new Set([...v.tags, ...v.rule_tags])) map.set(t, (map.get(t) ?? 0) + 1);
  return [...map.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'sl'));
}

export function countByDecision(videos: readonly VideoRow[]): Record<Decision, number> {
  const out: Record<Decision, number> = { undecided: 0, keep: 0, maybe: 0, delete: 0 };
  for (const v of videos) out[v.decision]++;
  return out;
}
