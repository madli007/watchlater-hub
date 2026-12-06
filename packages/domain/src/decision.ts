import { z } from 'zod';
import { cleanText, truncate, videoCount } from './text';

export const DECISIONS = ['undecided', 'keep', 'maybe', 'delete'] as const;
export const decisionSchema = z.enum(DECISIONS);
export type Decision = z.infer<typeof decisionSchema>;

export const DECISION_LABELS: Record<Decision, string> = {
  undecided: 'Neodločeno',
  keep: 'Obdrži',
  maybe: 'Mogoče',
  delete: 'Izbriši',
};

/** Keyboard shortcut per decision (triage). */
export const DECISION_KEYS: Record<Decision, string> = { keep: '1', maybe: '2', delete: '3', undecided: '0' };

/** keep and maybe are protected from imports and cleanup plans. */
export function isDecisionProtected(decision: Decision): boolean {
  return decision === 'keep' || decision === 'maybe';
}

/** A video may enter a cleanup plan only if it is present, marked delete and not manually protected. */
export function isCleanupCandidate(video: { decision: Decision; protected: boolean; present: boolean }): boolean {
  return video.present && !video.protected && video.decision === 'delete';
}

// ---------------------------------------------------------------------------
// Patches (what `apply_decisions` accepts)
// ---------------------------------------------------------------------------
export const MAX_TAG_LENGTH = 50;
export const MAX_TAGS = 50;
export const MAX_NOTE_LENGTH = 10_000;

export function normalizeTag(value: unknown): string {
  return truncate(cleanText(value), MAX_TAG_LENGTH);
}

export function normalizeTags(values: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    const t = normalizeTag(v);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export type DecisionPatch = {
  decision?: Decision;
  protected?: boolean;
  note?: string;
  tags?: string[];
  add_tags?: string[];
  remove_tags?: string[];
};

export type UserState = { decision: Decision; protected: boolean; tags: string[]; note: string; decision_source?: string | null };

/** Applies a patch the same way the server does (`private.apply_patch`). */
export function applyPatch<T extends UserState>(video: T, patch: DecisionPatch): T {
  let tags = patch.tags ? normalizeTags(patch.tags) : video.tags;
  if (patch.add_tags?.length) tags = normalizeTags([...tags, ...patch.add_tags]);
  if (patch.remove_tags?.length) {
    const remove = new Set(patch.remove_tags.map((t) => normalizeTag(t).toLowerCase()));
    tags = tags.filter((t) => !remove.has(t.toLowerCase()));
  }
  return {
    ...video,
    decision: patch.decision ?? video.decision,
    // A decision the user sets is manual from now on (same as apply_decisions on the server).
    ...(patch.decision !== undefined ? { decision_source: 'manual' } : {}),
    protected: patch.protected ?? video.protected,
    note: patch.note !== undefined ? truncate(patch.note, MAX_NOTE_LENGTH) : video.note,
    tags,
  };
}

export function sameUserState(a: UserState, b: UserState): boolean {
  return a.decision === b.decision && (a.decision_source ?? null) === (b.decision_source ?? null) && a.protected === b.protected && a.note === b.note && a.tags.join('\u0001') === b.tags.join('\u0001');
}

export function describePatch(patch: DecisionPatch, count: number): string {
  const what = videoCount(count);
  if (patch.decision) return `${DECISION_LABELS[patch.decision]}: ${what}`;
  if (patch.protected !== undefined) return `${patch.protected ? 'Zaščiteno' : 'Zaščita odstranjena'}: ${what}`;
  if (patch.add_tags?.length) return `Oznaka »${patch.add_tags.join(', ')}«: ${what}`;
  if (patch.remove_tags?.length) return `Odstranjena oznaka »${patch.remove_tags.join(', ')}«: ${what}`;
  if (patch.tags) return `Oznake: ${what}`;
  if (patch.note !== undefined) return `Opomba: ${what}`;
  return `Sprememba: ${what}`;
}
