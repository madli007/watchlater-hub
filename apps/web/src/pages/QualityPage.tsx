import { CheckCircle2, Info, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { buildQuality, overrideDiagnostics, topicDiagnostics, type QualityCategory } from '@wlh/domain';
import { MiniVideoList, OVERRIDE_LABELS, overrideText, useGroupOverrideActions } from '@/components/insights-ui';
import { useTopicActions } from '@/components/topics-ui';
import { Button, Card, PageHeader, Spinner } from '@/components/ui';
import { useData } from '@/lib/data';
import { today } from '@/lib/hotkeys';
import { useGrouping, useGroupOverrides, useImportTimeline, useTopics } from '@/lib/insights';
import { cn } from '@/lib/utils';

/** Where a category can be continued in Triage. */
const TRIAGE_LINK: Partial<Record<QualityCategory['key'], string>> = {
  unavailable: '/triage?av=unavailable',
  long_absent: '/triage?pres=absent',
};

export function QualityPage() {
  const { videos, loading } = useData();
  const overrides = useGroupOverrides();
  const timeline = useImportTimeline();
  const actions = useGroupOverrideActions();
  const topicActions = useTopicActions();
  const { grouping } = useGrouping();
  const { topics, overrides: topicOverrides, ready: topicsReady } = useTopics();
  const categories = useMemo(() => {
    const present = videos.filter((v) => v.present);
    return buildQuality(videos, { today: today(), importDays: timeline.days, overrideDiagnostics: overrideDiagnostics(overrides.data ?? [], present), topicDiagnostics: topicDiagnostics(topics, topicOverrides, videos, grouping) });
  }, [videos, overrides.data, timeline.days, topics, topicOverrides, grouping]);

  if (loading || overrides.isPending || timeline.loading || !topicsReady) return <Spinner />;
  const problems = categories.filter((c) => !c.info && c.count > 0).length;

  return (
    <>
      <PageHeader
        title="Kakovost podatkov"
        description={problems ? `Kategorij z zadetki: ${problems}. Nič od tega ni napaka uvoza; so le videi, ki jih velja pogledati.` : 'Vse je v redu.'}
      />
      <div className="space-y-3">
        {categories.map((c) => (
          <Card key={c.key} className={cn('p-4', c.count === 0 && 'opacity-70')}>
            <details open={c.count > 0 && c.count <= 50 && !c.info}>
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2">
                {c.count === 0 ? <CheckCircle2 className="size-4 text-keep" aria-hidden /> : c.info ? <Info className="size-4 text-muted" aria-hidden /> : <span className="size-2.5 rounded-full bg-maybe" aria-hidden />}
                <span className="font-semibold">{c.label}</span>
                <span className="rounded-full bg-surface-2 px-2 text-xs tabular-nums">{c.count.toLocaleString('sl-SI')}</span>
                {c.info ? <span className="text-xs text-muted">informacija</span> : null}
              </summary>
              <p className="mt-2 text-sm text-muted">{c.detail}</p>
              {c.videos.length ? <MiniVideoList videos={c.videos} limit={20} className="mt-2" /> : null}
              {c.channels?.length ? (
                <ul className="mt-2 space-y-1 text-sm">
                  {c.channels.slice(0, 30).map((ch) => (
                    <li key={ch.channelId}>
                      <span className="font-medium">{ch.names.join(' → ') || ch.channelId}</span>
                      <span className="text-muted">
                        {' '}
                        · {ch.handles.join(', ')} · {ch.videos} videov
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {c.overrides?.length ? (
                <ul className="mt-2 divide-y divide-border text-sm">
                  {c.overrides.map((d) => (
                    <li key={d.override.id} className="flex items-center gap-2 py-1.5">
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">{OVERRIDE_LABELS[d.override.kind]}</span> <span className="text-muted">{overrideText(d.override)}</span>
                        {d.missingIds.length ? <span className="text-muted"> · manjka {d.missingIds.length}</span> : <span className="text-muted"> · serije ni več</span>}
                      </span>
                      <Button size="iconSm" variant="ghost" aria-label="Izbriši osirotel popravek" onClick={() => void actions.remove(d.override.id)}>
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {c.topics?.length ? (
                <ul className="mt-2 divide-y divide-border text-sm">
                  {c.topics.map((d) => (
                    <li key={d.topic.id} className="flex items-center gap-2 py-1.5">
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{d.topic.name}</span>
                        <span className="text-muted">
                          {d.missingVideos.length ? ` · popravkov za odsotne videe ${d.missingVideos.length}` : ''}
                          {d.missingSeries.length ? ` · serije brez videov: ${d.missingSeries.join(', ')}` : ''}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Počisti ${d.topic.name}`}
                        onClick={() => {
                          if (d.missingVideos.length) void topicActions.correct(d.topic.id, { clear: d.missingVideos }, `Tematika »${d.topic.name}«: osiroteli popravki odstranjeni.`);
                          if (d.missingSeries.length)
                            void topicActions.save(
                              { ...d.topic, config: { ...d.topic.config, series: d.topic.config.series.filter((s) => !d.missingSeries.includes(s)) } },
                              `Tematika »${d.topic.name}«: serije brez videov odstranjene.`,
                              d.topic,
                            );
                        }}
                      >
                        Počisti
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {TRIAGE_LINK[c.key] && c.count ? (
                <Link to={TRIAGE_LINK[c.key]!} className="mt-2 inline-block text-sm text-accent underline">
                  Odpri v Triage
                </Link>
              ) : null}
            </details>
          </Card>
        ))}
      </div>
    </>
  );
}
