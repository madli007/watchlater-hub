import { Wand2 } from 'lucide-react';
import { useMemo } from 'react';
import { DECISION_LABELS, evaluateRules, LIKELY_DELETE_SCORE, ruleIdOfSource, sortRules, type VideoRow } from '@wlh/domain';
import { useData } from '@/lib/data';
import { useRules, useScores } from '@/lib/insights';
import { cn } from '@/lib/utils';
import { Button } from './ui';

/** Rules that match this video (suggestions), who decided it, and its cleanup score with reasons. */
export function VideoInsights({ video }: { video: VideoRow }) {
  const { decide } = useData();
  const rules = useRules();
  const scores = useScores();
  const all = rules.data?.rules;
  const sorted = useMemo(() => sortRules((all ?? []).filter((r) => r.enabled)), [all]);
  const ev = useMemo(() => evaluateRules(video, sorted), [video, sorted]);
  const sourceRule = ruleIdOfSource(video.decision_source);
  const decidedBy = sourceRule ? all?.find((r) => r.id === sourceRule) : undefined;
  const score = scores.get(video.video_id);
  if (!ev.matches.length && !sourceRule && !video.rule_tags.length && !score?.score) return null;
  return (
    <section aria-label="Pravila in ocena" className="space-y-2 rounded-lg border border-border p-3 text-sm">
      {sourceRule ? (
        <p className="text-xs text-muted">
          <Wand2 className="mr-1 inline size-3.5" aria-hidden />
          Odločitev je postavilo pravilo {decidedBy ? `»${decidedBy.name}«` : '(izbrisano)'}. Tvoja odločitev jo nadomesti in pravila je ne spreminjajo več.
        </p>
      ) : null}
      {video.rule_tags.length ? <p className="text-xs text-muted">Oznake pravil: {video.rule_tags.map((t) => `#${t}`).join(', ')}</p> : null}
      {ev.matches.length ? (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Pravila{ev.conflict ? ' (spor)' : ''}</p>
          <ul className="mt-1 space-y-1">
            {ev.matches.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {r.name}
                  <span className="text-muted">
                    {r.decision ? ` → ${DECISION_LABELS[r.decision]}` : ''}
                    {r.tag ? ` · #${r.tag}` : ''}
                    {r.mode === 'suggest' ? ' · predlog' : ''}
                  </span>
                </span>
                {r.decision && r.decision !== video.decision ? (
                  <Button size="sm" variant="ghost" onClick={() => decide([video.video_id], { decision: r.decision! })}>
                    Uporabi
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {score && score.score > 0 ? (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">
            Ocena čiščenja <span className={cn('tabular-nums', score.score >= LIKELY_DELETE_SCORE && 'text-delete')}>{score.score}</span>
            {score.score >= LIKELY_DELETE_SCORE ? ' · verjetno za brisanje' : ''}
          </p>
          <ul className="mt-1 list-disc pl-5 text-xs text-muted">
            {score.reasons.map((r) => (
              <li key={r.code}>
                {r.label} (+{r.points})
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-muted">Samo predlog — ocena nikoli sama ne odloči.</p>
        </div>
      ) : null}
    </section>
  );
}
