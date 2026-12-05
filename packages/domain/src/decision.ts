import { z } from 'zod';

export const DECISIONS = ['undecided', 'keep', 'maybe', 'delete'] as const;
export const decisionSchema = z.enum(DECISIONS);
export type Decision = z.infer<typeof decisionSchema>;

export const DECISION_LABELS: Record<Decision, string> = {
  undecided: 'Neodločeno',
  keep: 'Obdrži',
  maybe: 'Mogoče',
  delete: 'Izbriši',
};

/** keep and maybe are protected from imports and cleanup plans. */
export function isDecisionProtected(decision: Decision): boolean {
  return decision === 'keep' || decision === 'maybe';
}

/** A video may enter a cleanup plan only if it is present, marked delete and not manually protected. */
export function isCleanupCandidate(video: { decision: Decision; protected: boolean; present: boolean }): boolean {
  return video.present && !video.protected && video.decision === 'delete';
}
