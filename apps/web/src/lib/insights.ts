import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  assignTopics,
  buildGroups,
  buildScoreContext,
  channelKey,
  DEFAULT_WATCHED_THRESHOLD,
  importDays,
  scoreAll,
  type FilterContext,
  type GroupingResult,
  type GroupOverride,
  type ScoreResult,
  type TopicAssignment,
  type VideoGroup,
  type VideoRow,
} from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { getActivity, getRules, getTopics, getWatchPlans, listGroupOverrides, listImports, type TopicsState } from './api';
import { useData } from './data';
import { today } from './hotkeys';

/** Query keys of the prompt 04 data (invalidated after writes). */
export const rulesKey = (uid: string | undefined) => ['rules', uid] as const;
export const overridesKey = (uid: string | undefined) => ['group_overrides', uid] as const;
export const topicsKey = (uid: string | undefined) => ['topics', uid] as const;
export const plansKey = (uid: string | undefined) => ['watch_plans', uid] as const;
export const activityKey = (uid: string | undefined) => ['activity', uid] as const;
export const importsKey = (uid: string | undefined) => ['imports', uid] as const;

export function useRules() {
  const { backend, session, status } = useAuth();
  return useQuery({ queryKey: rulesKey(session?.userId), queryFn: () => getRules(backend), enabled: status === 'signedIn' });
}

export function useGroupOverrides() {
  const { backend, session, status } = useAuth();
  return useQuery({ queryKey: overridesKey(session?.userId), queryFn: () => listGroupOverrides(backend), enabled: status === 'signedIn' });
}

export function usePlans() {
  const { backend, session, status } = useAuth();
  return useQuery({ queryKey: plansKey(session?.userId), queryFn: () => getWatchPlans(backend), enabled: status === 'signedIn' });
}

export function useActivity() {
  const { backend, session, status } = useAuth();
  return useQuery({ queryKey: activityKey(session?.userId), queryFn: () => getActivity(backend), enabled: status === 'signedIn' });
}

export function useImports() {
  const { backend, session, status } = useAuth();
  return useQuery({ queryKey: importsKey(session?.userId), queryFn: () => listImports(backend), enabled: status === 'signedIn' });
}

/** Committed imports, oldest first, and their commit days. */
export function useImportTimeline() {
  const imports = useImports();
  return useMemo(() => {
    const committed = (imports.data ?? []).filter((i) => i.status === 'committed' && i.committed_at).sort((a, b) => a.committed_at!.localeCompare(b.committed_at!));
    return { committed, days: importDays(committed), ids: committed.map((i) => i.id), loading: imports.isPending };
  }, [imports.data, imports.isPending]);
}

// ---------------------------------------------------------------------------
// Watched threshold (per device)
// ---------------------------------------------------------------------------
const THRESHOLD_KEY = 'wlh-watched-threshold';
const thresholdListeners = new Set<() => void>();

function readThreshold(): number {
  const n = Number(localStorage.getItem(THRESHOLD_KEY));
  return Number.isFinite(n) && n >= 1 && n <= 100 ? n : DEFAULT_WATCHED_THRESHOLD;
}

export function useWatchedThreshold(): [number, (n: number) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      thresholdListeners.add(cb);
      return () => thresholdListeners.delete(cb);
    },
    readThreshold,
  );
  const set = (n: number) => {
    const v = Math.round(Math.min(100, Math.max(1, n)));
    if (v === DEFAULT_WATCHED_THRESHOLD) localStorage.removeItem(THRESHOLD_KEY);
    else localStorage.setItem(THRESHOLD_KEY, String(v));
    thresholdListeners.forEach((l) => l());
  };
  return [value, set];
}

// ---------------------------------------------------------------------------
// Groups and scores (cached across pages; recomputed only when the inputs change)
// ---------------------------------------------------------------------------
/** Hash of what grouping depends on: ids, presence, titles, channels, lengths (not decisions). */
function structureKey(videos: readonly VideoRow[]): string {
  let h = 2166136261;
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  };
  for (const v of videos) {
    if (!v.present) continue;
    mix(v.video_id);
    mix(v.title);
    mix(channelKey(v));
    mix(String(v.duration_s));
  }
  return `${videos.length}:${(h >>> 0).toString(36)}`;
}

let groupCache: { key: string; overrides: readonly GroupOverride[] | undefined; value: GroupingResult } | null = null;

/** Grouping of the present videos, cached by structure (shared by every page that needs it). */
function cachedGrouping(key: string, videos: readonly VideoRow[], overrides: readonly GroupOverride[] | undefined): GroupingResult {
  if (groupCache && groupCache.key === key && groupCache.overrides === overrides) return groupCache.value;
  // Members keep the row objects of this moment; use liveMembers() for current decisions.
  const value = buildGroups(
    videos.filter((v) => v.present),
    overrides ?? [],
  );
  groupCache = { key, overrides, value };
  return value;
}

export function useGrouping(): { grouping: GroupingResult; overrides: GroupOverride[]; ready: boolean } {
  const { videos, loading } = useData();
  const overrides = useGroupOverrides();
  const key = useMemo(() => structureKey(videos), [videos]);
  // `key` stands for the parts of `videos` grouping reads, so a decision does not regroup.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const grouping = useMemo(() => cachedGrouping(key, videos, overrides.data), [key, overrides.data]);
  return { grouping, overrides: overrides.data ?? [], ready: !loading && !overrides.isPending };
}

const NO_TOPICS: TopicsState = { topics: [], overrides: [] };
let topicCache: { key: string; state: TopicsState; grouping: GroupingResult; value: TopicAssignment } | null = null;

function cachedTopics(key: string, videos: readonly VideoRow[], state: TopicsState, grouping: GroupingResult): TopicAssignment {
  if (topicCache && topicCache.key === key && topicCache.state === state && topicCache.grouping === grouping) return topicCache.value;
  const value = assignTopics(videos, state.topics, state.overrides, grouping);
  topicCache = { key, state, grouping, value };
  return value;
}

/** Topics with their videos; like the groups, recomputed only when titles, topics or groups change. */
export function useTopics() {
  const { backend, session, status } = useAuth();
  const { videos, loading } = useData();
  const query = useQuery({ queryKey: topicsKey(session?.userId), queryFn: () => getTopics(backend), enabled: status === 'signedIn' });
  const { grouping } = useGrouping();
  const state = query.data ?? NO_TOPICS;
  const key = useMemo(() => structureKey(videos), [videos]);
  // `key` stands for the parts of `videos` topics read, so a decision does not recompute them.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const assignment = useMemo(() => cachedTopics(key, videos, state, grouping), [key, state, grouping]);
  return { topics: state.topics, overrides: state.overrides, assignment, ready: !loading && !query.isPending, error: query.error };
}

/** Group members with their current (optimistic) state. */
export function liveMembers(group: Pick<VideoGroup, 'members'>, byId: ReadonlyMap<string, VideoRow>): VideoRow[] {
  return group.members.map((m) => byId.get(m.video_id) ?? m);
}

/** The value, but only after it stopped changing for `ms` (the first value is immediate). */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (settled === value) return;
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms, settled]);
  return settled;
}

let scoreCache: { videos: readonly VideoRow[]; grouping: GroupingResult; threshold: number; ids: string; value: Map<string, ScoreResult> } | null = null;

function cachedScores(videos: readonly VideoRow[], grouping: GroupingResult, threshold: number, importIds: readonly string[]): Map<string, ScoreResult> {
  const ids = importIds.join(',');
  if (scoreCache && scoreCache.videos === videos && scoreCache.grouping === grouping && scoreCache.threshold === threshold && scoreCache.ids === ids) return scoreCache.value;
  const ctx = buildScoreContext(videos, { today: today(), watchedThreshold: threshold, groups: grouping.groups, importIds });
  const value = scoreAll(videos, ctx);
  scoreCache = { videos, grouping, threshold, ids, value };
  return value;
}

/** Cleanup score of every present video. Recomputed a moment after decisions stop changing. */
export function useScores(): Map<string, ScoreResult> {
  const { videos } = useData();
  const { grouping } = useGrouping();
  const [threshold] = useWatchedThreshold();
  const timeline = useImportTimeline();
  const settled = useSettled(videos, 700);
  return useMemo(() => cachedScores(settled, grouping, threshold, timeline.ids), [settled, grouping, threshold, timeline.ids]);
}

/** Everything filters need besides the videos (Triage, Novo, Ctrl+K, plans from a view). */
export function useFilterContext(): FilterContext {
  const { latestImportId } = useData();
  const [threshold] = useWatchedThreshold();
  const { grouping } = useGrouping();
  const timeline = useImportTimeline();
  const scores = useScores();
  const { topicsOf } = useTopics().assignment;
  return useMemo(
    () => ({ today: today(), latestImportId, watchedThreshold: threshold, scores, importDays: timeline.days, groupOf: grouping.groupOf, topicsOf }),
    [latestImportId, threshold, scores, timeline.days, grouping.groupOf, topicsOf],
  );
}

export function hasWatchProgress(videos: readonly VideoRow[]): boolean {
  return videos.some((v) => v.watch_progress_pct !== null);
}
