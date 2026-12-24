import { z } from 'zod';
import { channelKey } from './channel';
import { DECISION_LABELS, normalizeTag, normalizeTags, type Decision } from './decision';
import { cleanText, foldText, videoCount } from './text';
import type { VideoRow } from './video';

/**
 * Rules (ported from the old hub's lib/domain/rules.mjs, rewritten):
 * - kinds: keyword (positive/negative words, optional channel and tag restriction), channel, tag;
 * - outcome: a tag in `rule_tags` and/or a decision;
 * - modes: suggest (only shown), apply_undecided (new/returned videos at import, or on demand),
 *   always (every import, also videos a rule decided before);
 * - a rule never changes a protected video or a decision the user set (`decision_source`).
 * The same functions build the preview and the changes that are written.
 */
export const RULE_KINDS = ['keyword', 'channel', 'tag'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const RULE_MODES = ['suggest', 'apply_undecided', 'always'] as const;
export type RuleMode = (typeof RULE_MODES)[number];
export type RuleDecision = Exclude<Decision, 'undecided'>;

export const RULE_KIND_LABELS: Record<RuleKind, string> = {
  keyword: 'Ključne besede',
  channel: 'Kanal',
  tag: 'Oznaka',
};

export const RULE_MODE_LABELS: Record<RuleMode, string> = {
  suggest: 'Samo predlog',
  apply_undecided: 'Uporabi na neodločenih',
  always: 'Vedno (ob vsakem uvozu)',
};

export const RULE_MODE_HELP: Record<RuleMode, string> = {
  suggest: 'Pravilo se samo prikaže pri videu, nič se ne zapiše.',
  apply_undecided: 'Ob uvozu odloči nove in vrnjene neodločene videe.',
  always: 'Ob vsakem uvozu znova preveri vse neodločene videe in videe, ki jih je odločilo pravilo.',
};

/** Lenient list of trimmed, distinct strings (rule and topic definitions). */
export const wordList = (max: number) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((list) => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const item of list) {
        const t = cleanText(item).slice(0, 100);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push(t);
        if (out.length >= max) break;
      }
      return out;
    });

export const ruleConfigSchema = z.object({
  keywords: wordList(50),
  negative: wordList(50),
  /** Channel keys (`UC…`, `@handle` or `name:…`, see channelKey()). */
  channels: wordList(50),
  /** Display names for the channel keys (only for the editor). */
  channelLabels: z.record(z.string(), z.string()).catch({}),
  tags: wordList(20),
  tagLogic: z.enum(['and', 'or']).catch('or'),
  /** Topic ids (any of them). Only for the keyword kind; needs the topic assignment when matching. */
  topics: wordList(20),
});
export type RuleConfig = z.infer<typeof ruleConfigSchema>;

export type Rule = {
  id: string;
  name: string;
  kind: RuleKind;
  config: RuleConfig;
  decision: RuleDecision | null;
  tag: string | null;
  mode: RuleMode;
  priority: number;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
};

export const emptyRuleConfig = (): RuleConfig => ruleConfigSchema.parse({});

const ruleRowSchema = z.object({
  id: z.string(),
  name: z.string().catch(''),
  kind: z.enum(RULE_KINDS),
  config: z.unknown(),
  decision: z.enum(['keep', 'maybe', 'delete']).nullable().catch(null),
  tag: z.string().nullable().catch(null),
  mode: z.enum(RULE_MODES).catch('suggest'),
  priority: z.number().int().catch(0),
  enabled: z.boolean().catch(true),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

/** Normalizes a row from the server (or a draft). Returns null for rows that cannot be used. */
export function normalizeRule(value: unknown): Rule | null {
  const res = ruleRowSchema.safeParse(value);
  if (!res.success) return null;
  const r = res.data;
  return {
    ...r,
    config: ruleConfigSchema.parse(r.config && typeof r.config === 'object' ? r.config : {}),
    tag: r.tag ? normalizeTag(r.tag) || null : null,
  };
}

/** Problems that make a rule unusable (shown in the editor; the server checks the basics too). */
export function validateRule(rule: Pick<Rule, 'name' | 'kind' | 'config' | 'decision' | 'tag'>): string[] {
  const errors: string[] = [];
  if (!cleanText(rule.name)) errors.push('Pravilo potrebuje ime.');
  if (!rule.decision && !normalizeTag(rule.tag ?? '')) errors.push('Pravilo mora postaviti odločitev ali oznako.');
  if (rule.kind === 'keyword' && !rule.config.keywords.length && !rule.config.tags.length && !rule.config.topics.length) errors.push('Vpiši vsaj eno ključno besedo ali izberi tematiko.');
  if (rule.kind === 'channel' && !rule.config.channels.length) errors.push('Izberi vsaj en kanal.');
  if (rule.kind === 'tag' && !rule.config.tags.length) errors.push('Vpiši vsaj eno oznako.');
  return errors;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------
/** Folded text split into words, padded with spaces: " the last of us ". */
export function wordText(value: string): string {
  return ' ' + foldText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
}

const hayCache = new WeakMap<object, string>();
function haystack(v: Pick<VideoRow, 'title' | 'channel_name' | 'channel_handle' | 'tags'>): string {
  let s = hayCache.get(v);
  if (s === undefined) {
    s = wordText([v.title, v.channel_name ?? '', (v.channel_handle ?? '').replace(/^@/, ''), ...v.tags].join(' '));
    hayCache.set(v, s);
  }
  return s;
}

/**
 * Whole words or phrases; `react*` matches the start of a word. The old hub matched substrings,
 * so "art" matched "party" and "ep" matched almost everything.
 */
export function keywordMatches(hay: string, keyword: string): boolean {
  const needle = keywordNeedle(keyword);
  return needle !== null && hay.includes(needle);
}

/** What a keyword looks for in a wordText(): " kw ", " kw" for `kw*`, null when nothing is left of it. */
export function keywordNeedle(keyword: string): string | null {
  const kw = wordText(keyword.replace(/\*+$/, '')).trim();
  if (!kw) return null;
  return keyword.trim().endsWith('*') ? ' ' + kw : ' ' + kw + ' ';
}

/** video id → topic ids (assignTopics). */
export type TopicsOf = ReadonlyMap<string, readonly string[]>;

/** Without the topic assignment a rule with a topic matches nothing. */
export const ruleUsesTopics = (r: Pick<Rule, 'kind' | 'config'>): boolean => r.kind === 'keyword' && r.config.topics.length > 0;

type Matchable = Pick<VideoRow, 'video_id' | 'title' | 'channel_name' | 'channel_handle' | 'channel_id' | 'tags'>;

function tagsMatch(v: Matchable, tags: string[], logic: 'and' | 'or'): boolean {
  const have = new Set(v.tags.map((t) => foldText(t)));
  const hits = tags.map((t) => have.has(foldText(t)));
  return logic === 'and' ? hits.every(Boolean) : hits.some(Boolean);
}

export function ruleMatches(rule: Pick<Rule, 'kind' | 'config'>, v: Matchable, topicsOf?: TopicsOf): boolean {
  const c = rule.config;
  if (rule.kind === 'channel') return c.channels.includes(channelKey(v));
  if (rule.kind === 'tag') return c.tags.length > 0 && tagsMatch(v, c.tags, c.tagLogic);
  if (c.channels.length && !c.channels.includes(channelKey(v))) return false;
  if (c.tags.length && !tagsMatch(v, c.tags, c.tagLogic)) return false;
  if (c.topics.length) {
    const have = topicsOf?.get(v.video_id);
    if (!have || !c.topics.some((t) => have.includes(t))) return false;
  }
  const hay = haystack(v);
  if (c.keywords.length && !c.keywords.some((k) => keywordMatches(hay, k))) return false;
  if (c.negative.some((k) => keywordMatches(hay, k))) return false;
  return c.keywords.length > 0 || c.tags.length > 0 || c.topics.length > 0;
}

/** Higher priority first; equal priority: older rule first (stable, deterministic). */
export function sortRules<T extends Pick<Rule, 'priority' | 'id' | 'created_at'>>(rules: readonly T[]): T[] {
  return [...rules].sort((a, b) => b.priority - a.priority || (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));
}

export type RuleEvaluation = {
  matches: Rule[];
  /** Winning decision (highest priority rule with a decision). */
  decision: RuleDecision | null;
  decisionRule: Rule | null;
  tags: string[];
  /** Matching rules want different decisions. */
  conflict: boolean;
};

/** Every matching rule for one video (`rules` must already be sorted). */
export function evaluateRules(v: Matchable, rules: readonly Rule[], topicsOf?: TopicsOf): RuleEvaluation {
  const matches = rules.filter((r) => ruleMatches(r, v, topicsOf));
  const decisionRule = matches.find((r) => r.decision) ?? null;
  const decisions = new Set(matches.map((r) => r.decision).filter(Boolean));
  return {
    matches,
    decision: decisionRule?.decision ?? null,
    decisionRule,
    tags: normalizeTags(matches.map((r) => r.tag).filter((t): t is string => !!t)),
    conflict: decisions.size > 1,
  };
}

/** May a rule set this video's decision? Never protected videos or decisions the user set. */
export function ruleCanDecide(v: Pick<VideoRow, 'present' | 'protected' | 'decision' | 'decision_source'>): boolean {
  if (!v.present || v.protected) return false;
  if (v.decision_source?.startsWith('rule:')) return true;
  return v.decision === 'undecided' && !v.decision_source;
}

export function ruleIdOfSource(source: string | null | undefined): string | null {
  return source?.startsWith('rule:') ? source.slice(5) : null;
}

// ---------------------------------------------------------------------------
// Planning the changes (preview = what is written)
// ---------------------------------------------------------------------------
export type RuleChange = {
  video_id: string;
  rule_id: string;
  decision?: RuleDecision;
  add_rule_tags?: string[];
};

export type RuleConflict = { video_id: string; title: string; rules: { id: string; name: string; decision: RuleDecision | null }[]; winner: string | null };

export type RuleScope =
  /** At import: `always` rules on every present video, `apply_undecided` only on new/returned ones. */
  | { kind: 'import'; newIds: ReadonlySet<string> }
  /** "Uporabi na obstoječih": the chosen rules on every present video (any mode). */
  | { kind: 'manual'; ruleIds: ReadonlySet<string> };

export type RulePlan = {
  changes: RuleChange[];
  /** Videos per rule that it matches in scope. */
  matched: Map<string, number>;
  decisions: { video: VideoRow; from: Decision; to: RuleDecision; rule: Rule }[];
  tagged: number;
  conflicts: RuleConflict[];
  /** A rule wanted to decide, but the video is protected or decided by the user. */
  skippedManual: VideoRow[];
  skippedProtected: VideoRow[];
};

function rulesInScope(rules: readonly Rule[], scope: RuleScope, videoId: string): Rule[] {
  if (scope.kind === 'manual') return rules.filter((r) => scope.ruleIds.has(r.id));
  return rules.filter((r) => r.enabled && (r.mode === 'always' || (r.mode === 'apply_undecided' && scope.newIds.has(videoId))));
}

export function planRuleChanges(videos: readonly VideoRow[], rules: readonly Rule[], scope: RuleScope, topicsOf?: TopicsOf): RulePlan {
  const sorted = sortRules(rules.filter((r) => scope.kind === 'manual' || r.mode !== 'suggest'));
  const plan: RulePlan = { changes: [], matched: new Map(), decisions: [], tagged: 0, conflicts: [], skippedManual: [], skippedProtected: [] };
  if (!sorted.length) return plan;
  for (const v of videos) {
    if (!v.present) continue;
    const applicable = rulesInScope(sorted, scope, v.video_id);
    if (!applicable.length) continue;
    const ev = evaluateRules(v, applicable, topicsOf);
    if (!ev.matches.length) continue;
    for (const r of ev.matches) plan.matched.set(r.id, (plan.matched.get(r.id) ?? 0) + 1);
    if (ev.conflict) {
      plan.conflicts.push({
        video_id: v.video_id,
        title: v.title,
        rules: ev.matches.filter((r) => r.decision).map((r) => ({ id: r.id, name: r.name, decision: r.decision })),
        winner: ev.decisionRule?.id ?? null,
      });
    }
    const have = new Set(v.rule_tags.map((t) => t.toLowerCase()));
    const addTags = ev.tags.filter((t) => !have.has(t.toLowerCase()));
    const change: RuleChange = { video_id: v.video_id, rule_id: (ev.decisionRule ?? ev.matches[0]!).id };
    if (ev.decisionRule && ev.decision && ev.decision !== v.decision) {
      if (ruleCanDecide(v)) {
        change.decision = ev.decision;
        plan.decisions.push({ video: v, from: v.decision, to: ev.decision, rule: ev.decisionRule });
      } else if (v.protected) plan.skippedProtected.push(v);
      else plan.skippedManual.push(v);
    }
    if (addTags.length) {
      change.add_rule_tags = addTags;
      plan.tagged++;
    }
    if (change.decision || change.add_rule_tags) plan.changes.push(change);
  }
  return plan;
}

/** Applies planned changes locally (the server does the same in private.apply_rule_changes_core). */
export function applyRuleChanges(videos: readonly VideoRow[], changes: readonly RuleChange[]): VideoRow[] {
  const byId = new Map(changes.map((c) => [c.video_id, c]));
  return videos.map((v) => {
    const c = byId.get(v.video_id);
    if (!c) return v;
    const next = { ...v };
    if (c.decision && ruleCanDecide(v)) {
      next.decision = c.decision;
      next.decision_source = 'rule:' + c.rule_id;
    }
    if (c.add_rule_tags?.length) next.rule_tags = normalizeTags([...v.rule_tags, ...c.add_rule_tags]);
    return next;
  });
}

export function describeRulePlan(plan: RulePlan): string {
  const parts: string[] = [];
  const by: Partial<Record<RuleDecision, number>> = {};
  for (const d of plan.decisions) by[d.to] = (by[d.to] ?? 0) + 1;
  for (const d of ['keep', 'maybe', 'delete'] as const) if (by[d]) parts.push(`${DECISION_LABELS[d]}: ${videoCount(by[d]!)}`);
  if (plan.tagged) parts.push(`oznaka: ${videoCount(plan.tagged)}`);
  return parts.length ? parts.join(', ') : 'brez sprememb';
}

/** Rule outcome for a payload the server accepts (no extra keys). */
export function ruleChangesPayload(changes: readonly RuleChange[]) {
  return changes.map((c) => ({
    video_id: c.video_id,
    rule_id: c.rule_id,
    ...(c.decision ? { decision: c.decision } : {}),
    ...(c.add_rule_tags?.length ? { add_rule_tags: c.add_rule_tags } : {}),
  }));
}
