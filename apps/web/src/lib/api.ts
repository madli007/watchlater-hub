import type { ActivityDay, DecisionPatch, ImportPreview, ImportRules, ParsedExport, PlanItem, Rule, Topic, TopicOverride, VideoRow, WatchPlan } from '@wlh/domain';
import { normalizeOverrides, normalizeRule, normalizeTopic, normalizeTopicOverride } from '@wlh/domain';
import { chunk, IMPORT_CHUNK_SIZE } from '@wlh/domain';
import { BackendError, isNetworkError, type Backend, type Overview } from './backend';

export type ImportRecord = {
  id: string;
  request_id: string | null;
  source: 'userscript' | 'file';
  status: 'pending' | 'committed' | 'rejected';
  fingerprint: string | null;
  schema_version: number | null;
  exported_at: string | null;
  item_count: number;
  counts: Partial<Record<'total' | 'added' | 'removed' | 'returned' | 'changed' | 'unchanged' | 'present_after' | 'rules_changed', number>> & { reason?: string; rules_action_id?: string | null };
  warnings: { code: string; message: string }[];
  created_at: string;
  committed_at: string | null;
};

export type ServerUserState = { decision: VideoRow['decision']; protected: boolean; tags: string[]; note: string; decision_source?: string | null; rule_tags?: string[]; version: number };

export type ApplyResult = {
  action_id: string;
  applied: { video_id: string; version: number }[];
  conflicts: { video_id: string; reason: 'version' | 'missing'; server: ServerUserState | null }[];
  changed: number;
  replayed: boolean;
};

export type UndoResult = {
  status: 'undone' | 'already_undone';
  restored: { video_id: string; version: number }[];
  skipped: { video_id: string; server: ServerUserState | null }[];
  action_id?: string;
};

export type ActionRecord = {
  id: string;
  request_id: string | null;
  action: string;
  payload: { count?: number; undo_of?: string; kind?: string; items?: { video_id: string }[] };
  created_at: string;
  undone_at: string | null;
};

export type CleanupRun = {
  id: string;
  status: 'draft' | 'approved' | 'executing' | 'reconciled' | 'cancelled';
  video_ids: string[];
  created_at: string;
  approved_at: string | null;
  exported_at: string | null;
  reconciled_at: string | null;
  script_claimed_at: string | null;
  script_report: unknown;
  script_report_at: string | null;
};

export type IngestScope = 'ingest' | 'cleanup';

export type IngestToken = {
  id: string;
  name: string;
  prefix: string;
  scopes: IngestScope[];
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export type ReconciliationRecord = {
  id: string;
  cleanup_run_id: string;
  confirmed_removed: string[];
  still_present: string[];
  protected_missing: string[];
  report: { marked_absent?: number; runId?: string | null };
  created_at: string;
};

export type SavedView = { id: string; name: string; filters: unknown; is_default: boolean; created_at: string };

export const getOverview = (b: Backend) => b.rpc<Overview>('get_overview');
export const getVideos = (b: Backend) => b.rpc<VideoRow[]>('get_videos');
export const listImports = (b: Backend, limit = 200) =>
  b.select<ImportRecord>('imports', { order: { column: 'created_at', ascending: false }, limit });
export const listActions = (b: Backend, limit = 200) =>
  b.select<ActionRecord>('action_log', { columns: 'id, request_id, action, created_at, undone_at, payload', order: { column: 'created_at', ascending: false }, limit });
export const listCleanupRuns = (b: Backend, limit = 20) =>
  b.select<CleanupRun>('cleanup_runs', { order: { column: 'created_at', ascending: false }, limit });
export const listReconciliations = (b: Backend, limit = 20) =>
  b.select<ReconciliationRecord>('reconciliations', { order: { column: 'created_at', ascending: false }, limit });
export const listSavedViews = (b: Backend) => b.select<SavedView>('saved_views', { order: { column: 'name', ascending: true } });

export const applyDecisions = (b: Backend, requestId: string, label: string, changes: { video_id: string; expected_version: number; patch: DecisionPatch }[]) =>
  b.rpc<ApplyResult>('apply_decisions', { p_request_id: requestId, p_action: label.slice(0, 200), p_changes: changes });

export const undoAction = (b: Backend, requestId: string, target: string) => b.rpc<UndoResult>('undo_action', { p_request_id: requestId, p_action: target });

/** Retries an idempotent call while the connection is down (stage/commit are safe to repeat). */
async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let wait = 800;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isNetworkError(e) || i >= attempts) throw e;
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 8000);
    }
  }
}

export type CommitImportResult = {
  status: 'committed' | 'rejected';
  import_id: string;
  reason?: string;
  replayed: boolean;
  rules?: RulesResult;
} & Partial<Record<'added' | 'removed' | 'returned' | 'changed' | 'unchanged' | 'present_after' | 'total', number>>;

/**
 * Stages the preview rows in chunks and commits them in one server transaction.
 * `requestId` is fixed per preview: pressing "Potrdi" twice resumes the same import.
 */
export async function runImport(
  b: Backend,
  requestId: string,
  parsed: ParsedExport,
  preview: ImportPreview,
  rules: ImportRules['payload'],
  onProgress: (done: number, total: number) => void,
): Promise<CommitImportResult> {
  const begin = await withRetry(() =>
    b.rpc<{ import_id: string; status: string }>('begin_import', {
      p_request_id: requestId,
      p_meta: {
        item_count: preview.rows.length,
        schema_version: parsed.schemaVersion,
        exported_at: parsed.exportedAt,
        fingerprint: preview.fingerprint,
        script_version: parsed.scriptVersion,
        reported_total: parsed.reportedTotal,
        warnings: preview.warnings.map((w) => ({ code: w.code, message: w.message })),
      },
    }),
  );
  if (begin.status === 'pending') {
    const chunks = chunk(preview.rows, IMPORT_CHUNK_SIZE);
    let done = 0;
    onProgress(0, preview.rows.length);
    for (let i = 0; i < chunks.length; i++) {
      await withRetry(() => b.rpc('stage_import_items', { p_import_id: begin.import_id, p_chunk: i, p_items: chunks[i] }));
      done += chunks[i]!.length;
      onProgress(done, preview.rows.length);
    }
  }
  return withRetry(() => b.rpc<CommitImportResult>('commit_import', { p_import_id: begin.import_id, p_baseline_import_id: preview.baselineImportId, p_rules: rules }));
}

export const getIngestTokens = (b: Backend) => b.rpc<IngestToken[]>('get_ingest_tokens');
/** The token itself is in the result exactly once; the server keeps only its hash. */
export const createIngestToken = (b: Backend, name: string, scopes: IngestScope[]) =>
  b.rpc<IngestToken & { token: string }>('create_ingest_token', { p_name: name, p_scopes: scopes });
export const revokeIngestToken = (b: Backend, id: string) => b.rpc('revoke_ingest_token', { p_id: id });
export const discardImport = (b: Backend, id: string) => b.rpc('discard_import', { p_import_id: id });
export const discardScriptReport = (b: Backend, runId: string) => b.rpc('discard_script_report', { p_run_id: runId });

export type ScriptPayload = {
  import: ImportRecord & { reported_total: number | null; script_version: string | null; source_meta: { locale?: string; hidden_unavailable?: number } | null };
  videos: unknown[];
};
export const getIngestPayload = (b: Backend, importId: string) => b.rpc<ScriptPayload | null>('get_ingest_payload', { p_import_id: importId });

/** Script warnings that need the same "I understand" confirmation as serious preview warnings. */
export const SERIOUS_SCRIPT_WARNINGS = new Set(['script_incomplete_load', 'script_missing']);

/**
 * Commits a reviewed userscript import: the hub stages its own preview rows into the waiting import
 * (adopt → stage → commit), so the result is exactly what a file import would give.
 */
export async function runScriptImport(
  b: Backend,
  importId: string,
  preview: ImportPreview,
  warnings: { code: string; message: string }[],
  rules: ImportRules['payload'],
  onProgress: (done: number, total: number) => void,
): Promise<CommitImportResult> {
  await withRetry(() =>
    b.rpc('adopt_script_import', {
      p_import_id: importId,
      p_meta: { item_count: preview.rows.length, fingerprint: preview.fingerprint, warnings: warnings.map((w) => ({ code: w.code, message: w.message })) },
    }),
  );
  const chunks = chunk(preview.rows, IMPORT_CHUNK_SIZE);
  let done = 0;
  onProgress(0, preview.rows.length);
  for (let i = 0; i < chunks.length; i++) {
    await withRetry(() => b.rpc('stage_import_items', { p_import_id: importId, p_chunk: i, p_items: chunks[i] }));
    done += chunks[i]!.length;
    onProgress(done, preview.rows.length);
  }
  return withRetry(() => b.rpc<CommitImportResult>('commit_import', { p_import_id: importId, p_baseline_import_id: preview.baselineImportId, p_rules: rules }));
}

/** The rules changed after the preview was built (another tab or device): rebuild the preview. */
export function isRulesChanged(e: unknown): boolean {
  return e instanceof BackendError && /rules_changed/.test(e.message);
}

// ---------------------------------------------------------------------------
// Rules, group corrections, watch plans, activity (prompt 04)
// ---------------------------------------------------------------------------
export type RulesResult = { applied: number; changed: number; skipped: string[]; action_id: string | null };
export type RulesState = { revision: string; rules: Rule[] };

export async function getRules(b: Backend): Promise<RulesState> {
  const res = await b.rpc<{ revision: string; rules: unknown[] }>('get_rules');
  return { revision: res.revision, rules: res.rules.map(normalizeRule).filter((r): r is Rule => r !== null) };
}
export const saveRule = (b: Backend, rule: Partial<Rule>) => b.rpc<{ rule: unknown; revision: string }>('save_rule', { p_rule: rule });
export const deleteRule = (b: Backend, id: string) => b.rpc<{ revision: string }>('delete_rule', { p_id: id });
export const applyRuleChangesRpc = (b: Backend, requestId: string, label: string, revision: string, changes: unknown[]) =>
  b.rpc<RulesResult>('apply_rule_changes', { p_request_id: requestId, p_label: label.slice(0, 200), p_revision: revision, p_changes: changes });

export const listGroupOverrides = async (b: Backend) => normalizeOverrides(await b.select<unknown>('group_overrides', { order: { column: 'created_at', ascending: true } }));
export const saveGroupOverride = (b: Backend, kind: string, payload: Record<string, unknown>) => b.rpc<{ id: string }>('save_group_override', { p_override: { kind, payload } });
export const deleteGroupOverride = (b: Backend, id: string) => b.rpc('delete_group_override', { p_id: id });

export const getWatchPlans = (b: Backend) => b.rpc<WatchPlan[]>('get_watch_plans');
export const saveWatchPlan = (b: Backend, plan: { id?: string; name: string; budget_minutes?: number; items?: Pick<PlanItem, 'video_id' | 'outcome'>[] }) =>
  b.rpc<{ id: string }>('save_watch_plan', { p_plan: plan });
export const deleteWatchPlan = (b: Backend, id: string) => b.rpc('delete_watch_plan', { p_id: id });

export const getActivity = (b: Backend) => b.rpc<ActivityDay[]>('get_activity');

// Topics (prompt 05): definitions and manual corrections; membership is computed on the client.
export type TopicsState = { topics: Topic[]; overrides: TopicOverride[] };
export type TopicOverrideChange = { include: string[]; exclude: string[]; clear: string[] };

export async function getTopics(b: Backend): Promise<TopicsState> {
  const res = await b.rpc<{ topics: unknown[]; overrides: unknown[] }>('get_topics');
  return {
    topics: res.topics.map(normalizeTopic).filter((t): t is Topic => t !== null),
    overrides: res.overrides.map(normalizeTopicOverride).filter((o): o is TopicOverride => o !== null),
  };
}
export async function saveTopic(b: Backend, topic: { id?: string; name: string; config: Topic['config'] }): Promise<Topic> {
  const saved = normalizeTopic(await b.rpc<unknown>('save_topic', { p_topic: topic }));
  if (!saved) throw new Error('Strežnik je vrnil neveljavno tematiko.');
  return saved;
}
export const deleteTopic = (b: Backend, id: string) => b.rpc('delete_topic', { p_id: id });
export const setTopicOverrides = (b: Backend, topicId: string, c: TopicOverrideChange) =>
  b.rpc<{ previous: { video_id: string; kind: 'include' | 'exclude' }[] }>('set_topic_overrides', { p_topic_id: topicId, p_include: c.include, p_exclude: c.exclude, p_clear: c.clear });

export function describeError(e: unknown): string {
  if (e instanceof BackendError) {
    if (e.kind === 'network') return 'Ni povezave s strežnikom. Poskusi znova, ko bo povezava spet delovala.';
    if (e.kind === 'auth') return 'Seja je potekla. Prijavi se znova.';
    const inUse = /topic_in_use: (.*)/.exec(e.message);
    if (inUse) return `Tematiko uporabljajo pravila: ${inUse[1]}. Najprej jih spremeni ali izbriši.`;
    if (/a topic with this name already exists/.test(e.message)) return 'Tematika s tem imenom že obstaja.';
    return `Strežnik je zavrnil zahtevo: ${e.message}`;
  }
  return e instanceof Error ? e.message : String(e);
}
