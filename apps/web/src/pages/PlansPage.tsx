import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, ClipboardCopy, Download, ExternalLink, ListVideo, Play, Plus, SkipForward, Trash2, Undo2, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  addToPlan,
  channelLabel,
  filterVideos,
  formatDuration,
  moveItem,
  nextPending,
  normalizeFilters,
  PLAN_OUTCOME_LABELS,
  planToMarkdown,
  planTotals,
  todaySelection,
  videoCount,
  videoUrl,
  youtubeWatchLinks,
  type PlanItem,
  type PlanOutcome,
  type VideoRow,
  type WatchPlan,
} from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { useSavedViews } from '@/components/filters';
import { Alert, Button, Card, ConfirmDialog, EmptyState, Input, Label, PageHeader, Select, Spinner } from '@/components/ui';
import { VideoThumb } from '@/components/video';
import { deleteWatchPlan, describeError, saveWatchPlan } from '@/lib/api';
import { useData } from '@/lib/data';
import { plansKey, useFilterContext, usePlans } from '@/lib/insights';
import { cn } from '@/lib/utils';

const SELECTED_KEY = 'wlh-plan';
const MAX_ITEMS = 2000;

function minutes(seconds: number): string {
  return seconds ? formatDuration(seconds) : '0 min';
}

export function PlansPage() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const plans = usePlans();
  const { byId, videos } = useData();
  const views = useSavedViews();
  const ctx = useFilterContext();
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem(SELECTED_KEY));
  const [newName, setNewName] = useState('');
  const [removing, setRemoving] = useState(false);
  const [viewId, setViewId] = useState('');
  const key = plansKey(session?.userId);

  const list = plans.data ?? [];
  const plan = list.find((p) => p.id === selectedId) ?? list[0] ?? null;
  const select = (id: string | null) => {
    setSelectedId(id);
    if (id) localStorage.setItem(SELECTED_KEY, id);
    else localStorage.removeItem(SELECTED_KEY);
  };

  /** Optimistic save: the list updates at once, the server replaces the items in one call. */
  async function save(next: WatchPlan, message?: string) {
    const previous = queryClient.getQueryData<WatchPlan[]>(key);
    queryClient.setQueryData<WatchPlan[]>(key, (all) => all?.map((p) => (p.id === next.id ? next : p)));
    try {
      await saveWatchPlan(backend, { id: next.id, name: next.name, budget_minutes: next.budget_minutes, items: next.items.map((i) => ({ video_id: i.video_id, outcome: i.outcome })) });
      if (message) toast.success(message);
    } catch (e) {
      queryClient.setQueryData(key, previous);
      toast.error(describeError(e));
    } finally {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }

  async function create() {
    const name = newName.trim();
    if (!name) return;
    try {
      const res = await saveWatchPlan(backend, { name, budget_minutes: 60, items: [] });
      setNewName('');
      select(res.id);
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  async function remove() {
    if (!plan) return;
    try {
      await deleteWatchPlan(backend, plan.id);
      toast.success(`Plan »${plan.name}« izbrisan (videi ostanejo na seznamu).`);
      select(null);
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setRemoving(false);
    }
  }

  const fromView = () => {
    if (!plan) return;
    const view = views.data?.find((v) => v.id === viewId);
    if (!view) return;
    const ids = filterVideos(videos, normalizeFilters(view.filters), ctx)
      .filter((v) => v.present)
      .map((v) => v.video_id);
    const items = addToPlan(plan, ids).slice(0, MAX_ITEMS);
    void save({ ...plan, items }, `Iz pogleda »${view.name}« dodanih ${videoCount(items.length - plan.items.length)}.`);
  };

  if (plans.isPending) return <Spinner />;

  return (
    <>
      <PageHeader title="Plani" description="Seznami za gledanje z vrstnim redom in proračunom časa. Odpreš jih na YouTubu kot začasen seznam predvajanja." />
      {plans.isError ? <Alert tone="danger" title="Planov ni bilo mogoče naložiti">{describeError(plans.error)}</Alert> : null}

      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        {list.length ? (
          <div className="min-w-40 flex-1 space-y-1 sm:max-w-xs">
            <Label htmlFor="plan-select">Plan</Label>
            <Select id="plan-select" value={plan?.id ?? ''} onChange={(e) => select(e.target.value)}>
              {list.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.items.length})
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <div className="min-w-40 flex-1 space-y-1 sm:max-w-xs">
          <Label htmlFor="plan-new">Nov plan</Label>
          <Input id="plan-new" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={100} placeholder="npr. Vikend" />
        </div>
        <Button type="submit" variant="secondary" disabled={!newName.trim()}>
          <Plus className="size-4" aria-hidden /> Ustvari
        </Button>
      </form>

      {!plan ? (
        <EmptyState icon={<ListVideo className="size-6" />} title="Še ni planov">
          Ustvari plan zgoraj ali v Triage izberi videe in klikni »Dodaj v plan«. Dodajaš lahko tudi celotne skupine (Skupine) ali shranjen pogled.
        </EmptyState>
      ) : (
        <PlanView
          key={plan.id}
          plan={plan}
          byId={byId}
          onSave={(p, m) => void save(p, m)}
          onRemove={() => setRemoving(true)}
          addFromView={
            views.data?.length ? (
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-40 flex-1 space-y-1">
                  <Label htmlFor="plan-view">Dodaj iz shranjenega pogleda</Label>
                  <Select id="plan-view" value={viewId} onChange={(e) => setViewId(e.target.value)}>
                    <option value="">Izberi …</option>
                    {views.data.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button variant="secondary" onClick={fromView} disabled={!viewId}>
                  Dodaj
                </Button>
              </div>
            ) : null
          }
        />
      )}

      <ConfirmDialog open={removing} onOpenChange={setRemoving} title={`Izbrišem plan »${plan?.name ?? ''}«?`} confirmLabel="Izbriši plan" danger onConfirm={() => void remove()}>
        Izbriše se samo plan; videi in odločitve ostanejo.
      </ConfirmDialog>
    </>
  );
}

function PlanView({
  plan,
  byId,
  onSave,
  onRemove,
  addFromView,
}: {
  plan: WatchPlan;
  byId: Map<string, VideoRow>;
  onSave(p: WatchPlan, message?: string): void;
  onRemove(): void;
  addFromView: ReactNode;
}) {
  const items = useMemo(() => [...plan.items].sort((a, b) => a.position - b.position), [plan.items]);
  const totals = planTotals(plan, byId);
  const today = todaySelection(plan, byId);
  const todaySeconds = today.reduce((s, i) => s + (byId.get(i.video_id)?.duration_s ?? 0), 0);
  const pendingIds = items.filter((i) => i.outcome === 'pending').map((i) => i.video_id);
  const links = youtubeWatchLinks(pendingIds);
  const next = nextPending(plan);
  const [name, setName] = useState(plan.name);
  const [budget, setBudget] = useState(String(plan.budget_minutes));

  const setOutcome = (id: string, outcome: PlanOutcome) => onSave({ ...plan, items: items.map((i) => (i.video_id === id ? { ...i, outcome } : i)) });
  const move = (id: string, delta: number) => onSave({ ...plan, items: moveItem(items, id, delta) });
  const removeItem = (id: string) => onSave({ ...plan, items: items.filter((i) => i.video_id !== id).map((i, position) => ({ ...i, position })) });
  const markdown = () => planToMarkdown(plan, byId);

  return (
    <div className="space-y-4">
      {/* "Kaj gledam danes": first on a phone. */}
      <Card className="border-accent/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Kaj gledam danes</h2>
            <p className="text-sm text-muted">
              {today.length ? `${videoCount(today.length)} · ${minutes(todaySeconds)} od ${plan.budget_minutes} min proračuna` : 'V planu ni čakajočih videov.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {today.length ? (
              <Button asChild>
                <a href={youtubeWatchLinks(today.map((i) => i.video_id))[0]} target="_blank" rel="noreferrer noopener">
                  <Play className="size-4" aria-hidden /> Odpri na YouTubu
                </a>
              </Button>
            ) : null}
            {next ? (
              <Button asChild variant="secondary">
                <a href={videoUrl(next.video_id)} target="_blank" rel="noreferrer noopener" title="Če povezava s seznamom ne deluje">
                  <SkipForward className="size-4" aria-hidden /> Odpri naslednji
                </a>
              </Button>
            ) : null}
          </div>
        </div>
        {today.length ? (
          <ol className="mt-3 space-y-1 text-sm">
            {today.map((i) => {
              const v = byId.get(i.video_id);
              return (
                <li key={i.video_id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{v?.title ?? i.video_id}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">{formatDuration(v?.duration_s ?? null)}</span>
                  <Button size="iconSm" variant="ghost" aria-label={`Ogledano: ${v?.title ?? i.video_id}`} onClick={() => setOutcome(i.video_id, 'watched')}>
                    <Check className="size-4" aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ol>
        ) : null}
      </Card>

      <Card className="space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="plan-name-edit">Ime</Label>
            <Input id="plan-name-edit" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== plan.name && onSave({ ...plan, name: name.trim() })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="plan-budget">Proračun (min)</Label>
            <Input
              id="plan-budget"
              inputMode="numeric"
              value={budget}
              onChange={(e) => setBudget(e.target.value.replace(/\D/g, ''))}
              onBlur={() => {
                const n = Math.min(100000, Number(budget) || 0);
                if (n !== plan.budget_minutes) onSave({ ...plan, budget_minutes: n });
              }}
            />
          </div>
          <Button variant="danger" onClick={onRemove}>
            <Trash2 className="size-4" aria-hidden /> Izbriši plan
          </Button>
        </div>
        <p className="text-sm text-muted">
          {videoCount(totals.count)} · čaka {totals.pending} ({minutes(totals.pendingSeconds)}) · ogledanih {totals.watched} · preskočenih {totals.skipped} · skupaj {minutes(totals.seconds)}
          {totals.unknownDuration ? ` · brez trajanja ${totals.unknownDuration}` : ''}
        </p>
        <div className="flex flex-wrap gap-2">
          {links.map((url, i) => (
            <Button key={url} asChild variant="secondary" size="sm">
              <a href={url} target="_blank" rel="noreferrer noopener">
                <ExternalLink className="size-3.5" aria-hidden /> YouTube{links.length > 1 ? ` ${i + 1}/${links.length}` : ''} ({Math.min(50, pendingIds.length - i * 50)})
              </a>
            </Button>
          ))}
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void navigator.clipboard.writeText(markdown()).then(
                () => toast.success('Markdown kopiran.'),
                () => toast.error('Kopiranje ni uspelo.'),
              )
            }
          >
            <ClipboardCopy className="size-3.5" aria-hidden /> Kopiraj Markdown
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }));
              const a = document.createElement('a');
              a.href = url;
              a.download = `${plan.name.replace(/[^\p{L}\p{N}_-]+/gu, '-')}.md`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            <Download className="size-3.5" aria-hidden /> Prenesi .md
          </Button>
        </div>
        {links.length > 1 ? <p className="text-xs text-muted">YouTube sprejme največ 50 videov na povezavo, zato je čakajočih več povezav.</p> : null}
        {addFromView}
      </Card>

      {!items.length ? (
        <p className="text-sm text-muted">
          Plan je prazen. Dodaj videe v <Link to="/triage" className="underline">Triage</Link> (izberi → »Dodaj v plan«) ali v <Link to="/skupine" className="underline">Skupinah</Link>.
        </p>
      ) : (
        <ol className="divide-y divide-border rounded-xl border border-border bg-surface" aria-label={`Videi v planu ${plan.name}`}>
          {items.map((item, idx) => (
            <PlanRow
              key={item.video_id}
              item={item}
              video={byId.get(item.video_id)}
              first={idx === 0}
              last={idx === items.length - 1}
              onOutcome={(o) => setOutcome(item.video_id, o)}
              onMove={(d) => move(item.video_id, d)}
              onRemove={() => removeItem(item.video_id)}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

function PlanRow({
  item,
  video,
  first,
  last,
  onOutcome,
  onMove,
  onRemove,
}: {
  item: PlanItem;
  video: VideoRow | undefined;
  first: boolean;
  last: boolean;
  onOutcome(o: PlanOutcome): void;
  onMove(delta: number): void;
  onRemove(): void;
}) {
  const title = video?.title || item.video_id;
  return (
    <li className={cn('flex items-center gap-2 px-2 py-2 sm:gap-3 sm:px-3', item.outcome !== 'pending' && 'opacity-60')}>
      <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted">{item.position + 1}</span>
      {video ? <VideoThumb video={video} className="hidden h-[45px] w-20 sm:block" /> : null}
      <div className="min-w-0 flex-1">
        <a href={videoUrl(item.video_id)} target="_blank" rel="noreferrer noopener" className={cn('line-clamp-2 text-sm font-medium hover:underline', item.outcome === 'watched' && 'line-through')}>
          {title}
        </a>
        <p className="truncate text-xs text-muted">
          {video ? `${channelLabel(video)} · ${formatDuration(video.duration_s)}` : 'ni več v hubu'}
          {item.outcome !== 'pending' ? ` · ${PLAN_OUTCOME_LABELS[item.outcome]}` : ''}
          {video && !video.present ? ' · ni več na Poznejšem ogledu' : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center">
        {item.outcome === 'pending' ? (
          <>
            <Button size="iconSm" variant="ghost" aria-label={`Ogledano: ${title}`} onClick={() => onOutcome('watched')}>
              <Check className="size-4" aria-hidden />
            </Button>
            <Button size="iconSm" variant="ghost" aria-label={`Preskoči: ${title}`} onClick={() => onOutcome('skipped')}>
              <SkipForward className="size-4" aria-hidden />
            </Button>
          </>
        ) : (
          <Button size="iconSm" variant="ghost" aria-label={`Nazaj na čakajoče: ${title}`} onClick={() => onOutcome('pending')}>
            <Undo2 className="size-4" aria-hidden />
          </Button>
        )}
        <Button size="iconSm" variant="ghost" aria-label={`Višje: ${title}`} disabled={first} onClick={() => onMove(-1)} className="hidden sm:inline-flex">
          <ArrowUp className="size-4" aria-hidden />
        </Button>
        <Button size="iconSm" variant="ghost" aria-label={`Nižje: ${title}`} disabled={last} onClick={() => onMove(1)} className="hidden sm:inline-flex">
          <ArrowDown className="size-4" aria-hidden />
        </Button>
        <Button size="iconSm" variant="ghost" aria-label={`Odstrani iz plana: ${title}`} onClick={onRemove}>
          <X className="size-4" aria-hidden />
        </Button>
      </div>
    </li>
  );
}
