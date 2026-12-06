import { formatDuration } from './age';
import { channelLabel } from './channel';
import { cleanText } from './text';
import { videoUrl, type VideoRow } from './video';

/** Watch plans: a named, ordered list of videos with a time budget. */
export const PLAN_OUTCOMES = ['pending', 'watched', 'skipped'] as const;
export type PlanOutcome = (typeof PLAN_OUTCOMES)[number];

export const PLAN_OUTCOME_LABELS: Record<PlanOutcome, string> = { pending: 'Čaka', watched: 'Ogledano', skipped: 'Preskočeno' };

export type PlanItem = { video_id: string; position: number; outcome: PlanOutcome; added_at?: string };
export type WatchPlan = { id: string; name: string; budget_minutes: number; items: PlanItem[]; created_at?: string; updated_at?: string };

/** `watch_videos` opens an unnamed temporary playlist; YouTube accepts at most 50 ids per link. */
export const YOUTUBE_LINK_MAX = 50;

export function youtubeWatchLinks(videoIds: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < videoIds.length; i += YOUTUBE_LINK_MAX) {
    out.push('https://www.youtube.com/watch_videos?video_ids=' + videoIds.slice(i, i + YOUTUBE_LINK_MAX).map(encodeURIComponent).join(','));
  }
  return out;
}

export function pendingItems(plan: Pick<WatchPlan, 'items'>): PlanItem[] {
  return [...plan.items].sort((a, b) => a.position - b.position).filter((i) => i.outcome === 'pending');
}

export function nextPending(plan: Pick<WatchPlan, 'items'>): PlanItem | null {
  return pendingItems(plan)[0] ?? null;
}

export type PlanTotals = { count: number; pending: number; watched: number; skipped: number; seconds: number; pendingSeconds: number; unknownDuration: number };

export function planTotals(plan: Pick<WatchPlan, 'items'>, byId: ReadonlyMap<string, Pick<VideoRow, 'duration_s'>>): PlanTotals {
  const t: PlanTotals = { count: 0, pending: 0, watched: 0, skipped: 0, seconds: 0, pendingSeconds: 0, unknownDuration: 0 };
  for (const i of plan.items) {
    t.count++;
    t[i.outcome]++;
    const d = byId.get(i.video_id)?.duration_s ?? null;
    if (d === null) t.unknownDuration++;
    t.seconds += d ?? 0;
    if (i.outcome === 'pending') t.pendingSeconds += d ?? 0;
  }
  return t;
}

/**
 * "Kaj gledam danes": pending videos in plan order while they fit in the budget. The first video
 * is always included (even if it alone is longer than the budget); later ones that do not fit are skipped.
 */
export function todaySelection(plan: Pick<WatchPlan, 'items' | 'budget_minutes'>, byId: ReadonlyMap<string, Pick<VideoRow, 'duration_s'>>): PlanItem[] {
  const budget = plan.budget_minutes * 60;
  const out: PlanItem[] = [];
  let used = 0;
  for (const item of pendingItems(plan)) {
    const d = byId.get(item.video_id)?.duration_s ?? 0;
    if (out.length === 0 || budget === 0 || used + d <= budget) {
      out.push(item);
      used += d;
    }
  }
  return out;
}

/** Adds videos to the end of a plan (already present ones stay where they are). */
export function addToPlan(plan: Pick<WatchPlan, 'items'>, videoIds: readonly string[]): PlanItem[] {
  const items = [...plan.items].sort((a, b) => a.position - b.position);
  const have = new Set(items.map((i) => i.video_id));
  for (const id of videoIds) {
    if (have.has(id)) continue;
    have.add(id);
    items.push({ video_id: id, position: items.length, outcome: 'pending' });
  }
  return items.map((i, position) => ({ ...i, position }));
}

export function moveItem(items: readonly PlanItem[], videoId: string, delta: number): PlanItem[] {
  const list = [...items].sort((a, b) => a.position - b.position);
  const i = list.findIndex((x) => x.video_id === videoId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const [item] = list.splice(i, 1);
  list.splice(j, 0, item!);
  return list.map((x, position) => ({ ...x, position }));
}

function mdEscape(text: string): string {
  return cleanText(text).replace(/([\\`*_[\]<>|#])/g, '\\$1');
}

export function planToMarkdown(plan: Pick<WatchPlan, 'name' | 'budget_minutes' | 'items'>, byId: ReadonlyMap<string, VideoRow>): string {
  const items = [...plan.items].sort((a, b) => a.position - b.position);
  const totals = planTotals(plan, byId);
  const lines = [
    `# ${mdEscape(plan.name)}`,
    '',
    `${totals.count} videov · ${formatDuration(totals.seconds)} skupaj · proračun ${plan.budget_minutes} min`,
    '',
  ];
  for (const item of items) {
    const v = byId.get(item.video_id);
    const box = item.outcome === 'watched' ? '[x]' : '[ ]';
    const suffix = item.outcome === 'skipped' ? ' _(preskočeno)_' : '';
    if (!v) {
      lines.push(`- ${box} ${item.video_id}${suffix}`);
      continue;
    }
    lines.push(`- ${box} [${mdEscape(v.title || v.video_id)}](${videoUrl(v.video_id)}) — ${mdEscape(channelLabel(v))}, ${formatDuration(v.duration_s)}${suffix}`);
  }
  const pending = pendingItems(plan).map((i) => i.video_id);
  if (pending.length) {
    lines.push('', 'Odpri na YouTubu (čakajoči):');
    youtubeWatchLinks(pending).forEach((url, i, all) => lines.push(`- ${all.length > 1 ? `Del ${i + 1}: ` : ''}${url}`));
  }
  return lines.join('\n') + '\n';
}
