import type { OverrideDiagnostic } from './grouping';
import type { VideoRow } from './video';

/** Data quality checks (ported from buildDataQuality in the old hub's analytics.mjs). */
export type QualityKey = 'unavailable' | 'missing_metadata' | 'unparsed_date' | 'unparsed_views' | 'handle_changed' | 'orphan_overrides' | 'long_absent';

export type ChannelIdentity = { channelId: string; handles: string[]; names: string[]; videos: number };

export type QualityCategory = {
  key: QualityKey;
  label: string;
  detail: string;
  /** Only information, nothing to fix. */
  info: boolean;
  videos: VideoRow[];
  channels?: ChannelIdentity[];
  overrides?: OverrideDiagnostic[];
  count: number;
};

const DAY_MS = 86_400_000;

/**
 * @param importDays import id → UTC day (YYYY-MM-DD) it was committed
 */
export function buildQuality(
  videos: readonly VideoRow[],
  opts: { today: string; importDays: ReadonlyMap<string, string>; overrideDiagnostics?: readonly OverrideDiagnostic[]; absentDays?: number },
): QualityCategory[] {
  const present = videos.filter((v) => v.present);
  const absentDays = opts.absentDays ?? 60;
  const todayMs = Date.parse(opts.today + 'T00:00:00Z');

  const identities = new Map<string, { handles: Set<string>; names: Set<string>; videos: number }>();
  for (const v of videos) {
    if (!v.channel_id) continue;
    let e = identities.get(v.channel_id);
    if (!e) identities.set(v.channel_id, (e = { handles: new Set(), names: new Set(), videos: 0 }));
    e.videos++;
    if (v.channel_handle) e.handles.add(v.channel_handle);
    if (v.channel_name) e.names.add(v.channel_name);
  }
  const changed: ChannelIdentity[] = [...identities]
    .filter(([, e]) => e.handles.size > 1 || e.names.size > 1)
    .map(([channelId, e]) => ({ channelId, handles: [...e.handles].sort(), names: [...e.names].sort(), videos: e.videos }));

  const stale = (opts.overrideDiagnostics ?? []).filter((d) => d.stale);

  const longAbsent = videos.filter((v) => {
    if (v.present || v.archived_at) return false;
    const seen = v.last_seen_import ? opts.importDays.get(v.last_seen_import) : undefined;
    if (!seen) return false;
    return (todayMs - Date.parse(seen + 'T00:00:00Z')) / DAY_MS >= absentDays;
  });

  const categories: QualityCategory[] = [
    {
      key: 'unavailable',
      label: 'Nedostopni videi',
      detail: 'Zasebni ali izbrisani na YouTubu. Dobri kandidati za brisanje s seznama.',
      info: false,
      videos: present.filter((v) => v.is_unavailable),
      count: 0,
    },
    {
      key: 'missing_metadata',
      label: 'Manjkajoči metapodatki',
      detail: 'Brez naslova, kanala ali trajanja (prenosi v živo in premiere trajanja nimajo).',
      info: false,
      videos: present.filter((v) => !v.is_unavailable && (!v.title || (!v.channel_id && !v.channel_name && !v.channel_handle) || (v.duration_s === null && !v.badges.length))),
      count: 0,
    },
    {
      key: 'unparsed_date',
      label: 'Neprepoznan datum objave',
      detail: 'Besedilo starosti ni bilo prepoznano; filter in statistika po starosti teh videov ne vidita.',
      info: false,
      videos: present.filter((v) => !v.published_at_approx && !!v.published_text),
      count: 0,
    },
    {
      key: 'unparsed_views',
      label: 'Neprepoznano število ogledov',
      detail: 'Besedilo ogledov ni bilo prepoznano.',
      info: false,
      videos: present.filter((v) => v.view_count === null && !!v.views_text),
      count: 0,
    },
    {
      key: 'handle_changed',
      label: 'Kanal z novim imenom ali handlom',
      detail: 'Isti kanal (UC…) se je med uvozi pojavil z drugim handlom ali imenom. Samo informacija: kanal ostane isti.',
      info: true,
      videos: [],
      channels: changed,
      count: changed.length,
    },
    {
      key: 'orphan_overrides',
      label: 'Osiroteli popravki skupin',
      detail: 'Ročni popravki (združi, razdeli, izloči, vzdevek), katerih videov ni več na seznamu. Ne motijo, lahko jih izbrišeš.',
      info: false,
      videos: [],
      overrides: stale,
      count: stale.length,
    },
    {
      key: 'long_absent',
      label: 'Dolgo odsotni',
      detail: `Niso več na seznamu že vsaj ${absentDays} dni, brisanje pa ni bilo potrjeno (odstranjeni ročno na YouTubu).`,
      info: true,
      videos: longAbsent,
      count: 0,
    },
  ];
  return categories.map((c) => ({ ...c, count: c.count || c.videos.length }));
}
