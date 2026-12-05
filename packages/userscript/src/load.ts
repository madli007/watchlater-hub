import type { ExportV2Video } from '@wlh/domain';
import { extractRow, readVideoId } from './extract';
import { readHiddenUnavailable, readReportedTotal, type Locale } from './locale';
import { SELECTORS } from './selectors';

export type Clock = { wait(ms: number): Promise<void>; now(): number };

export type LoadProgress = { loaded: number; reportedTotal: number | null; loading: boolean };

export type LoadResult = {
  videos: ExportV2Video[];
  /** True only when YouTube's "load more" element is gone and the count is stable. */
  complete: boolean;
  stopped: boolean;
  incompleteReason: 'timeout' | 'stopped' | 'too-long' | null;
  reportedTotal: number | null;
  hiddenUnavailable: number | null;
  elapsedMs: number;
};

export type LoadOptions = {
  onProgress?(p: LoadProgress): void;
  shouldStop?(): boolean;
  /** Give up after this long (default 20 min). */
  maxMs?: number;
};

const MIN_WAIT = 3000;
const MAX_WAIT = 30000;

/**
 * Loads the whole Watch Later list by scrolling YouTube's continuation element into view, and collects
 * the rows into a Map by video ID as they appear (no full re-read of thousands of rows at the end).
 * Finishes when the continuation element is gone and the count is stable; the waiting time adapts to
 * how long the previous batch took.
 */
export async function loadAll(doc: Document, locale: Locale, clock: Clock, opts: LoadOptions = {}): Promise<LoadResult> {
  const start = clock.now();
  const maxMs = opts.maxMs ?? 20 * 60_000;
  const videos = new Map<string, ExportV2Video>();
  const seen = new WeakMap<Element, string>();
  const reportedTotal = readReportedTotal(doc, locale);

  const collect = () => {
    for (const row of doc.querySelectorAll(SELECTORS.row)) {
      const id = readVideoId(row);
      if (!id || seen.get(row) === id) continue;
      seen.set(row, id);
      if (videos.has(id)) continue;
      const v = extractRow(row, videos.size, locale);
      if (v) videos.set(id, v);
    }
  };
  const rowCount = () => doc.querySelectorAll(SELECTORS.row).length;
  const progress = (loading: boolean) => opts.onProgress?.({ loaded: videos.size, reportedTotal, loading });

  let timeout = MIN_WAIT;
  let misses = 0;
  let stableChecks = 0;
  let incompleteReason: LoadResult['incompleteReason'] = null;

  for (;;) {
    collect();
    const cont = doc.querySelector(SELECTORS.continuation);
    progress(Boolean(cont));
    if (opts.shouldStop?.()) {
      incompleteReason = 'stopped';
      break;
    }
    if (clock.now() - start > maxMs) {
      incompleteReason = 'too-long';
      break;
    }
    if (!cont) {
      // No "load more" element: done once the count stays the same for one more look.
      const before = videos.size;
      await clock.wait(800);
      collect();
      if (videos.size === before && !doc.querySelector(SELECTORS.continuation)) {
        if (++stableChecks >= 1) break;
      } else stableChecks = 0;
      continue;
    }
    stableChecks = 0;
    const before = rowCount();
    const t0 = clock.now();
    cont.scrollIntoView({ block: 'end' });
    let grew = false;
    while (clock.now() - t0 < timeout) {
      await clock.wait(200);
      if (rowCount() !== before || !cont.isConnected) {
        grew = true;
        break;
      }
      if (opts.shouldStop?.()) break;
    }
    if (grew) {
      misses = 0;
      timeout = Math.min(MAX_WAIT, Math.max(MIN_WAIT, (clock.now() - t0) * 4));
      await clock.wait(300);
    } else if (!opts.shouldStop?.()) {
      misses += 1;
      timeout = Math.min(MAX_WAIT, timeout * 2);
      if (misses >= 3) {
        incompleteReason = 'timeout';
        break;
      }
    }
  }
  collect();
  const complete = incompleteReason === null && !doc.querySelector(SELECTORS.continuation);
  progress(false);
  return {
    videos: [...videos.values()],
    complete,
    stopped: incompleteReason === 'stopped',
    incompleteReason: complete ? null : (incompleteReason ?? 'timeout'),
    reportedTotal,
    hiddenUnavailable: readHiddenUnavailable(doc),
    elapsedMs: clock.now() - start,
  };
}
