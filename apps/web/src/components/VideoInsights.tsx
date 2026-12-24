import { Plus, Shapes, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { DECISION_LABELS, evaluateRules, LIKELY_DELETE_SCORE, ruleIdOfSource, sortRules, type VideoRow } from '@wlh/domain';
import { useData } from '@/lib/data';
import { useRules, useScores, useTopics } from '@/lib/insights';
import { cn } from '@/lib/utils';
import { reasonText, TopicAssignDialog, useTopicActions } from './topics-ui';
import { Button } from './ui';

/** Topics of the video with the reason for each, and manual corrections. */
function VideoTopics({ video }: { video: VideoRow }) {
  const { topics, overrides, assignment } = useTopics();
  const actions = useTopicActions();
  const [adding, setAdding] = useState(false);
  const hits = assignment.hits.get(video.video_id) ?? [];
  const excluded = overrides.filter((o) => o.video_id === video.video_id && o.kind === 'exclude');
  const nameOf = (id: string) => topics.find((t) => t.id === id)?.name ?? '';
  if (!topics.length) return null;
  return (
    <section aria-label="Tematike" className="space-y-1 rounded-lg border border-border p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Tematike</h3>
        <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
          <Plus className="size-3.5" aria-hidden /> Dodaj v tematiko
        </Button>
      </div>
      <ul className="space-y-1">
        {hits.map((h) => (
          <li key={h.topicId} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 basis-40">
              <Link to={`/triage?topic=${h.topicId}`} className="font-medium hover:underline">
                <Shapes className="mr-1 inline size-3.5" aria-hidden />
                {nameOf(h.topicId)}
              </Link>
              <span className="text-xs text-muted"> · {reasonText(h.reasons)}</span>
            </span>
            <Button size="sm" variant="ghost" aria-label={`Izloči iz tematike ${nameOf(h.topicId)}`} onClick={() => void actions.correct(h.topicId, { exclude: [video.video_id] }, `Izločeno iz tematike »${nameOf(h.topicId)}«.`)}>
              Izloči
            </Button>
          </li>
        ))}
        {excluded.map((o) => (
          <li key={o.topic_id} className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="min-w-0 flex-1 basis-40">ročno izločen iz »{nameOf(o.topic_id)}«</span>
            <Button size="sm" variant="ghost" aria-label={`Odstrani popravek ${nameOf(o.topic_id)}`} onClick={() => void actions.correct(o.topic_id, { clear: [video.video_id] }, `Popravek za »${nameOf(o.topic_id)}« odstranjen.`)}>
              Vrni
            </Button>
          </li>
        ))}
        {!hits.length && !excluded.length ? <li className="text-xs text-muted">V nobeni tematiki.</li> : null}
      </ul>
      {adding ? <TopicAssignDialog open addOnly onOpenChange={setAdding} videoIds={[video.video_id]} /> : null}
    </section>
  );
}

export function VideoInsights({ video }: { video: VideoRow }) {
  return (
    <>
      <VideoTopics video={video} />
      <RuleInsights video={video} />
    </>
  );
}

/** Rules that match this video (suggestions), who decided it, and its cleanup score with reasons. */
function RuleInsights({ video }: { video: VideoRow }) {
  const { decide } = useData();
  const rules = useRules();
  const scores = useScores();
  const { topicsOf } = useTopics().assignment;
  const all = rules.data?.rules;
  const sorted = useMemo(() => sortRules((all ?? []).filter((r) => r.enabled)), [all]);
  const ev = useMemo(() => evaluateRules(video, sorted, topicsOf), [video, sorted, topicsOf]);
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
