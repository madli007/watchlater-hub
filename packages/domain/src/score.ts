import { ageInDays } from './age';
import { channelKey } from './channel';
import type { VideoRow } from './video';

/**
 * Cleanup score with reasons (ported from buildCleanupSuggestions in the old hub's analytics.mjs).
 * Only a hint: it sorts and suggests, it never decides anything.
 */
export type ScoreReasonCode = 'unavailable' | 'watched' | 'old' | 'long' | 'channel_deleted' | 'channel_large' | 'similar' | 'lingering' | 'metadata';

export type ScoreReason = { code: ScoreReasonCode; label: string; points: number };
export type ScoreResult = { score: number; reasons: ScoreReason[] };

export const LIKELY_DELETE_SCORE = 50;
export const DEFAULT_WATCHED_THRESHOLD = 90;

type ChannelStat = { count: number; decided: number; keep: number; delete: number };

export type ScoreContext = {
  today: string;
  watchedThreshold: number;
  present: number;
  channels: Map<string, ChannelStat>;
  /** video_id → size of its series/duplicate group */
  groupSize: Map<string, number>;
  /** import_id → how many committed imports came after it */
  importsAfter: Map<string, number>;
};

/**
 * @param importIds committed imports, oldest first
 */
export function buildScoreContext(
  videos: readonly VideoRow[],
  opts: { today: string; watchedThreshold?: number; groups?: readonly { members: readonly { video_id: string }[] }[]; importIds?: readonly string[] },
): ScoreContext {
  const channels = new Map<string, ChannelStat>();
  let present = 0;
  for (const v of videos) {
    if (!v.present) continue;
    present++;
    const k = channelKey(v);
    let s = channels.get(k);
    if (!s) channels.set(k, (s = { count: 0, decided: 0, keep: 0, delete: 0 }));
    s.count++;
    if (v.decision !== 'undecided') {
      s.decided++;
      if (v.decision === 'keep') s.keep++;
      if (v.decision === 'delete') s.delete++;
    }
  }
  const groupSize = new Map<string, number>();
  for (const g of opts.groups ?? []) for (const m of g.members) groupSize.set(m.video_id, g.members.length);
  const ids = opts.importIds ?? [];
  const importsAfter = new Map(ids.map((id, i) => [id, ids.length - 1 - i]));
  return { today: opts.today, watchedThreshold: opts.watchedThreshold ?? DEFAULT_WATCHED_THRESHOLD, present, channels, groupSize, importsAfter };
}

const pct = (n: number) => `${Math.round(n * 100)} %`;

export function cleanupScore(v: VideoRow, ctx: ScoreContext): ScoreResult {
  const reasons: ScoreReason[] = [];
  const add = (code: ScoreReasonCode, points: number, label: string) => reasons.push({ code, points, label });

  if (v.is_unavailable) add('unavailable', 35, 'Nedostopen (zaseben ali izbrisan)');
  if (v.watch_progress_pct !== null && v.watch_progress_pct >= ctx.watchedThreshold) add('watched', 30, `Že ogledan (${v.watch_progress_pct} %)`);

  const days = ageInDays(v.published_at_approx, ctx.today);
  if (days !== null && days >= 365) {
    const years = days / 365.25;
    add('old', Math.min(25, Math.round(years * 5)), `Star približno ${years.toLocaleString('sl-SI', { maximumFractionDigits: 1 })} let`);
  }
  if (v.duration_s !== null && v.duration_s >= 90 * 60) add('long', 15, `Dolg (${Math.round(v.duration_s / 60)} min)`);
  else if (v.duration_s !== null && v.duration_s >= 45 * 60) add('long', 8, `Dolg (${Math.round(v.duration_s / 60)} min)`);

  const ch = ctx.channels.get(channelKey(v));
  if (ch && ch.decided >= 3) {
    const del = ch.delete / ch.decided;
    if (del >= 0.6) add('channel_deleted', 15, `S tega kanala si izbrisal ${pct(del)} odločenih`);
    else if (ch.keep / ch.decided < 0.2) add('channel_deleted', 8, `S tega kanala si obdržal le ${pct(ch.keep / ch.decided)} odločenih`);
  }
  if (ch && ctx.present > 0 && (ch.count >= 20 || ch.count / ctx.present >= 0.08)) add('channel_large', 8, `${ch.count} videov s tega kanala`);

  const size = ctx.groupSize.get(v.video_id) ?? 0;
  if (size >= 4) add('similar', Math.min(18, size), `${size} videov v isti seriji ali skupini`);
  else if (size >= 2) add('similar', 6, `${size - 1} podoben video`);

  const after = v.first_seen_import ? ctx.importsAfter.get(v.first_seen_import) : undefined;
  if (v.decision === 'undecided' && after !== undefined && after >= 3) add('lingering', Math.min(20, after * 2), `Neodločen že ${after + 1} uvozov`);

  const missing = [v.duration_s === null && !v.badges.length && 'trajanje', !v.channel_name && !v.channel_id && 'kanal', !v.title && 'naslov'].filter(Boolean);
  if (missing.length) add('metadata', 10, `Manjka: ${missing.join(', ')}`);

  const score = Math.min(100, reasons.reduce((s, r) => s + r.points, 0));
  return { score, reasons: reasons.sort((a, b) => b.points - a.points) };
}

export function scoreAll(videos: readonly VideoRow[], ctx: ScoreContext): Map<string, ScoreResult> {
  const out = new Map<string, ScoreResult>();
  for (const v of videos) if (v.present) out.set(v.video_id, cleanupScore(v, ctx));
  return out;
}

/** Suggestions "verjetno za brisanje": undecided, not protected, score ≥ threshold, best first. */
export function likelyDeletes(videos: readonly VideoRow[], scores: Map<string, ScoreResult>, min = LIKELY_DELETE_SCORE): VideoRow[] {
  return videos
    .filter((v) => v.present && v.decision === 'undecided' && !v.protected && (scores.get(v.video_id)?.score ?? 0) >= min)
    .sort((a, b) => scores.get(b.video_id)!.score - scores.get(a.video_id)!.score || a.title.localeCompare(b.title, 'sl'));
}
