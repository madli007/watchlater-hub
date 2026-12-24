import { useQueryClient } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { Check, Search, Shapes, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { chunk, emptyTopicConfig, REASON_LABELS, topicStats, videoCount, type Topic, type TopicReason, type VideoRow } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { deleteTopic, describeError, saveTopic, setTopicOverrides, type TopicOverrideChange } from '@/lib/api';
import { rulesKey, topicsKey, useTopics } from '@/lib/insights';
import { cn } from '@/lib/utils';
import { Button, Dialog, Input, Label, Segmented, Select } from './ui';

/** "izraz loki, serija Loki, ročno" */
export function reasonText(reasons: readonly TopicReason[]): string {
  return reasons.map((r) => (r.kind === 'manual' ? r.value : `${REASON_LABELS[r.kind]} »${r.value}«`)).join(', ');
}

const OVERRIDES_PER_CALL = 2000;

/** Topic writes. Nothing here touches videos or decisions, so the undo is the opposite write. */
export function useTopicActions() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  // The rules revision covers topics, so the rules are refetched with them.
  const invalidate = () =>
    Promise.all([queryClient.invalidateQueries({ queryKey: topicsKey(session?.userId) }), queryClient.invalidateQueries({ queryKey: rulesKey(session?.userId) })]);
  const fail = (e: unknown) => {
    toast.error(describeError(e));
    return null;
  };

  async function write(topicId: string, change: TopicOverrideChange): Promise<TopicOverrideChange> {
    const rows = (['include', 'exclude', 'clear'] as const).flatMap((kind) => change[kind].map((id) => ({ kind, id })));
    const back: TopicOverrideChange = { include: [], exclude: [], clear: [] };
    for (const part of chunk(rows, OVERRIDES_PER_CALL)) {
      const of = (kind: keyof TopicOverrideChange) => part.filter((r) => r.kind === kind).map((r) => r.id);
      const { previous } = await setTopicOverrides(backend, topicId, { include: of('include'), exclude: of('exclude'), clear: of('clear') });
      const was = new Map(previous.map((p) => [p.video_id, p.kind]));
      for (const r of part) back[was.get(r.id) ?? 'clear'].push(r.id);
    }
    return back;
  }

  return {
    async save(topic: { id?: string; name: string; config: Topic['config'] }, message: string, previous?: Topic): Promise<Topic | null> {
      try {
        const saved = await saveTopic(backend, topic);
        await invalidate();
        toast.success(message, {
          action: previous
            ? { label: 'Razveljavi', onClick: () => void saveTopic(backend, { id: previous.id, name: previous.name, config: previous.config }).then(invalidate).catch(fail) }
            : undefined,
        });
        return saved;
      } catch (e) {
        return fail(e);
      }
    },
    async remove(topic: Topic): Promise<boolean> {
      try {
        await deleteTopic(backend, topic.id);
        await invalidate();
        toast.success(`Tematika »${topic.name}« izbrisana. Videi in odločitve ostanejo.`);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    /** Manual corrections with an undo in the toast (they are not decisions, so not in Zgodovina). */
    async correct(topicId: string, change: Partial<TopicOverrideChange>, message: string): Promise<boolean> {
      try {
        const back = await write(topicId, { include: [], exclude: [], clear: [], ...change });
        await invalidate();
        toast.success(message, { duration: 8000, action: { label: 'Razveljavi', onClick: () => void write(topicId, back).then(invalidate).catch(fail) } });
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
  };
}

const pickerItem =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm text-text data-[selected=true]:bg-accent-soft data-[selected=true]:text-accent';

/** Topic filter next to the channel filter. Hidden while there are no topics (and none is in the URL). */
export function TopicPicker({ value, onChange, videos, compact = false }: { value: string | null; onChange(v: string | null): void; videos: readonly VideoRow[]; compact?: boolean }) {
  const { topics, assignment, ready } = useTopics();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rows = useMemo(() => topicStats(videos, topics, assignment.topicsOf).rows, [videos, topics, assignment]);
  if (!topics.length && !(value && ready)) return null;
  const current = value ? topics.find((t) => t.id === value) : undefined;
  const label = value ? (current?.name ?? 'Neznana tematika') : null;
  const pick = (v: string | null) => {
    onChange(v);
    setOpen(false);
    setSearch('');
  };
  return (
    <>
      <div className="flex min-w-0 items-center">
        <Button
          variant="secondary"
          onClick={() => setOpen(true)}
          aria-label={label ? `Tematika: ${label} (zamenjaj)` : 'Izberi tematiko'}
          className={cn('min-w-0', label && 'rounded-r-none border-accent/60 bg-accent-soft text-accent hover:bg-accent-soft')}
        >
          <Shapes className="size-4 shrink-0" aria-hidden />
          {label ? <span className={cn('truncate', compact ? 'max-w-24' : 'max-w-48')}>{label}</span> : compact ? null : 'Tematika'}
        </Button>
        {label ? (
          <Button variant="secondary" size="icon" className="rounded-l-none border-l-0 border-accent/60 bg-accent-soft text-accent hover:bg-accent-soft" aria-label="Počisti tematiko" onClick={() => onChange(null)}>
            <X className="size-4" aria-hidden />
          </Button>
        ) : null}
      </div>
      <Dialog open={open} onOpenChange={setOpen} title="Tematika" description="Videi na seznamu po tematikah, z vseh kanalov." sheet>
        <Command label="Tematike" className="-mx-2">
          <div className="relative mx-2 mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <Command.Input
              value={search}
              onValueChange={setSearch}
              autoFocus={!compact}
              placeholder="Išči tematiko …"
              className="min-h-11 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-base outline-none focus:border-accent sm:text-sm"
            />
          </div>
          <Command.List className="max-h-[55dvh] overflow-y-auto px-2">
            <Command.Empty className="px-3 py-6 text-center text-sm text-muted">Ni take tematike.</Command.Empty>
            {!search ? (
              <Command.Item value="__all" onSelect={() => pick(null)} className={pickerItem}>
                <span className="flex-1">Vse tematike</span>
                {!value ? <Check className="size-4" aria-hidden /> : null}
              </Command.Item>
            ) : null}
            {rows.map((t) => (
              <Command.Item key={t.id} value={`${t.name} ${t.id}`} onSelect={() => pick(t.id)} className={pickerItem}>
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                <span className="text-xs tabular-nums text-muted">{t.count.toLocaleString('sl-SI')}</span>
                {value === t.id ? <Check className="size-4" aria-hidden /> : null}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </Dialog>
    </>
  );
}

/** Add videos to a topic (existing or new) or exclude them from one. */
export function TopicAssignDialog({ open, onOpenChange, videoIds, onDone, addOnly = false }: { open: boolean; onOpenChange(o: boolean): void; videoIds: readonly string[]; onDone?(): void; addOnly?: boolean }) {
  const { topics, assignment } = useTopics();
  const actions = useTopicActions();
  const [mode, setMode] = useState<'add' | 'exclude'>('add');
  const [topicId, setTopicId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const options = useMemo(
    () => topics.map((t) => ({ topic: t, members: videoIds.filter((id) => assignment.topicsOf.get(id)?.includes(t.id)) })).filter((o) => mode === 'add' || o.members.length),
    [topics, assignment, videoIds, mode],
  );
  const target = options.find((o) => o.topic.id === topicId);
  const members = new Set(target?.members);
  const ids = mode === 'exclude' ? (target?.members ?? []) : videoIds.filter((id) => !members.has(id));
  const creating = mode === 'add' && !target;
  const disabled = busy || !ids.length || (creating ? !name.trim() : !target);

  async function submit() {
    if (disabled) return;
    setBusy(true);
    let topic = target?.topic;
    if (creating) topic = (await actions.save({ name: name.trim(), config: emptyTopicConfig() }, `Tematika »${name.trim()}« ustvarjena.`)) ?? undefined;
    const ok = topic
      ? await actions.correct(topic.id, mode === 'add' ? { include: ids } : { exclude: ids }, mode === 'add' ? `V tematiko »${topic.name}«: ${videoCount(ids.length)}.` : `Izločeno iz tematike »${topic.name}«: ${videoCount(ids.length)}.`)
      : false;
    setBusy(false);
    if (!ok) return;
    setTopicId('');
    setName('');
    onOpenChange(false);
    onDone?.();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Tematika (${videoCount(videoIds.length)})`}
      sheet
      footer={
        <Button onClick={() => void submit()} disabled={disabled}>
          <Shapes className="size-4" aria-hidden /> {mode === 'exclude' ? 'Izloči' : creating ? 'Ustvari in dodaj' : 'Dodaj'} ({ids.length.toLocaleString('sl-SI')})
        </Button>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {addOnly ? null : (
          <Segmented<'add' | 'exclude'>
            label="Dejanje"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setTopicId('');
            }}
            options={[
              { value: 'add', label: 'Dodaj v tematiko' },
              { value: 'exclude', label: 'Izloči iz tematike' },
            ]}
          />
        )}
        <div className="space-y-1">
          <Label htmlFor="topic-target">Tematika</Label>
          <Select id="topic-target" value={topicId} onChange={(e) => setTopicId(e.target.value)}>
            <option value="">{mode === 'add' ? 'Nova tematika …' : options.length ? 'Izberi …' : 'Izbrani videi niso v nobeni tematiki'}</option>
            {options.map(({ topic: t, members: m }) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {m.length ? ` (${m.length} že v njej)` : ''}
              </option>
            ))}
          </Select>
        </div>
        {creating ? (
          <div className="space-y-1">
            <Label htmlFor="topic-new-name">Ime nove tematike</Label>
            <Input id="topic-new-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="npr. Vesolje" />
          </div>
        ) : null}
        <p className="text-xs text-muted">Ročni popravek ima prednost pred izrazi, kanali in serijami. Odločitev videov ne spremeni.</p>
      </form>
    </Dialog>
  );
}

/** "Dodaj serijo v tematiko": the series joins by name, so it counts on every channel. */
export function SeriesTopicDialog({ base, title, onClose }: { base: string; title: string; onClose(): void }) {
  const { topics } = useTopics();
  const actions = useTopicActions();
  const [topicId, setTopicId] = useState('');
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const target = topics.find((t) => t.id === topicId);
  const already = target?.config.series.includes(base) ?? false;
  const disabled = busy || already || (!target && !name.trim());

  async function submit() {
    if (disabled) return;
    setBusy(true);
    const config = target?.config ?? emptyTopicConfig();
    const res = await actions.save(
      { id: target?.id, name: target?.name ?? name.trim(), config: { ...config, series: [...config.series, base] } },
      `Serija »${title}« je v tematiki »${target?.name ?? name.trim()}«.`,
      target,
    );
    setBusy(false);
    if (res) onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Dodaj serijo »${title}« v tematiko`}
      description="Velja za serijo s tem imenom na vseh kanalih, tudi za prihodnje epizode."
      footer={
        <Button onClick={() => void submit()} disabled={disabled}>
          {already ? 'Že v tematiki' : target ? 'Dodaj' : 'Ustvari tematiko'}
        </Button>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="series-topic">Tematika</Label>
          <Select id="series-topic" value={topicId} onChange={(e) => setTopicId(e.target.value)}>
            <option value="">Nova tematika …</option>
            {topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </div>
        {!target ? (
          <div className="space-y-1">
            <Label htmlFor="series-topic-name">Ime nove tematike</Label>
            <Input id="series-topic-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
