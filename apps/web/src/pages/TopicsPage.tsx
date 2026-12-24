import { Check, Pencil, Plus, Shapes, Sparkles, Trash2 } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  assignTopics,
  DECISION_LABELS,
  emptyTopicConfig,
  formatDuration,
  presetSuggestions,
  suggestTopics,
  topicConfigSchema,
  topicStats,
  validateTopic,
  videoCount,
  type GroupingResult,
  type Topic,
  type TopicConfig,
  type TopicOverride,
  type TopicSuggestion,
  type VideoRow,
} from '@wlh/domain';
import { MiniVideoList, WordsInput } from '@/components/insights-ui';
import { ChannelMulti, MultiPicker, type PickOption } from '@/components/MultiPicker';
import { reasonText, useTopicActions } from '@/components/topics-ui';
import { Alert, Button, Card, ConfirmDialog, Dialog, EmptyState, Input, Label, PageHeader, Spinner } from '@/components/ui';
import { DECISION_TONE } from '@/components/video';
import { describeError } from '@/lib/api';
import { useData } from '@/lib/data';
import { useGrouping, useRules, useTopics } from '@/lib/insights';
import { cn } from '@/lib/utils';

type Draft = { id: string | null; name: string; config: TopicConfig };

const newDraft = (): Draft => ({ id: null, name: '', config: emptyTopicConfig() });
const nf = (n: number) => n.toLocaleString('sl-SI');

export function TopicsPage() {
  const { videos, loading } = useData();
  const { grouping, ready: grouped } = useGrouping();
  const { topics, overrides, assignment, ready, error } = useTopics();
  const rules = useRules();
  const actions = useTopicActions();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<Topic | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggest, setSuggest] = useState<boolean | null>(null);
  const present = useMemo(() => videos.filter((v) => v.present), [videos]);
  const stats = useMemo(() => topicStats(present, topics, assignment.topicsOf), [present, topics, assignment]);
  const byId = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
  const usedBy = removing ? (rules.data?.rules ?? []).filter((r) => r.config.topics.includes(removing.id)).map((r) => r.name) : [];

  if (loading || !grouped || !ready) return <Spinner />;
  const showSuggest = suggest ?? topics.length === 0;

  return (
    <>
      <PageHeader
        title="Tematike"
        description="Vse o enem svetu ali temi skupaj, z vseh kanalov: po izrazih v naslovu, kanalih in serijah. Tematika ne spremeni odločitev in oznak."
        actions={
          <Button onClick={() => setDraft(newDraft())}>
            <Plus className="size-4" aria-hidden /> Nova tematika
          </Button>
        }
      />
      {error ? <Alert tone="danger" title="Tematik ni bilo mogoče naložiti">{describeError(error)}</Alert> : null}

      {topics.length ? (
        <p className="mb-3 text-sm text-muted" data-testid="topic-coverage">
          V tematikah je {nf(stats.covered)} od {nf(stats.total)} videov
          {stats.total ? ` (${Math.round((stats.covered / stats.total) * 100)} %)` : ''}, v več kot eni {nf(stats.multiple)}.
        </p>
      ) : !error ? (
        <EmptyState icon={<Shapes className="size-6" />} title="Še ni tematik">
          Izberi enega od predlogov spodaj ali ustvari svojo. Pred shranjevanjem vidiš, kateri videi bodo v njej.
        </EmptyState>
      ) : null}

      <ul className="space-y-2" aria-label="Tematike">
        {stats.rows.map((r) => {
          const topic = byId.get(r.id)!;
          return (
            <li key={r.id}>
              <Card className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
                <div className="min-w-0 flex-1 basis-56">
                  <Link to={`/triage?topic=${r.id}`} className="font-semibold hover:underline">
                    {r.name}
                  </Link>
                  <p className="text-xs text-muted">
                    {videoCount(r.count)} · {formatDuration(r.seconds)}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted">{describeConfig(topic.config) || 'samo ročno dodani videi'}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Odločitve v tematiki">
                    {(['undecided', 'keep', 'maybe', 'delete'] as const)
                      .filter((d) => r.decisions[d])
                      .map((d) => (
                        <span key={d} className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', DECISION_TONE[d].bg, DECISION_TONE[d].text)}>
                          {DECISION_LABELS[d]} {r.decisions[d]}
                        </span>
                      ))}
                  </div>
                </div>
                <div className="flex gap-1">
                  <Button size="iconSm" variant="ghost" aria-label={`Uredi ${r.name}`} onClick={() => setDraft({ id: topic.id, name: topic.name, config: topic.config })}>
                    <Pencil className="size-4" aria-hidden />
                  </Button>
                  <Button size="iconSm" variant="ghost" aria-label={`Izbriši ${r.name}`} onClick={() => setRemoving(topic)}>
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </Card>
            </li>
          );
        })}
      </ul>

      {present.length ? (
        <section className="mt-8" aria-labelledby="suggest-title">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 id="suggest-title" className="font-semibold">
              Predlogi
            </h2>
            <Button size="sm" variant="secondary" aria-expanded={showSuggest} onClick={() => setSuggest(!showSuggest)}>
              <Sparkles className="size-3.5" aria-hidden /> {showSuggest ? 'Skrij' : 'Pokaži predloge'}
            </Button>
          </div>
          {showSuggest ? (
            <Suggestions
              videos={present}
              topics={topics}
              grouping={grouping}
              topicsOf={assignment.topicsOf}
              onPick={(s) => {
                // Stay open after the first one is saved, so several can be added in a row.
                setSuggest(true);
                setDraft({ id: null, name: s.name, config: s.config });
              }}
            />
          ) : null}
        </section>
      ) : null}

      {draft ? (
        <TopicEditor
          key={draft.id ?? 'new:' + draft.name}
          initial={draft}
          videos={present}
          grouping={grouping}
          overrides={overrides.filter((o) => o.topic_id === draft.id)}
          onClose={() => setDraft(null)}
          onSave={async (d) => {
            const res = await actions.save({ id: d.id ?? undefined, name: d.name.trim(), config: topicConfigSchema.parse(d.config) }, `Tematika »${d.name.trim()}« shranjena.`, d.id ? byId.get(d.id) : undefined);
            if (res) setDraft(null);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={usedBy.length ? `Tematika »${removing?.name ?? ''}« je v uporabi` : `Izbrišem tematiko »${removing?.name ?? ''}«?`}
        confirmLabel={usedBy.length ? 'V redu' : 'Izbriši'}
        danger={!usedBy.length}
        busy={busy}
        onConfirm={() => {
          if (!removing || usedBy.length) {
            setRemoving(null);
            return;
          }
          setBusy(true);
          void actions.remove(removing).finally(() => {
            setBusy(false);
            setRemoving(null);
          });
        }}
      >
        {usedBy.length
          ? `Uporabljajo jo pravila: ${usedBy.join(', ')}. Najprej jih spremeni ali izbriši.`
          : 'Izbrišejo se definicija in ročni popravki te tematike. Videi, odločitve in oznake ostanejo.'}
      </ConfirmDialog>
    </>
  );
}

function describeConfig(c: TopicConfig): string {
  const parts: string[] = [];
  if (c.phrases.length) parts.push(`izrazi: ${c.phrases.join(', ')}`);
  if (c.negative.length) parts.push(`brez: ${c.negative.join(', ')}`);
  if (c.channels.length) parts.push(`kanali: ${c.channels.map((k) => c.channelLabels[k] ?? k).join(', ')}`);
  if (c.series.length) parts.push(`serije: ${c.series.join(', ')}`);
  return parts.join(' · ');
}

function Suggestions({
  videos,
  topics,
  grouping,
  topicsOf,
  onPick,
}: {
  videos: VideoRow[];
  topics: Topic[];
  grouping: GroupingResult;
  topicsOf: ReadonlyMap<string, readonly string[]>;
  onPick(s: TopicSuggestion): void;
}) {
  const presets = useMemo(() => presetSuggestions(videos, topics, grouping), [videos, topics, grouping]);
  const found = useMemo(() => suggestTopics(videos, grouping, topicsOf, { skip: presets.flatMap((p) => p.config.phrases) }), [videos, grouping, topicsOf, presets]);
  const list = (title: string, rows: TopicSuggestion[], help: string) =>
    rows.length ? (
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="mb-2 text-xs text-muted">{help}</p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {rows.map((s) => (
            <li key={s.source + s.name}>
              <Card className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{s.name}</p>
                  <p className="truncate text-xs text-muted">
                    {videoCount(s.count)} · kanalov {s.channels}
                    {s.source === 'series' ? ' · serija' : ''}
                  </p>
                </div>
                <Button size="sm" variant="secondary" aria-label={`Preglej predlog ${s.name}`} onClick={() => onPick(s)}>
                  Preglej
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    ) : null;
  if (!presets.length && !found.length) return <p className="text-sm text-muted">Ni novih predlogov.</p>;
  return (
    <div className="space-y-5">
      {list('Znane tematike', presets, 'Vgrajeni izrazi, ki na tvojem seznamu kaj ujamejo.')}
      {list('Morda tematika?', found, 'Pogosti izrazi in serije na več kanalih, ki še niso v nobeni tematiki.')}
    </div>
  );
}

function TopicEditor({
  initial,
  videos,
  grouping,
  overrides,
  onClose,
  onSave,
}: {
  initial: Draft;
  videos: VideoRow[];
  grouping: GroupingResult;
  overrides: TopicOverride[];
  onClose(): void;
  onSave(d: Draft): Promise<void>;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const setConfig = (p: Partial<TopicConfig>) => setD((x) => ({ ...x, config: { ...x.config, ...p } }));
  const problems = validateTopic(d, overrides.length);
  const deferred = useDeferredValue(d.config);

  const seriesOptions = useMemo(() => {
    const m = new Map<string, PickOption & { count: number; channels: number }>();
    for (const g of grouping.groups) {
      if (g.kind !== 'series' || !g.base) continue;
      const e = m.get(g.base) ?? { key: g.base, label: g.title, count: 0, channels: 0 };
      e.count += g.members.length;
      e.channels++;
      m.set(g.base, e);
    }
    return [...m.values()].sort((a, b) => b.count - a.count).map((e) => ({ ...e, hint: e.channels > 1 ? `kanalov ${e.channels}` : undefined }));
  }, [grouping]);
  const seriesName = useMemo(() => new Map(seriesOptions.map((o) => [o.key, o.label])), [seriesOptions]);

  const byId = useMemo(() => new Map(videos.map((v) => [v.video_id, v])), [videos]);
  const before = useMemo(
    () => (initial.id ? new Set(assignTopics(videos, [{ id: initial.id, name: '', config: initial.config }], overrides, grouping).topicsOf.keys()) : null),
    [initial, videos, overrides, grouping],
  );
  const preview = useMemo(() => {
    const id = initial.id ?? 'draft';
    const config = topicConfigSchema.parse(deferred);
    const { hits } = assignTopics(videos, [{ id, name: '', config }], overrides, grouping);
    const matches = [...hits.keys()].map((v) => byId.get(v)!);
    // How many titles each phrase catches on its own, so a wrong phrase stands out.
    const single = assignTopics(videos, config.phrases.map((p) => ({ id: p, name: p, config: { ...emptyTopicConfig(), phrases: [p], negative: config.negative } })), [], grouping).byTopic;
    return {
      matches,
      hits,
      phrases: config.phrases.map((p) => ({ phrase: p, count: single.get(p)?.length ?? 0 })),
      added: before ? matches.filter((v) => !before.has(v.video_id)) : [],
      removed: before ? [...before].filter((v) => !hits.has(v)).map((v) => byId.get(v)!) : [],
    };
  }, [deferred, videos, overrides, grouping, byId, before, initial.id]);

  const caught = preview.phrases.filter((p) => p.count).sort((a, b) => b.count - a.count);
  const idle = preview.phrases.filter((p) => !p.count);

  async function save() {
    if (problems.length || busy) return;
    setBusy(true);
    await onSave(d);
    setBusy(false);
  }

  const reasons = (v: VideoRow) => reasonText(preview.hits.get(v.video_id)?.[0]?.reasons ?? []);

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={initial.id ? 'Uredi tematiko' : 'Nova tematika'}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Prekliči
          </Button>
          <Button onClick={() => void save()} disabled={busy || problems.length > 0}>
            <Check className="size-4" aria-hidden /> Shrani
          </Button>
        </>
      }
    >
      <form
        className="grid gap-4 lg:grid-cols-[1fr_1fr]"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="min-w-0 space-y-4">
          <div className="space-y-1">
            <Label htmlFor="topic-name">Ime</Label>
            <Input id="topic-name" value={d.name} onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} maxLength={100} placeholder="npr. Vesolje" autoFocus />
          </div>
          <div className="space-y-1">
            <Label htmlFor="topic-phrases">Izrazi v naslovu (kateri koli, ločeni z vejico)</Label>
            <WordsInput id="topic-phrases" value={d.config.phrases} onChange={(phrases) => setConfig({ phrases })} placeholder="mars rover, nasa, raket*" />
            <p className="text-xs text-muted">Cele besede ali fraze; velike črke in šumniki niso pomembni, »raket*« ujame začetek besede.</p>
            {caught.length ? (
              <ul className="flex flex-wrap gap-1 pt-1" aria-label="Ujemanja po izrazih">
                {caught.map((p) => (
                  <li key={p.phrase} className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px]">
                    {p.phrase} <span className="tabular-nums text-muted">{p.count}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {idle.length ? <p className="line-clamp-3 text-[11px] text-muted">Brez zadetkov ({idle.length}): {idle.map((p) => p.phrase).join(', ')}</p> : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor="topic-neg">Izključi izraze, če naslov vsebuje</Label>
            <WordsInput id="topic-neg" value={d.config.negative} onChange={(negative) => setConfig({ negative })} placeholder="bruno mars" />
            <p className="text-xs text-muted">Velja samo za izraze. Kanali, serije in ročno dodani ostanejo.</p>
          </div>
          <MultiPicker
            label="Serije (na vseh kanalih)"
            options={seriesOptions}
            value={d.config.series}
            nameOf={(k) => seriesName.get(k) ?? k}
            placeholder="Išči serijo …"
            empty="Ni take serije."
            removeLabel="Odstrani serijo"
            onToggle={(key) => setConfig({ series: d.config.series.includes(key) ? d.config.series.filter((s) => s !== key) : [...d.config.series, key] })}
          />
          <ChannelMulti videos={videos} value={d.config.channels} labels={d.config.channelLabels} onChange={(channels, channelLabels) => setConfig({ channels, channelLabels })} label="Celi kanali" />
          {problems.length ? (
            <ul className="space-y-0.5 text-xs text-muted" aria-live="polite">
              {problems.map((p) => (
                <li key={p}>• {p}</li>
              ))}
            </ul>
          ) : null}
        </div>

        <section aria-label="Predogled tematike" className="min-w-0 space-y-2 rounded-lg border border-border p-3">
          <h3 className="text-sm font-semibold">Predogled na trenutnem seznamu</h3>
          <p className="text-sm" aria-live="polite">
            V tematiki: <span className="font-semibold">{videoCount(preview.matches.length)}</span>
            {before ? `, dodanih ${nf(preview.added.length)}, odstranjenih ${nf(preview.removed.length)}` : ''}
            {overrides.length ? ` · ročnih popravkov ${nf(overrides.length)}` : ''}.
          </p>
          {preview.added.length ? (
            <details open>
              <summary className="cursor-pointer text-xs font-semibold text-keep">Dodani ({nf(preview.added.length)})</summary>
              <MiniVideoList videos={preview.added} limit={15} detail={reasons} className="max-h-60 overflow-y-auto" />
            </details>
          ) : null}
          {preview.removed.length ? (
            <details open>
              <summary className="cursor-pointer text-xs font-semibold text-delete">Odstranjeni ({nf(preview.removed.length)})</summary>
              <MiniVideoList videos={preview.removed} limit={15} className="max-h-60 overflow-y-auto" />
            </details>
          ) : null}
          <MiniVideoList videos={preview.matches} limit={40} detail={reasons} className="max-h-96 overflow-y-auto" empty="Noben video se ne ujema." />
        </section>
      </form>
    </Dialog>
  );
}
