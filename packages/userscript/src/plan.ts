import { isVideoId } from '@wlh/domain';
import type { HubPlan } from './hub';

/** A cleanup plan, from the hub (approved only) or from the hub's cleanup file (fallback). */
export type Plan = {
  planId: string;
  source: 'hub' | 'file';
  deleteIds: string[];
  protectedIds: string[];
  /** Plan entries the hub withheld because the decision changed after approval. */
  withdrawn: number;
};

export function planFromHub(p: HubPlan): Plan {
  return {
    planId: p.id,
    source: 'hub',
    deleteIds: p.delete_ids.filter(isVideoId),
    protectedIds: p.protected_ids.filter(isVideoId),
    withdrawn: p.withdrawn,
  };
}

/**
 * The file the hub writes under Čiščenje ("scoped-videos", also read by script 0.9.0):
 * status "delete" = target, "keep"/"maybe" = protected, anything else is ignored.
 */
export function planFromFile(json: unknown): { ok: true; plan: Plan } | { ok: false; error: string } {
  const f = json as { source?: unknown; mode?: unknown; planId?: unknown; videos?: unknown };
  if (!f || typeof f !== 'object' || f.mode !== 'scoped-videos' || !Array.isArray(f.videos)) {
    return { ok: false, error: 'To ni datoteka načrta iz huba (Čiščenje → Prenesi).' };
  }
  if (f.source !== 'watchlater-hub' || typeof f.planId !== 'string') {
    return { ok: false, error: 'Datoteka ni iz Watch Later Huba (manjka planId). Uporabi datoteko, ki jo prenese hub.' };
  }
  const deleteIds: string[] = [];
  const protectedIds: string[] = [];
  for (const v of f.videos as { videoId?: unknown; status?: unknown }[]) {
    if (!isVideoId(v?.videoId)) continue;
    if (v.status === 'delete') deleteIds.push(v.videoId);
    else if (v.status === 'keep' || v.status === 'maybe') protectedIds.push(v.videoId);
  }
  if (!deleteIds.length) return { ok: false, error: 'Načrt nima nobenega videa za brisanje.' };
  return { ok: true, plan: { planId: f.planId, source: 'file', deleteIds, protectedIds, withdrawn: 0 } };
}
