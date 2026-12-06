import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { toast } from 'sonner';
import { describePatch, videoCount, type DecisionPatch, type VideoRow } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { describeError, getOverview, getVideos } from './api';
import { DecisionQueue, type QueueSnapshot } from './decision-queue';

type DataContextValue = {
  queue: DecisionQueue;
  /** Server rows with unsaved changes on top. */
  videos: VideoRow[];
  byId: Map<string, VideoRow>;
  loading: boolean;
  error: unknown;
  latestImportId: string | null;
  /** Records a decision for the given videos, shows a toast with "Razveljavi". */
  decide(videoIds: readonly string[], patch: DecisionPatch | ((v: VideoRow) => DecisionPatch), options?: { label?: string; silent?: boolean }): string | null;
  undo(actionId: string, label?: string): void;
};

const DataContext = createContext<DataContextValue | null>(null);

export const videosKey = (uid: string | undefined) => ['videos', uid] as const;
export const overviewKey = (uid: string | undefined) => ['overview', uid] as const;

export function useOverview() {
  const { backend, session, status } = useAuth();
  return useQuery({
    queryKey: overviewKey(session?.userId),
    queryFn: () => getOverview(backend),
    enabled: status === 'signedIn',
  });
}

/**
 * Queues outlive the provider: an expired session sends the user to the sign-in page (the layout
 * unmounts), and decisions made before that must still be sent after signing in again.
 */
const queues = new Map<string, DecisionQueue>();

function adoptQueue(key: string, fresh: DecisionQueue): DecisionQueue {
  const existing = queues.get(key);
  if (!existing) {
    queues.set(key, fresh);
    return fresh;
  }
  existing.adopt(fresh);
  return existing;
}

/** Unsaved decisions and open conflicts in this tab (all users). */
export function unsavedCount(): number {
  let n = 0;
  for (const q of queues.values()) n += q.getSnapshot().unsavedVideos + q.getSnapshot().conflicts.length;
  return n;
}

// Warn before closing the tab while anything is unsaved, also on the sign-in page.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (unsavedCount() === 0) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

export function DataProvider({ children }: { children: ReactNode }) {
  const { backend, session, status } = useAuth();
  const queryClient = useQueryClient();
  const uid = session?.userId;
  const overview = useOverview();
  const videosQuery = useQuery({
    queryKey: videosKey(uid),
    queryFn: () => getVideos(backend),
    enabled: status === 'signedIn',
    staleTime: 60_000,
  });

  const rowsRef = useRef<Map<string, VideoRow>>(new Map());
  const serverRows = videosQuery.data;
  useEffect(() => {
    rowsRef.current = new Map((serverRows ?? []).map((v) => [v.video_id, v]));
  }, [serverRows]);

  // One queue per user (see adoptQueue).
  // The refs are only read inside the queue's callbacks, never during render.
  /* eslint-disable react-hooks/refs */
  const [queue] = useState(() =>
    adoptQueue(
      uid ?? 'none',
      new DecisionQueue(
        backend,
        {
          getRow: (id) => rowsRef.current.get(id) ?? queryClient.getQueryData<VideoRow[]>(videosKey(uid))?.find((v) => v.video_id === id),
          updateRows: (updates) => {
            if (!updates.size) return;
            queryClient.setQueryData<VideoRow[]>(videosKey(uid), (rows) => {
              const next = rows?.map((v) => (updates.has(v.video_id) ? { ...v, ...updates.get(v.video_id)! } : v));
              if (next) rowsRef.current = new Map(next.map((v) => [v.video_id, v]));
              return next;
            });
            void queryClient.invalidateQueries({ queryKey: overviewKey(uid) });
          },
          invalidate: () => void queryClient.invalidateQueries({ queryKey: videosKey(uid) }),
        },
        {
          applied: (_cmd, result) => {
            if (result.conflicts.length) {
              toast.warning(`Spremenjeno na drugi napravi: ${videoCount(result.conflicts.length)}.`, { id: 'conflict' });
            }
          },
          undone: (cmd, result) => {
            // Same id as the "Razveljavljam …" toast, so it is replaced by the result.
            const id = 'undo-' + cmd.target;
            if (result.status === 'already_undone') toast.info('To dejanje je bilo že razveljavljeno.', { id });
            else if (result.skipped.length) {
              toast.warning(`Razveljavljeno: ${videoCount(result.restored.length)}. Preskočeno: ${videoCount(result.skipped.length)} (medtem spremenjeni).`, { id });
            } else toast.success(`Razveljavljeno: ${videoCount(result.restored.length)}.`, { id });
            void queryClient.invalidateQueries({ queryKey: ['actions', uid] });
          },
          failed: (cmd, error) => {
            toast.error(`Ni shranjeno (${cmd.label}): ${describeError(error)}`);
          },
        },
      ),
    ),
  );
  /* eslint-enable react-hooks/refs */
  const snapshot: QueueSnapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot);

  // Resume after reconnect / sign-in.
  useEffect(() => {
    const onOnline = () => queue.resume();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [queue]);
  useEffect(() => {
    if (status === 'signedIn') queue.resume();
  }, [status, queue]);


  const videos = useMemo(
    () => queue.overlay(serverRows ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshot.version changes whenever the overlay does
    [serverRows, snapshot.version, queue],
  );
  const byId = useMemo(() => new Map(videos.map((v) => [v.video_id, v])), [videos]);

  const value = useMemo<DataContextValue>(() => {
    const undo = (actionId: string, label?: string) => {
      const res = queue.undo(actionId, label);
      toast.success(res === 'local' ? 'Razveljavljeno.' : 'Razveljavljam …', {
        id: 'undo-' + actionId,
      });
    };
    return {
      queue,
      videos,
      byId,
      loading: videosQuery.isPending,
      error: videosQuery.error,
      latestImportId: overview.data?.latest_import_id ?? null,
      decide(videoIds, patch, options) {
        const label = options?.label ?? (typeof patch === 'function' ? 'Odločitev' : describePatch(patch, videoIds.length));
        const id = queue.apply(label, videoIds, patch);
        if (id && !options?.silent) {
          toast(label, {
            id: 'decision',
            duration: 5000,
            action: { label: 'Razveljavi', onClick: () => undo(id, label) },
          });
        }
        return id;
      },
      undo,
    };
  }, [queue, videos, byId, videosQuery.isPending, videosQuery.error, overview.data?.latest_import_id]);

  return <DataContext value={value}>{children}</DataContext>;
}

export function useData(): DataContextValue {
  const ctx = use(DataContext);
  if (!ctx) throw new Error('useData outside DataProvider');
  return ctx;
}

export function useQueueSnapshot(): QueueSnapshot {
  const { queue } = useData();
  return useSyncExternalStore(queue.subscribe, queue.getSnapshot);
}
