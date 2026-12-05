import { z } from 'zod';
import { isCleanupCandidate, isDecisionProtected } from './decision';
import { cleanText } from './text';
import type { VideoRow } from './video';

export type CleanupDraft = {
  ids: string[];
  excluded: { protectedDelete: number; absentDelete: number };
};

/** Same rule as the server (`private.create_cleanup_draft`): present, not protected, decision delete. */
export function buildCleanupDraft(videos: readonly VideoRow[]): CleanupDraft {
  const ids: string[] = [];
  let protectedDelete = 0;
  let absentDelete = 0;
  for (const v of [...videos].sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9))) {
    if (v.decision !== 'delete') continue;
    if (isCleanupCandidate(v)) ids.push(v.video_id);
    else if (!v.present) absentDelete++;
    else protectedDelete++;
  }
  return { ids, excluded: { protectedDelete, absentDelete } };
}

export type DriftReason = 'not_delete' | 'protected' | 'absent' | 'missing';
export const DRIFT_LABELS: Record<DriftReason, string> = {
  not_delete: 'odločitev ni več »Izbriši«',
  protected: 'video je zdaj zaščiten',
  absent: 'videa ni več na seznamu',
  missing: 'video ne obstaja',
};

/** Has anything changed since the plan was approved? (the plan itself stays frozen) */
export function checkPlanDrift(planIds: readonly string[], byId: ReadonlyMap<string, VideoRow>): { videoId: string; reason: DriftReason }[] {
  const out: { videoId: string; reason: DriftReason }[] = [];
  for (const id of planIds) {
    const v = byId.get(id);
    if (!v) out.push({ videoId: id, reason: 'missing' });
    else if (!v.present) out.push({ videoId: id, reason: 'absent' });
    else if (v.protected) out.push({ videoId: id, reason: 'protected' });
    else if (v.decision !== 'delete') out.push({ videoId: id, reason: 'not_delete' });
  }
  return out;
}

export type ScriptScopedFile = {
  schemaVersion: 1;
  source: 'watchlater-hub';
  mode: 'scoped-videos';
  scope: string;
  exportedAt: string;
  planId: string;
  videos: { videoId: string; status: 'delete' | 'keep' | 'maybe'; title: string; channel: string }[];
};

/**
 * Cleanup file for the existing userscript 0.9.0 (`parseScopedPayload`, mode "scoped-videos").
 * Targets have status "delete"; present keep/maybe/protected videos are listed as keep/maybe so the
 * script's reconciliation reports them if they disappear. Videos not listed are never touched.
 */
export function buildScriptCleanupFile(
  run: { id: string; video_ids: readonly string[] },
  videos: readonly VideoRow[],
  exportedAt: string,
): ScriptScopedFile {
  const byId = new Map(videos.map((v) => [v.video_id, v]));
  const targets = new Set(run.video_ids);
  const entry = (id: string, status: 'delete' | 'keep' | 'maybe') => {
    const v = byId.get(id);
    return { videoId: id, status, title: v?.title ?? '', channel: v?.channel_name ?? '' };
  };
  const list = run.video_ids.map((id) => entry(id, 'delete'));
  for (const v of videos) {
    if (!v.present || targets.has(v.video_id)) continue;
    if (v.decision === 'maybe') list.push(entry(v.video_id, 'maybe'));
    else if (isDecisionProtected(v.decision) || v.protected) list.push(entry(v.video_id, 'keep'));
  }
  return {
    schemaVersion: 1,
    source: 'watchlater-hub',
    mode: 'scoped-videos',
    scope: `Watch Later Hub ${run.id.slice(0, 8)} (${run.video_ids.length} za brisanje)`,
    exportedAt,
    planId: run.id,
    videos: list,
  };
}

// ---------------------------------------------------------------------------
// Reconciliation report from the userscript ("delete-reconciliation-report")
// ---------------------------------------------------------------------------
const idList = z
  .array(z.union([z.string(), z.object({ videoId: z.string() }).loose()]))
  .optional()
  .catch(undefined)
  .transform((items) => [...new Set((items ?? []).map((i) => cleanText(typeof i === 'string' ? i : i.videoId)).filter(Boolean))]);

export const reconciliationReportSchema = z.object({
  mode: z.literal('delete-reconciliation-report'),
  runId: z.string().optional().catch(undefined),
  reconciledAt: z.string().optional().catch(undefined),
  executionMode: z.string().optional().catch(undefined),
  confirmedRemoved: idList,
  remainingCandidates: idList,
  protectedPresent: idList,
  missingProtected: idList,
});

export type ReconciliationReport = {
  runId: string | null;
  reconciledAt: string | null;
  confirmedRemoved: string[];
  stillPresent: string[];
  protectedPresent: string[];
  protectedMissing: string[];
};

export function parseReconciliationReport(input: unknown): { ok: true; data: ReconciliationReport } | { ok: false; error: string } {
  const mode = input && typeof input === 'object' ? (input as { mode?: unknown }).mode : undefined;
  if (mode === 'delete-execution-report') {
    return { ok: false, error: 'To je poročilo o izvajanju, ne o preverjanju. Šteje samo »delete-reconciliation-report« (skripta ga naredi po ponovnem nalaganju seznama).' };
  }
  const res = reconciliationReportSchema.safeParse(input);
  if (!res.success) return { ok: false, error: 'Datoteka ni poročilo skripte o preverjanju brisanja (mode »delete-reconciliation-report«).' };
  const d = res.data;
  const protectedMissing = d.missingProtected;
  const report: ReconciliationReport = {
    runId: d.runId ?? null,
    reconciledAt: d.reconciledAt ?? null,
    confirmedRemoved: d.confirmedRemoved,
    stillPresent: d.remainingCandidates,
    protectedPresent: d.protectedPresent.filter((id) => !protectedMissing.includes(id)),
    protectedMissing,
  };
  if (!report.confirmedRemoved.length && !report.stillPresent.length && !report.protectedMissing.length && !report.protectedPresent.length) {
    return { ok: false, error: 'Poročilo ne vsebuje rezultatov.' };
  }
  return { ok: true, data: report };
}

export type ReconciliationPreview = {
  confirmedRemoved: string[];
  stillPresent: string[];
  protectedMissing: string[];
  /** In the report but not in this plan: ignored. */
  notInPlan: string[];
  /** In the plan but the report says nothing about them (script excluded them, e.g. unavailable). */
  notInReport: string[];
  problems: string[];
};

export function buildReconciliationPreview(report: ReconciliationReport, planIds: readonly string[]): ReconciliationPreview {
  const plan = new Set(planIds);
  const confirmedRemoved = report.confirmedRemoved.filter((id) => plan.has(id));
  const stillPresent = report.stillPresent.filter((id) => plan.has(id));
  const mentioned = new Set([...report.confirmedRemoved, ...report.stillPresent]);
  const notInPlan = [...mentioned].filter((id) => !plan.has(id));
  const notInReport = planIds.filter((id) => !mentioned.has(id));
  const problems: string[] = [];
  if (mentioned.size && notInPlan.length / mentioned.size > 0.5) {
    problems.push('Večina videov iz poročila ni v tem načrtu. Je to poročilo za drug načrt?');
  } else if (notInPlan.length) {
    problems.push(`${notInPlan.length} videov iz poročila ni v načrtu; bodo prezrti.`);
  }
  if (report.protectedMissing.length) {
    problems.push(`${report.protectedMissing.length} zaščitenih videov (obdrži/mogoče) ni več na seznamu na YouTubu!`);
  }
  if (notInReport.length) problems.push(`${notInReport.length} videov iz načrta skripta ni obdelala (npr. nedostopni ali niso bili najdeni).`);
  if (stillPresent.length) problems.push(`${stillPresent.length} videov je še vedno na seznamu (lahko jih poskusiš znova).`);
  return { confirmedRemoved, stillPresent, protectedMissing: report.protectedMissing, notInPlan, notInReport, problems };
}
