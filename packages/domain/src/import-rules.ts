import type { ImportPreview } from './import-diff';
import { buildGroups, type GroupOverride } from './grouping';
import { planRuleChanges, ruleChangesPayload, ruleUsesTopics, type Rule, type RulePlan, type TopicsOf } from './rules';
import { assignTopics, type Topic, type TopicOverride } from './topics';
import type { VideoRow } from './video';

/**
 * State of the account right after the import (metadata from the export, user state kept),
 * so the rules see exactly what they will see on the server.
 */
export function videosAfterImport(preview: ImportPreview, current: readonly VideoRow[]): VideoRow[] {
  const byId = new Map(current.map((v) => [v.video_id, v]));
  const incoming = new Set(preview.rows.map((r) => r.video_id));
  const out: VideoRow[] = [];
  for (const meta of preview.rows) {
    const prev = byId.get(meta.video_id);
    out.push(
      prev
        ? { ...prev, ...meta, present: true, archived_at: null }
        : {
            ...meta,
            decision: 'undecided',
            decision_source: null,
            protected: false,
            tags: [],
            rule_tags: [],
            note: '',
            present: true,
            archived_at: null,
            first_seen_import: null,
            last_seen_import: null,
            version: 1,
            updated_at: '',
          },
    );
  }
  for (const v of current) if (!incoming.has(v.video_id)) out.push({ ...v, present: false });
  return out;
}

export type ImportRules = {
  revision: string;
  plan: RulePlan;
  /** What commit_import receives (p_rules). */
  payload: { revision: string; changes: ReturnType<typeof ruleChangesPayload> };
};

export type TopicInputs = { topics: readonly Topic[]; topicOverrides: readonly TopicOverride[]; groupOverrides: readonly GroupOverride[] };

/** Topics of the list as it will be after the import (new videos and new series included). */
function topicsAfterImport(after: readonly VideoRow[], rules: readonly Rule[], t: TopicInputs | undefined): TopicsOf | undefined {
  if (!t || !rules.some((r) => r.enabled && r.mode !== 'suggest' && ruleUsesTopics(r))) return undefined;
  const present = after.filter((v) => v.present);
  const needsSeries = t.topics.some((x) => x.config.series.length);
  const grouping = needsSeries ? buildGroups(present, t.groupOverrides) : { groupOf: new Map<string, string>(), byId: new Map() };
  return assignTopics(present, t.topics, t.topicOverrides, grouping).topicsOf;
}

/** Rule outcome of an import: `always` rules on all present videos, `apply_undecided` on new and returned ones. */
export function planImportRules(preview: ImportPreview, current: readonly VideoRow[], rules: readonly Rule[], revision: string, topics?: TopicInputs): ImportRules {
  const after = videosAfterImport(preview, current);
  const newIds = new Set([...preview.added, ...preview.returned].map((v) => v.video_id));
  const plan = planRuleChanges(after, rules, { kind: 'import', newIds }, topicsAfterImport(after, rules, topics));
  return { revision, plan, payload: { revision, changes: ruleChangesPayload(plan.changes) } };
}
