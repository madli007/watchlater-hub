import { Layers, ListPlus, Search, Shapes, Split, Tags, Trash2, Ungroup } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  countOf,
  DECISION_LABELS,
  foldText,
  formatDuration,
  GROUP_KIND_LABELS,
  groupStats,
  videoCount,
  type GroupKind,
  type GroupOverride,
  type VideoGroup,
} from '@wlh/domain';
import { GroupKeepDialog } from '@/components/GroupKeepDialog';
import { AddToPlanDialog, OVERRIDE_LABELS, overrideText, useGroupOverrideActions } from '@/components/insights-ui';
import { Button, Card, ConfirmDialog, Dialog, EmptyState, Input, Label, PageHeader, Segmented, Spinner } from '@/components/ui';
import { SeriesTopicDialog } from '@/components/topics-ui';
import { DECISION_TONE } from '@/components/video';
import { useData } from '@/lib/data';
import { liveMembers, useGrouping } from '@/lib/insights';
import { cn } from '@/lib/utils';

const PAGE = 60;
type KindFilter = 'all' | GroupKind;

export function GroupsPage() {
  const { byId, loading } = useData();
  const { grouping, overrides, ready } = useGrouping();
  const actions = useGroupOverrideActions();
  const [kind, setKind] = useState<KindFilter>('all');
  const [q, setQ] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [keep, setKeep] = useState<VideoGroup | null>(null);
  const [planFor, setPlanFor] = useState<string[] | null>(null);
  const [aliasFor, setAliasFor] = useState<VideoGroup | null>(null);
  const [topicFor, setTopicFor] = useState<VideoGroup | null>(null);
  const [dissolve, setDissolve] = useState<VideoGroup | null>(null);
  const query = useDeferredValue(q);

  const rows = useMemo(() => {
    const terms = foldText(query).split(/\s+/).filter(Boolean);
    return grouping.groups
      .map((g) => ({ group: g, stats: groupStats({ members: liveMembers(g, byId) }) }))
      .filter(({ group, stats }) => {
        if (kind !== 'all' && group.kind !== kind) return false;
        if (onlyOpen && stats.decisions.undecided === 0) return false;
        if (!terms.length) return true;
        const hay = foldText(`${group.title} ${group.channelLabel}`);
        return terms.every((t) => hay.includes(t));
      });
  }, [grouping, byId, kind, onlyOpen, query]);

  const counts = useMemo(() => {
    const c: Record<GroupKind, number> = { series: 0, duplicate: 0, reupload: 0, manual: 0 };
    for (const g of grouping.groups) c[g.kind]++;
    return c;
  }, [grouping]);

  if (loading || !ready) return <Spinner />;

  return (
    <>
      <PageHeader
        title="Skupine"
        description="Serije (epizode, deli), podvojeni videi na istem kanalu in ponovno naloženi videi na več kanalih. Podrobnosti skupine odpreš v Triage."
      />
      {!grouping.groups.length ? (
        <EmptyState icon={<Layers className="size-6" />} title="Ni skupin">
          Skupina nastane, ko ima kanal vsaj dva dela iste serije ali dva enaka videa. Videe lahko združiš tudi ročno (Triage → izberi → Združi v skupino).
        </EmptyState>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-48 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input type="search" aria-label="Išči skupino" placeholder="Išči skupino ali kanal …" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
            </div>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
              Samo z neodločenimi
            </label>
          </div>
          <Segmented<KindFilter>
            label="Vrsta skupine"
            value={kind}
            onChange={(k) => {
              setKind(k);
              setLimit(PAGE);
            }}
            className="flex-wrap"
            options={[
              { value: 'all', label: `Vse ${grouping.groups.length}` },
              { value: 'series', label: `Serije ${counts.series}` },
              { value: 'duplicate', label: `Podvojeni ${counts.duplicate}` },
              { value: 'reupload', label: `Ponovno naloženi ${counts.reupload}` },
              { value: 'manual', label: `Ročne ${counts.manual}` },
            ]}
          />
          <p className="text-xs text-muted" aria-live="polite">
            {countOf(rows.length, ['skupina', 'skupini', 'skupine', 'skupin'])}
          </p>
          <ul className="space-y-2">
            {rows.slice(0, limit).map(({ group: g, stats }) => (
              <li key={g.id}>
                <Card className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
                  <div className="min-w-0 flex-1 basis-56">
                    <Link to={`/triage?grp=${encodeURIComponent(g.id)}`} className="font-semibold hover:underline">
                      {g.title}
                    </Link>
                    <p className="text-xs text-muted">
                      {GROUP_KIND_LABELS[g.kind]} · {g.channelLabel} · {videoCount(stats.count)} · {formatDuration(stats.durationS)}
                      {g.reasons.length ? ` · ${g.reasons.join(', ')}` : ''}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Odločitve v skupini">
                      {(['undecided', 'keep', 'maybe', 'delete'] as const)
                        .filter((d) => stats.decisions[d])
                        .map((d) => (
                          <span key={d} className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', DECISION_TONE[d].bg, DECISION_TONE[d].text)}>
                            {DECISION_LABELS[d]} {stats.decisions[d]}
                          </span>
                        ))}
                      {stats.protected ? <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] text-accent">zaščitenih {stats.protected}</span> : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="secondary" onClick={() => setKeep(g)}>
                      Obdrži enega …
                    </Button>
                    <Button size="iconSm" variant="ghost" aria-label={`Dodaj ${g.title} v plan`} onClick={() => setPlanFor(liveMembers(g, byId).map((v) => v.video_id))}>
                      <ListPlus className="size-4" aria-hidden />
                    </Button>
                    {g.kind === 'series' && g.base ? (
                      <Button size="iconSm" variant="ghost" aria-label={`Dodaj serijo ${g.title} v tematiko`} title="Dodaj serijo v tematiko" onClick={() => setTopicFor(g)}>
                        <Shapes className="size-4" aria-hidden />
                      </Button>
                    ) : null}
                    {g.kind === 'series' && g.channelKey && g.base ? (
                      <Button size="iconSm" variant="ghost" aria-label={`Vzdevek serije ${g.title}`} onClick={() => setAliasFor(g)}>
                        <Tags className="size-4" aria-hidden />
                      </Button>
                    ) : null}
                    <Button size="iconSm" variant="ghost" aria-label={`Razpusti skupino ${g.title}`} onClick={() => setDissolve(g)}>
                      <Ungroup className="size-4" aria-hidden />
                    </Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          {rows.length > limit ? (
            <Button variant="secondary" onClick={() => setLimit((l) => l + PAGE)}>
              Pokaži več ({(rows.length - limit).toLocaleString('sl-SI')})
            </Button>
          ) : null}
        </div>
      )}

      <OverridesCard overrides={overrides} onRemove={(id) => void actions.remove(id)} />

      {keep ? (
        <GroupKeepDialog group={keep} onClose={() => setKeep(null)} />
      ) : null}
      <AddToPlanDialog open={!!planFor} onOpenChange={(o) => !o && setPlanFor(null)} videoIds={planFor ?? []} />
      {topicFor?.base ? <SeriesTopicDialog base={topicFor.base} title={topicFor.title} onClose={() => setTopicFor(null)} /> : null}
      {aliasFor ? <AliasDialog group={aliasFor} groups={grouping.groups} onClose={() => setAliasFor(null)} onSave={actions.save} /> : null}
      <ConfirmDialog
        open={!!dissolve}
        onOpenChange={(o) => !o && setDissolve(null)}
        title={`Razpustim skupino »${dissolve?.title ?? ''}«?`}
        confirmLabel="Razpusti"
        onConfirm={() => {
          if (dissolve) void actions.save('exclude', { video_ids: dissolve.members.map((m) => m.video_id), title: dissolve.title }, `Skupina »${dissolve.title}« razpuščena.`);
          setDissolve(null);
        }}
      >
        Videi ostanejo na seznamu z vsemi odločitvami, le v skupine jih ne bom več razvrščal. Popravek lahko odstraniš spodaj v »Ročni popravki«.
      </ConfirmDialog>
    </>
  );
}

function AliasDialog({
  group,
  groups,
  onClose,
  onSave,
}: {
  group: VideoGroup;
  groups: VideoGroup[];
  onClose(): void;
  onSave(kind: 'alias', payload: Record<string, unknown>, message: string): Promise<boolean>;
}) {
  const siblings = groups.filter((g) => g.kind === 'series' && g.channelKey === group.channelKey && g.id !== group.id);
  const [to, setTo] = useState(siblings[0]?.title ?? '');
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Vzdevek serije »${group.title}«`}
      description="Kanal isto serijo včasih imenuje drugače (npr. kratica). Vzdevek ju združi."
      footer={
        <Button
          disabled={!to.trim()}
          onClick={() =>
            void onSave('alias', { channel_key: group.channelKey, from: group.base, to: to.trim() }, `»${group.title}« je zdaj del serije »${to.trim()}«.`).then((ok) => ok && onClose())
          }
        >
          Shrani vzdevek
        </Button>
      }
    >
      <div className="space-y-1">
        <Label htmlFor="alias-to">Je ista serija kot</Label>
        <Input id="alias-to" list="alias-options" value={to} onChange={(e) => setTo(e.target.value)} maxLength={200} />
        <datalist id="alias-options">
          {siblings.map((g) => (
            <option key={g.id} value={g.title} />
          ))}
        </datalist>
        <p className="text-xs text-muted">Serije istega kanala: {siblings.map((g) => g.title).join(', ') || 'ni drugih'}.</p>
      </div>
    </Dialog>
  );
}

function OverridesCard({ overrides, onRemove }: { overrides: GroupOverride[]; onRemove(id: string): void }) {
  if (!overrides.length) return null;
  return (
    <section className="mt-8" aria-labelledby="overrides-title">
      <h2 id="overrides-title" className="mb-2 font-semibold">
        Ročni popravki ({overrides.length})
      </h2>
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
        {[...overrides].reverse().map((o) => (
          <li key={o.id} className="flex items-center gap-3 px-4 py-2 text-sm">
            {o.kind === 'split' ? <Split className="size-4 text-muted" aria-hidden /> : <Layers className="size-4 text-muted" aria-hidden />}
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{OVERRIDE_LABELS[o.kind]}</span> <span className="text-muted">{overrideText(o)}</span>
            </span>
            <Button size="iconSm" variant="ghost" aria-label={`Odstrani popravek ${OVERRIDE_LABELS[o.kind]}`} onClick={() => onRemove(o.id)}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted">
        Popravki, katerih videov ni več na seznamu, so v <Link to="/kakovost" className="underline">Kakovosti</Link>.
      </p>
    </section>
  );
}

