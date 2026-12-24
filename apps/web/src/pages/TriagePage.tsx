import { useVirtualizer } from '@tanstack/react-virtual';
import { CheckSquare, Combine, Keyboard, Layers, List, ListPlus, Rows3, Shapes, Shield, ShieldOff, Split, Square, Tag, Ungroup, Upload, X } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  channelLabel,
  countByDecision,
  DECISION_LABELS,
  filterVideos,
  filtersFromParams,
  filtersToParams,
  formatDuration,
  GROUP_KIND_LABELS,
  groupStats,
  LIKELY_DELETE_SCORE,
  normalizeFilters,
  normalizeTag,
  paramsHaveFilters,
  type Decision,
  type DecisionPatch,
  type Filters,
  type ScoreResult,
  type VideoGroup,
  type VideoRow,
  videoCount,
} from '@wlh/domain';
import { CardTriage, emptyStats, loadCardSession, saveCardSession, type CardSession } from '@/components/CardTriage';
import { FilterBar, FilterChip, useSavedViews } from '@/components/filters';
import { GroupKeepDialog } from '@/components/GroupKeepDialog';
import { AddToPlanDialog, useGroupOverrideActions } from '@/components/insights-ui';
import { TopicAssignDialog } from '@/components/topics-ui';
import { Button, ConfirmDialog, Dialog, EmptyState, Input, Kbd, Label, Segmented, Spinner } from '@/components/ui';
import { DecisionIcon, DecisionPill, VideoDetail, VideoThumb, videoMetaLine } from '@/components/video';
import { useData } from '@/lib/data';
import { useHotkeys, useMediaQuery } from '@/lib/hotkeys';
import { hasWatchProgress, liveMembers, useFilterContext, useGrouping } from '@/lib/insights';
import { cn } from '@/lib/utils';

type Density = 'comfortable' | 'compact';
const ROW_HEIGHT: Record<Density | 'mobile', number> = { comfortable: 76, compact: 44, mobile: 68 };
const BULK_CONFIRM_LIMIT = 50;

declare global {
  interface Window {
    __wlhPerf?: { lastFilterMs?: number; total?: number; found?: number };
  }
}

export function TriagePage() {
  const { videos, byId, decide, undo, queue, loading } = useData();
  const [params, setParams] = useSearchParams();
  const views = useSavedViews();
  const desktop = useMediaQuery('(min-width: 768px)');
  // Side panel only when the list keeps enough room; otherwise details open in a sheet.
  const sideDetail = useMediaQuery('(min-width: 1100px)');
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const setFilters = (f: Filters) => setParams(filtersToParams(f), { replace: true });

  // Default saved view when Triage is opened without filters.
  const defaultApplied = useRef(false);
  useEffect(() => {
    if (defaultApplied.current || !views.data) return;
    defaultApplied.current = true;
    const def = views.data.find((v) => v.is_default);
    if (def && !paramsHaveFilters(params)) setParams(filtersToParams(normalizeFilters(def.filters)), { replace: true });
  }, [views.data, params, setParams]);

  const deferredFilters = useDeferredValue(filters);
  const ctx = useFilterContext();
  const { grouping } = useGrouping();
  const overrideActions = useGroupOverrideActions();
  const showWatched = useMemo(() => hasWatchProgress(videos), [videos]);
  const filtered = useMemo(() => {
    const t0 = performance.now();
    const out = filterVideos(videos, deferredFilters, ctx);
    window.__wlhPerf = { ...window.__wlhPerf, lastFilterMs: Math.round((performance.now() - t0) * 10) / 10, total: videos.length, found: out.length };
    return out;
  }, [videos, deferredFilters, ctx]);
  const counts = useMemo(() => countByDecision(filterVideos(videos, { ...deferredFilters, decisions: [] }, ctx)), [videos, deferredFilters, ctx]);
  const group = filters.group ? (grouping.byId.get(filters.group) ?? null) : null;
  const [planIds, setPlanIds] = useState<string[] | null>(null);
  const [topicIds, setTopicIds] = useState<string[] | null>(null);
  const [keepGroup, setKeepGroup] = useState<VideoGroup | null>(null);

  const [density, setDensity] = useState<Density>(() => (localStorage.getItem('wlh-density') as Density) ?? 'comfortable');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [mobileDetail, setMobileDetail] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [confirm, setConfirm] = useState<{ ids: string[]; patch: DecisionPatch } | null>(null);
  const [tagDialog, setTagDialog] = useState<'add' | 'remove' | null>(null);
  const [card, setCardState] = useState<CardSession | null>(() => loadCardSession('triage'));
  const setCard = (s: CardSession | null) => {
    saveCardSession('triage', s);
    setCardState(s);
  };

  // Selection is cleared when the filters change (the count must match what is visible).
  const filterKey = params.toString();
  const [prevKey, setPrevKey] = useState(filterKey);
  if (prevKey !== filterKey) {
    setPrevKey(filterKey);
    setSelected(new Set());
    setAnchor(null);
  }

  const activeIndex = activeId ? filtered.findIndex((v) => v.video_id === activeId) : -1;
  const active = activeIndex >= 0 ? filtered[activeIndex]! : (filtered[0] ?? null);
  const activeIdx = activeIndex >= 0 ? activeIndex : 0;

  const parentRef = useRef<HTMLDivElement>(null);
  const rowHeight = desktop ? ROW_HEIGHT[density] : ROW_HEIGHT.mobile;
  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);


  const moveTo = (idx: number) => {
    const v = filtered[Math.max(0, Math.min(filtered.length - 1, idx))];
    if (!v) return;
    setActiveId(v.video_id);
    virtualizer.scrollToIndex(filtered.indexOf(v), { align: 'auto' });
  };

  const run = (ids: string[], patch: DecisionPatch) => {
    if (!ids.length) return;
    if (patch.decision === 'delete' && ids.length > BULK_CONFIRM_LIMIT) {
      setConfirm({ ids, patch });
      return;
    }
    decide(ids, patch);
  };

  const decideActive = (d: Decision) => {
    if (!active) return;
    const next = filtered[activeIdx + 1] ?? filtered[activeIdx - 1];
    decide([active.video_id], { decision: d });
    // Move on; if the decided video stays visible, the next one becomes active.
    setActiveId(next?.video_id ?? null);
  };

  const toggle = (idx: number, shift: boolean) => {
    const v = filtered[idx];
    if (!v) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && anchor !== null) {
        const [a, b] = anchor < idx ? [anchor, idx] : [idx, anchor];
        const on = !prev.has(v.video_id);
        for (let i = a; i <= b; i++) {
          const id = filtered[i]!.video_id;
          if (on) next.add(id);
          else next.delete(id);
        }
      } else if (next.has(v.video_id)) next.delete(v.video_id);
      else next.add(v.video_id);
      return next;
    });
    setAnchor(idx);
  };

  useHotkeys(
    {
      j: () => moveTo(activeIdx + 1),
      ArrowDown: () => moveTo(activeIdx + 1),
      k: () => moveTo(activeIdx - 1),
      ArrowUp: () => moveTo(activeIdx - 1),
      '1': () => decideActive('keep'),
      '2': () => decideActive('maybe'),
      '3': () => decideActive('delete'),
      '0': () => decideActive('undecided'),
      x: () => toggle(activeIdx, false),
      p: () => window.dispatchEvent(new Event('wlh:play')),
      z: () => {
        const last = queue.lastUndoable();
        if (last) undo(last.id, last.label);
      },
      '?': () => setHelp(true),
      '/': () => document.getElementById('triage-search')?.focus(),
      Escape: () => setSelected(new Set()),
    },
    !card,
  );

  if (card) {
    return (
      <>
        <div className="mb-4 flex items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Triage</h1>
          <Button variant="secondary" size="sm" onClick={() => setCard(null)}>
            <List className="size-4" aria-hidden /> Nazaj na seznam
          </Button>
        </div>
        <CardTriage session={card} onChange={setCard} onExit={() => setCard(null)} />
      </>
    );
  }

  if (loading) return <Spinner />;
  if (!videos.length) {
    return (
      <>
        <h1 className="mb-6 text-2xl font-semibold tracking-tight">Triage</h1>
        <EmptyState
          icon={<Rows3 className="size-6" />}
          title="Seznam je prazen"
          action={
            <Button asChild variant="secondary">
              <Link to="/uvoz">
                <Upload className="size-4" aria-hidden /> Na uvoz
              </Link>
            </Button>
          }
        >
          Ko uvoziš prvi export, tu odločaš za vsak video.
        </EmptyState>
      </>
    );
  }

  const selectedIds = [...selected];
  const selectAllFound = () => setSelected(new Set(filtered.map((v) => v.video_id)));
  const selecting = selected.size > 0;

  return (
    <div className="flex h-[calc(100dvh-9rem)] flex-col md:h-[calc(100dvh-5rem)]">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Triage</h1>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!filtered.length}
            onClick={() =>
              setCard({ source: 'triage', label: 'Triage: najdeni', ids: filtered.map((v) => v.video_id), index: 0, stats: emptyStats(), startedAt: new Date().toISOString() })
            }
          >
            <Layers className="size-4" aria-hidden /> Ena po ena
          </Button>
          {desktop ? (
            <>
              <Segmented
                label="Gostota seznama"
                value={density}
                onChange={(d) => {
                  setDensity(d);
                  localStorage.setItem('wlh-density', d);
                }}
                options={[
                  { value: 'comfortable', label: 'Velike' },
                  { value: 'compact', label: 'Kompaktne' },
                ]}
              />
              <Button variant="ghost" size="iconSm" aria-label="Bližnjice (?)" onClick={() => setHelp(true)}>
                <Keyboard className="size-4" aria-hidden />
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <FilterBar
        filters={filters}
        onChange={setFilters}
        videos={videos}
        resultCount={filtered.length}
        counts={counts}
        compact={!desktop}
        showWatched={showWatched}
        chips={
          <>
            <FilterChip on={filters.scoreMin !== null} onClick={() => setFilters({ ...filters, scoreMin: filters.scoreMin === null ? LIKELY_DELETE_SCORE : null, sort: filters.scoreMin === null ? 'score' : filters.sort })}>
              Verjetno za brisanje
            </FilterChip>
            {showWatched ? (
              <FilterChip on={filters.watched} onClick={() => setFilters({ ...filters, watched: !filters.watched })}>
                Ogledani
              </FilterChip>
            ) : null}
            {filters.added ? (
              <FilterChip on removable onClick={() => setFilters({ ...filters, added: null })}>
                Dodani {filters.added}
              </FilterChip>
            ) : null}
            {filters.group ? (
              <FilterChip on removable onClick={() => setFilters({ ...filters, group: null })}>
                Skupina: {group?.title ?? 'ni več'}
              </FilterChip>
            ) : null}
          </>
        }
      />
      {group ? <GroupBanner group={group} byId={byId} onKeep={() => setKeepGroup(group)} onPlan={() => setPlanIds(liveMembers(group, byId).map((v) => v.video_id))} /> : null}

      <div className={cn('mt-2 flex min-h-11 flex-wrap items-center gap-2 rounded-lg px-2 py-1 text-sm', selecting && 'bg-accent-soft')} aria-live="polite">
        {selecting ? (
          <>
            <span className="font-medium tabular-nums">Izbranih: {selected.size.toLocaleString('sl-SI')}</span>
            <div className="flex flex-wrap gap-1">
              {(['keep', 'maybe', 'delete', 'undecided'] as Decision[]).map((d) => (
                <Button key={d} size="sm" variant="secondary" onClick={() => run(selectedIds, { decision: d })}>
                  {DECISION_LABELS[d]}
                </Button>
              ))}
              <Button size="sm" variant="secondary" onClick={() => run(selectedIds, { protected: true })} aria-label="Zaščiti izbrane">
                <Shield className="size-3.5" aria-hidden />
              </Button>
              <Button size="sm" variant="secondary" onClick={() => run(selectedIds, { protected: false })} aria-label="Odstrani zaščito izbranim">
                <ShieldOff className="size-3.5" aria-hidden />
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setTagDialog('add')}>
                <Tag className="size-3.5" aria-hidden /> Oznaka
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setTagDialog('remove')}>
                − Oznaka
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setPlanIds(selectedIds)}>
                <ListPlus className="size-3.5" aria-hidden /> V plan
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setTopicIds(selectedIds)}>
                <Shapes className="size-3.5" aria-hidden /> Tematika
              </Button>
              {selected.size >= 2 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void overrideActions.save('merge', { video_ids: selectedIds }, `Združeno v skupino: ${videoCount(selectedIds.length)}.`).then((ok) => ok && setSelected(new Set()))}
                >
                  <Combine className="size-3.5" aria-hidden /> Združi v skupino
                </Button>
              ) : null}
              {group ? (
                <>
                  {selected.size >= 2 && selected.size < group.members.length ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void overrideActions.save('split', { video_ids: selectedIds }, `Ločeno v novo skupino: ${videoCount(selectedIds.length)}.`).then((ok) => ok && setSelected(new Set()))}
                    >
                      <Split className="size-3.5" aria-hidden /> Loči v novo skupino
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void overrideActions.save('exclude', { video_ids: selectedIds }, `Izločeno iz skupine: ${videoCount(selectedIds.length)}.`).then((ok) => ok && setSelected(new Set()))}
                  >
                    <Ungroup className="size-3.5" aria-hidden /> Izloči iz skupine
                  </Button>
                </>
              ) : null}
            </div>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} aria-label="Počisti izbiro">
              <X className="size-3.5" aria-hidden /> Počisti
            </Button>
          </>
        ) : (
          <span className="text-xs text-muted">{desktop ? 'Shift + klik izbere razpon. ' : 'Dolg pritisk izbere video. '}</span>
        )}
        {filtered.length && selected.size !== filtered.length ? (
          <Button size="sm" variant="ghost" onClick={selectAllFound}>
            <CheckSquare className="size-3.5" aria-hidden /> Izberi vse najdeno ({filtered.length.toLocaleString('sl-SI')})
          </Button>
        ) : null}
      </div>

      <div className="mt-2 flex min-h-0 flex-1 gap-4">
        <div
          ref={parentRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface"
          role="listbox"
          aria-label="Videi"
          aria-multiselectable="true"
          aria-activedescendant={active ? `row-${active.video_id}` : undefined}
          tabIndex={0}
          data-filter-ms={window.__wlhPerf?.lastFilterMs}
        >
          {!filtered.length ? <p className="p-6 text-center text-sm text-muted">Noben video ne ustreza filtrom.</p> : null}
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((item) => {
              const v = filtered[item.index]!;
              return (
                <Row
                  key={v.video_id}
                  video={v}
                  index={item.index}
                  top={item.start}
                  height={rowHeight}
                  density={desktop ? density : 'mobile'}
                  active={active?.video_id === v.video_id}
                  selected={selected.has(v.video_id)}
                  selecting={selecting}
                  score={ctx.scores?.get(v.video_id) as ScoreResult | undefined}
                  onActivate={() => {
                    setActiveId(v.video_id);
                    if (!sideDetail) setMobileDetail(v.video_id);
                  }}
                  onToggle={(shift) => toggle(item.index, shift)}
                />
              );
            })}
          </div>
        </div>
        {sideDetail ? (
          <aside className="w-[380px] shrink-0 overflow-y-auto rounded-xl border border-border bg-surface p-4 2xl:w-[460px]" aria-label="Podrobnosti videa">
            {active ? <VideoDetail video={byId.get(active.video_id) ?? active} onDecide={decideActive} /> : <p className="text-sm text-muted">Izberi video.</p>}
          </aside>
        ) : null}
      </div>

      {!sideDetail ? (
        <Dialog open={!!mobileDetail} onOpenChange={(o) => !o && setMobileDetail(null)} title="Video" sheet>
          {mobileDetail && byId.get(mobileDetail) ? <VideoDetail video={byId.get(mobileDetail)!} /> : null}
        </Dialog>
      ) : null}

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Označi ${videoCount(confirm?.ids.length ?? 0)} za brisanje?`}
        confirmLabel={`Označi ${confirm?.ids.length.toLocaleString('sl-SI')} za brisanje`}
        danger
        onConfirm={() => {
          if (confirm) decide(confirm.ids, confirm.patch);
          setConfirm(null);
        }}
      >
        To je samo odločitev v hubu (na YouTubu se nič ne izbriše). Dejanje lahko razveljaviš v Zgodovini ali s tipko <Kbd>z</Kbd>.
      </ConfirmDialog>

      <TagDialog
        mode={tagDialog}
        count={selected.size}
        onClose={() => setTagDialog(null)}
        onSubmit={(tag) => {
          run(selectedIds, tagDialog === 'add' ? { add_tags: [tag] } : { remove_tags: [tag] });
          setTagDialog(null);
        }}
      />
      <ShortcutsDialog open={help} onOpenChange={setHelp} />
      <AddToPlanDialog open={!!planIds} onOpenChange={(o) => !o && setPlanIds(null)} videoIds={planIds ?? []} onDone={() => setSelected(new Set())} />
      {topicIds ? <TopicAssignDialog open onOpenChange={(o) => !o && setTopicIds(null)} videoIds={topicIds} onDone={() => setSelected(new Set())} /> : null}
      {keepGroup ? <GroupKeepDialog group={keepGroup} onClose={() => setKeepGroup(null)} /> : null}
    </div>
  );
}

function GroupBanner({ group, byId, onKeep, onPlan }: { group: VideoGroup; byId: Map<string, VideoRow>; onKeep(): void; onPlan(): void }) {
  const stats = groupStats({ members: liveMembers(group, byId) });
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm" data-testid="group-banner">
      <Layers className="size-4 text-accent" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-semibold">{group.title}</span>
        <span className="text-muted">
          {' '}
          · {GROUP_KIND_LABELS[group.kind]} · {group.channelLabel} · {videoCount(stats.count)} · {formatDuration(stats.durationS)} · neodločenih {stats.decisions.undecided}
        </span>
      </span>
      <Button size="sm" variant="secondary" onClick={onKeep}>
        Obdrži enega …
      </Button>
      <Button size="sm" variant="ghost" onClick={onPlan}>
        <ListPlus className="size-3.5" aria-hidden /> V plan
      </Button>
    </div>
  );
}

function Row({
  video,
  index,
  top,
  height,
  density,
  active,
  selected,
  selecting,
  score,
  onActivate,
  onToggle,
}: {
  score?: ScoreResult;
  video: VideoRow;
  index: number;
  top: number;
  height: number;
  density: Density | 'mobile';
  active: boolean;
  selected: boolean;
  selecting: boolean;
  onActivate(): void;
  onToggle(shift: boolean): void;
}) {
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; fired: boolean } | null>(null);
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    const timer = setTimeout(() => {
      if (press.current) press.current.fired = true;
      navigator.vibrate?.(15);
      onToggle(false);
    }, 450);
    press.current = { timer, fired: false };
  };
  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
  };
  const onClick = (e: MouseEvent) => {
    if (press.current?.fired) {
      press.current = null;
      return;
    }
    press.current = null;
    if (selecting && density === 'mobile') onToggle(false);
    else if (e.shiftKey) onToggle(true);
    else onActivate();
  };
  const showThumb = density !== 'compact';
  const mobile = density === 'mobile';
  return (
    <div
      id={`row-${video.video_id}`}
      role="option"
      aria-selected={selected}
      aria-posinset={index + 1}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerUp={cancelPress}
      onPointerLeave={cancelPress}
      onPointerCancel={cancelPress}
      onContextMenu={(e) => density === 'mobile' && e.preventDefault()}
      className={cn(
        'absolute left-0 right-0 flex cursor-pointer items-center gap-3 border-b border-border px-2 select-none',
        active && 'bg-accent-soft/60',
        selected && 'bg-accent-soft',
        !video.present && 'opacity-60',
      )}
      style={{ top, height }}
    >
      {/* On a phone the checkbox appears only while selecting (long press starts it). */}
      {mobile && !selecting ? null : (
      <button
        type="button"
        tabIndex={-1}
        aria-label={selected ? 'Odznači' : 'Izberi'}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(e.shiftKey);
        }}
        className="flex size-9 shrink-0 items-center justify-center rounded text-muted hover:text-text"
      >
        {selected ? <CheckSquare className="size-4 text-accent" aria-hidden /> : <Square className="size-4" aria-hidden />}
      </button>
      )}
      {showThumb ? <VideoThumb video={video} className={density === 'mobile' ? 'h-[45px] w-20' : 'h-[63px] w-28'} /> : null}
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-medium', mobile ? 'line-clamp-2 leading-snug' : 'truncate')}>{video.title || <span className="text-muted">(brez naslova)</span>}</p>
        <p className="truncate text-xs text-muted">
          {channelLabel(video)}
          {density === 'compact' ? ` · ${formatDuration(video.duration_s)}` : ''} · {videoMetaLine(video)}
          {video.tags.length || video.rule_tags.length ? <span className="text-accent"> · {[...video.tags, ...video.rule_tags.map((t) => '#' + t)].join(', ')}</span> : null}
        </p>
      </div>
      {video.protected ? <Shield className="size-3.5 shrink-0 text-accent" aria-label="Zaščiten" /> : null}
      {!mobile && score && score.score > 0 ? (
        <span
          className={cn('w-9 shrink-0 rounded text-center text-[11px] font-medium tabular-nums', score.score >= LIKELY_DELETE_SCORE ? 'bg-delete/15 text-delete' : 'text-muted')}
          title={`Ocena čiščenja ${score.score}: ${score.reasons.map((r) => r.label).join(', ')}`}
          aria-label={`Ocena čiščenja ${score.score}`}
        >
          {score.score}
        </span>
      ) : null}
      {mobile ? <DecisionIcon decision={video.decision} className="shrink-0" /> : <DecisionPill decision={video.decision} className="shrink-0" />}
    </div>
  );
}

function TagDialog({ mode, count, onClose, onSubmit }: { mode: 'add' | 'remove' | null; count: number; onClose(): void; onSubmit(tag: string): void }) {
  const [value, setValue] = useState('');
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(o) => !o && onClose()}
      title={mode === 'add' ? `Dodaj oznako ${count} videom` : `Odstrani oznako ${count} videom`}
      footer={
        <Button
          onClick={() => {
            const t = normalizeTag(value);
            if (t) onSubmit(t);
            setValue('');
          }}
          disabled={!normalizeTag(value)}
        >
          {mode === 'add' ? 'Dodaj' : 'Odstrani'}
        </Button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const t = normalizeTag(value);
          if (t) onSubmit(t);
          setValue('');
        }}
      >
        <Label htmlFor="bulk-tag">Oznaka</Label>
        <Input id="bulk-tag" value={value} onChange={(e) => setValue(e.target.value)} maxLength={50} autoFocus className="mt-1" />
      </form>
    </Dialog>
  );
}

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(o: boolean): void }) {
  const rows: [string, string][] = [
    ['j / ↓', 'naslednji video'],
    ['k / ↑', 'prejšnji video'],
    ['1', 'obdrži'],
    ['2', 'mogoče'],
    ['3', 'izbriši'],
    ['0', 'neodločeno'],
    ['x', 'izberi / odznači'],
    ['Shift + klik', 'izberi razpon'],
    ['p', 'predvajaj / ustavi'],
    ['z', 'razveljavi zadnje dejanje'],
    ['/', 'iskanje'],
    ['Esc', 'počisti izbiro'],
    ['Ctrl + K', 'ukazna paleta'],
    ['?', 'ta seznam'],
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Bližnjice na tipkovnici" description="Ne delujejo med pisanjem v polja.">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, d]) => (
          <div key={k} className="contents">
            <dt>
              <Kbd>{k}</Kbd>
            </dt>
            <dd className="text-muted">{d}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
