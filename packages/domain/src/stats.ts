import { AGE_BUCKETS, ageBucket, ageInDays, type AgeBucketKey } from './age';
import { channelKey, channelLabel } from './channel';
import type { VideoRow } from './video';

/**
 * Statistics (Channel Insights of the old hub), computed on the client from the loaded videos,
 * the committed imports and the per-day decision counts (public.get_activity()).
 * Dates are UTC days (YYYY-MM-DD); weeks start on Monday.
 */
export type StatsImport = { id: string; committed_at: string | null; counts?: { added?: number } | null };
export type ActivityDay = { day: string; keep: number; maybe: number; delete: number; undecided: number };

const DAY_MS = 86_400_000;
const day = (iso: string) => iso.slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);

/** Monday of the week of `d`. */
export function weekStart(d: string): string {
  const t = new Date(d.slice(0, 10) + 'T00:00:00Z');
  const dow = (t.getUTCDay() + 6) % 7;
  return addDays(d.slice(0, 10), -dow);
}

export const monthOf = (d: string) => d.slice(0, 7);

/** import id → UTC day it was committed */
export function importDays(imports: readonly StatsImport[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const i of imports) if (i.committed_at) m.set(i.id, day(i.committed_at));
  return m;
}

const decidedOf = (a: ActivityDay) => a.keep + a.maybe + a.delete;

// ---------------------------------------------------------------------------
// KPI
// ---------------------------------------------------------------------------
export type Kpis = {
  present: number;
  undecided: number;
  hours: number;
  undecidedHours: number;
  decidedThisWeek: number;
  deletedConfirmed: number;
  /** Decisions per day over the last 14 days (only decisions that leave "undecided"). */
  ratePerDay: number;
  /** Days until nothing is undecided at the current rate; null when the rate is 0. */
  timeToZeroDays: number | null;
  timeToZeroDate: string | null;
};

export function computeKpis(videos: readonly VideoRow[], activity: readonly ActivityDay[], today: string): Kpis {
  let present = 0;
  let undecided = 0;
  let seconds = 0;
  let undecidedSeconds = 0;
  let deletedConfirmed = 0;
  for (const v of videos) {
    if (v.present) {
      present++;
      seconds += v.duration_s ?? 0;
      if (v.decision === 'undecided') {
        undecided++;
        undecidedSeconds += v.duration_s ?? 0;
      }
    } else if (v.archived_at) deletedConfirmed++;
  }
  const monday = weekStart(today);
  const from14 = addDays(today, -13);
  let decidedThisWeek = 0;
  let last14 = 0;
  for (const a of activity) {
    if (a.day >= monday && a.day <= today) decidedThisWeek += decidedOf(a);
    if (a.day >= from14 && a.day <= today) last14 += decidedOf(a);
  }
  const ratePerDay = last14 / 14;
  const timeToZeroDays = undecided === 0 ? 0 : ratePerDay > 0 ? Math.ceil(undecided / ratePerDay) : null;
  return {
    present,
    undecided,
    hours: seconds / 3600,
    undecidedHours: undecidedSeconds / 3600,
    decidedThisWeek,
    deletedConfirmed,
    ratePerDay,
    timeToZeroDays,
    timeToZeroDate: timeToZeroDays === null ? null : addDays(today, timeToZeroDays),
  };
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------
export type ChannelRow = {
  key: string;
  label: string;
  count: number;
  hours: number;
  undecided: number;
  decided: number;
  /** Share of present videos with a decision (0–1). */
  decidedShare: number;
  delete: number;
  /** Present videos first seen in the latest import (growth since the previous import). */
  added: number;
};

export function channelStats(videos: readonly VideoRow[], latestImportId: string | null): ChannelRow[] {
  const map = new Map<string, ChannelRow>();
  for (const v of videos) {
    if (!v.present) continue;
    const key = channelKey(v);
    let r = map.get(key);
    if (!r) map.set(key, (r = { key, label: channelLabel(v), count: 0, hours: 0, undecided: 0, decided: 0, decidedShare: 0, delete: 0, added: 0 }));
    r.count++;
    r.hours += (v.duration_s ?? 0) / 3600;
    if (v.decision === 'undecided') r.undecided++;
    else r.decided++;
    if (v.decision === 'delete') r.delete++;
    if (latestImportId && v.first_seen_import === latestImportId) r.added++;
  }
  for (const r of map.values()) r.decidedShare = r.count ? r.decided / r.count : 0;
  return [...map.values()];
}

export function topChannels(rows: readonly ChannelRow[], by: 'count' | 'hours' | 'added', n = 10): ChannelRow[] {
  return [...rows].filter((r) => r[by] > 0).sort((a, b) => b[by] - a[by] || b.count - a.count || a.label.localeCompare(b.label, 'sl')).slice(0, n);
}

// ---------------------------------------------------------------------------
// Channel × age matrix
// ---------------------------------------------------------------------------
export type AgeMatrix = {
  channels: { key: string; label: string; total: number }[];
  buckets: { key: AgeBucketKey; label: string }[];
  /** cells[channel][bucket] */
  cells: number[][];
  max: number;
};

export function ageMatrix(videos: readonly VideoRow[], today: string, topN = 12, onlyUndecided = false): AgeMatrix {
  const rows = topChannels(
    channelStats(
      videos.filter((v) => !onlyUndecided || v.decision === 'undecided'),
      null,
    ),
    'count',
    topN,
  );
  const buckets: AgeMatrix['buckets'] = [...AGE_BUCKETS.map((b) => ({ key: b.key as AgeBucketKey, label: b.label })), { key: 'unknown', label: 'neznano' }];
  const ci = new Map(rows.map((r, i) => [r.key, i]));
  const bi = new Map(buckets.map((b, i) => [b.key, i]));
  const cells = rows.map(() => buckets.map(() => 0));
  let max = 0;
  for (const v of videos) {
    if (!v.present || (onlyUndecided && v.decision !== 'undecided')) continue;
    const c = ci.get(channelKey(v));
    if (c === undefined) continue;
    const b = bi.get(ageBucket(ageInDays(v.published_at_approx, today)))!;
    const n = ++cells[c]![b]!;
    if (n > max) max = n;
  }
  return { channels: rows.map((r) => ({ key: r.key, label: r.label, total: r.count })), buckets, cells, max };
}

// ---------------------------------------------------------------------------
// Flow per week: added / decided / deleted
// ---------------------------------------------------------------------------
export type WeekFlow = { week: string; added: number; decided: number; deleted: number };

export function weeklyFlow(videos: readonly VideoRow[], imports: readonly StatsImport[], activity: readonly ActivityDay[], today: string, weeks = 12): WeekFlow[] {
  const last = weekStart(today);
  const list: WeekFlow[] = [];
  for (let i = weeks - 1; i >= 0; i--) list.push({ week: addDays(last, -7 * i), added: 0, decided: 0, deleted: 0 });
  const idx = new Map(list.map((w, i) => [w.week, i]));
  const days = importDays(imports);
  for (const v of videos) {
    const d = v.first_seen_import ? days.get(v.first_seen_import) : undefined;
    if (d) {
      const i = idx.get(weekStart(d));
      if (i !== undefined) list[i]!.added++;
    }
    if (!v.present && v.archived_at) {
      const i = idx.get(weekStart(day(v.archived_at)));
      if (i !== undefined) list[i]!.deleted++;
    }
  }
  for (const a of activity) {
    const i = idx.get(weekStart(a.day));
    if (i !== undefined) list[i]!.decided += decidedOf(a);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Cohorts by month of addition (first import that contained the video)
// ---------------------------------------------------------------------------
export type Cohort = { month: string; added: number; present: number; undecided: number; deleted: number };

export function cohortsByMonth(videos: readonly VideoRow[], imports: readonly StatsImport[]): Cohort[] {
  const days = importDays(imports);
  const map = new Map<string, Cohort>();
  for (const v of videos) {
    const d = v.first_seen_import ? days.get(v.first_seen_import) : undefined;
    if (!d) continue;
    const month = monthOf(d);
    let c = map.get(month);
    if (!c) map.set(month, (c = { month, added: 0, present: 0, undecided: 0, deleted: 0 }));
    c.added++;
    if (v.present) {
      c.present++;
      if (v.decision === 'undecided') c.undecided++;
    } else if (v.archived_at) c.deleted++;
  }
  return [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Videos added per import (rate of adding to Watch Later). */
export function addVelocity(imports: readonly StatsImport[], videos: readonly VideoRow[]): { importId: string; day: string; added: number }[] {
  const counts = new Map<string, number>();
  for (const v of videos) if (v.first_seen_import) counts.set(v.first_seen_import, (counts.get(v.first_seen_import) ?? 0) + 1);
  return imports
    .filter((i) => i.committed_at)
    .map((i) => ({ importId: i.id, day: day(i.committed_at!), added: counts.get(i.id) ?? 0 }))
    .sort((a, b) => a.day.localeCompare(b.day));
}
