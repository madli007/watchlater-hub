import type { DeleteRun } from './execute';

/**
 * Reconciliation after a run (or a stop): compares the run with the freshly reloaded list.
 * Same shape as script 0.9.0's "delete-reconciliation-report", which the hub already reads.
 * Only targets that were on the list at the start can be "confirmed removed".
 */
export function buildReconciliationReport(run: DeleteRun, currentIds: ReadonlySet<string>, reconciledAt: string, scriptVersion: string) {
  const confirmedRemoved = run.targetIds.filter((id) => !currentIds.has(id));
  const remainingCandidates = run.targetIds.filter((id) => currentIds.has(id));
  const protectedPresent = run.protectedIds.filter((id) => currentIds.has(id));
  const missingProtected = run.protectedIds.filter((id) => !currentIds.has(id));
  return {
    schemaVersion: 1,
    source: 'watchlater-hub-userscript',
    mode: 'delete-reconciliation-report' as const,
    runId: run.planId,
    scriptVersion,
    executionStatus: run.status,
    stopReason: run.message ?? run.stopReason ?? undefined,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    reconciledAt,
    summary: {
      plannedTargets: run.targetIds.length,
      confirmedRemoved: confirmedRemoved.length,
      remainingCandidates: remainingCandidates.length,
      protectedExpected: run.protectedIds.length,
      missingProtected: missingProtected.length,
      failures: run.failures.length,
      notFound: run.notFound.length,
      currentPlaylistVideos: currentIds.size,
    },
    confirmedRemoved,
    remainingCandidates,
    protectedPresent,
    missingProtected,
    failures: run.failures.map((f) => ({ videoId: f.videoId, error: f.error })),
    notFound: run.notFound,
  };
}

export type ReconciliationReport = ReturnType<typeof buildReconciliationReport>;

export function reportFileName(at: string): string {
  return `watchlater_reconciliation_${at.slice(0, 19).replace(/[:T]/g, '-')}.json`;
}
