import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { Bookmark, Check, Search, SlidersHorizontal, Star, Trash2, Tv, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  activeFilterCount,
  AGE_BUCKETS,
  channelOptions,
  DECISION_LABELS,
  DECISIONS,
  DEFAULT_FILTERS,
  normalizeFilters,
  SORT_KEYS,
  SORT_LABELS,
  tagOptions,
  type Decision,
  type Filters,
  type VideoRow,
} from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { describeError, listSavedViews, type SavedView } from '@/lib/api';
import { cn } from '@/lib/utils';
import { TopicPicker } from './topics-ui';
import { DECISION_TONE } from './video';
import { Button, Dialog, Input, Label, Select } from './ui';

export function useSavedViews() {
  const { backend, session } = useAuth();
  return useQuery({ queryKey: ['saved_views', session?.userId], queryFn: () => listSavedViews(backend) });
}

export function DecisionChips({ value, onChange, counts }: { value: Decision[]; onChange(v: Decision[]): void; counts?: Record<Decision, number> }) {
  return (
    <div role="group" aria-label="Odločitev" className="flex flex-wrap gap-1.5">
      {DECISIONS.map((d) => {
        const on = value.includes(d);
        return (
          <button
            key={d}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== d) : [...value, d])}
            className={cn(
              'min-h-9 rounded-full border px-3 text-xs font-medium',
              on ? cn(DECISION_TONE[d].bg, DECISION_TONE[d].text, DECISION_TONE[d].border) : 'border-border text-muted hover:text-text',
            )}
          >
            {DECISION_LABELS[d]}
            {counts ? <span className="ml-1 tabular-nums opacity-70">{counts[d].toLocaleString('sl-SI')}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function numberOrNull(v: string): number | null {
  if (v.trim() === '') return null;
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function AdvancedFilters({ filters, onChange, videos, showWatched = false }: { filters: Filters; onChange(f: Filters): void; videos: readonly VideoRow[]; showWatched?: boolean }) {
  const tags = useMemo(() => tagOptions(videos), [videos]);
  const set = <K extends keyof Filters>(key: K, value: Filters[K]) => onChange({ ...filters, [key]: value });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor="f-tag">Oznaka</Label>
        <Select id="f-tag" value={filters.tag ?? ''} onChange={(e) => set('tag', e.target.value || null)}>
          <option value="">Vse</option>
          {tags.map((t) => (
            <option key={t.tag} value={t.tag}>
              {t.tag} ({t.count})
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="f-age">Starost</Label>
        <Select id="f-age" value={filters.age ?? ''} onChange={(e) => set('age', (e.target.value || null) as Filters['age'])}>
          <option value="">Vse</option>
          {AGE_BUCKETS.map((b) => (
            <option key={b.key} value={b.key}>
              {b.label}
            </option>
          ))}
          <option value="unknown">neznana</option>
        </Select>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Trajanje (minute)</legend>
        <div className="flex items-center gap-2">
          <Input aria-label="Najmanj minut" inputMode="decimal" placeholder="od" value={filters.durMin ?? ''} onChange={(e) => set('durMin', numberOrNull(e.target.value))} />
          <span className="text-muted">–</span>
          <Input aria-label="Največ minut" inputMode="decimal" placeholder="do" value={filters.durMax ?? ''} onChange={(e) => set('durMax', numberOrNull(e.target.value))} />
        </div>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Ogledi</legend>
        <div className="flex items-center gap-2">
          <Input aria-label="Najmanj ogledov" inputMode="numeric" placeholder="od" value={filters.viewsMin ?? ''} onChange={(e) => set('viewsMin', numberOrNull(e.target.value))} />
          <span className="text-muted">–</span>
          <Input aria-label="Največ ogledov" inputMode="numeric" placeholder="do" value={filters.viewsMax ?? ''} onChange={(e) => set('viewsMax', numberOrNull(e.target.value))} />
        </div>
      </fieldset>
      <div className="space-y-1">
        <Label htmlFor="f-av">Dostopnost</Label>
        <Select id="f-av" value={filters.availability} onChange={(e) => set('availability', e.target.value as Filters['availability'])}>
          <option value="all">Vsi</option>
          <option value="available">Dostopni</option>
          <option value="unavailable">Nedostopni</option>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="f-note">Opomba</Label>
        <Select id="f-note" value={filters.note} onChange={(e) => set('note', e.target.value as Filters['note'])}>
          <option value="all">Vseeno</option>
          <option value="yes">Ima opombo</option>
          <option value="no">Brez opombe</option>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="f-prot">Zaščita</Label>
        <Select id="f-prot" value={filters.protection} onChange={(e) => set('protection', e.target.value as Filters['protection'])}>
          <option value="all">Vseeno</option>
          <option value="yes">Zaščiteni</option>
          <option value="no">Nezaščiteni</option>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="f-pres">Na seznamu</Label>
        <Select id="f-pres" value={filters.presence} onChange={(e) => set('presence', e.target.value as Filters['presence'])}>
          <option value="present">Samo prisotni</option>
          <option value="absent">Samo odstranjeni</option>
          <option value="all">Vsi</option>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="f-score">Ocena čiščenja vsaj</Label>
        <Input id="f-score" inputMode="numeric" placeholder="0–100" value={filters.scoreMin ?? ''} onChange={(e) => set('scoreMin', numberOrNull(e.target.value))} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="f-added">Dodan v mesecu</Label>
        <Input id="f-added" type="month" value={filters.added ?? ''} onChange={(e) => set('added', e.target.value || null)} />
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
        <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={filters.latest} onChange={(e) => set('latest', e.target.checked)} />
        Samo novi iz zadnjega uvoza
      </label>
      {showWatched ? (
        <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
          <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={filters.watched} onChange={(e) => set('watched', e.target.checked)} />
          Samo že ogledani (prag v Nastavitvah)
        </label>
      ) : null}
    </div>
  );
}

const AVATAR_TONES = ['bg-sky-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-violet-500', 'bg-teal-500', 'bg-orange-500', 'bg-indigo-500'];

/** Letter avatar with a stable colour per channel (the export has no channel pictures). */
export function ChannelAvatar({ label, channelKey, className }: { label: string; channelKey: string; className?: string }) {
  let h = 0;
  for (const ch of channelKey) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const letter = label.replace(/^@/, '').trim().charAt(0).toUpperCase() || '?';
  return (
    <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white', AVATAR_TONES[h % AVATAR_TONES.length], className)}>
      {letter}
    </span>
  );
}

const pickerItem =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm text-text data-[selected=true]:bg-accent-soft data-[selected=true]:text-accent';

/** Channel filter as its own button next to the search: a searchable list of channels, sorted by count. */
export function ChannelPicker({ value, onChange, videos, compact = false }: { value: string | null; onChange(v: string | null): void; videos: readonly VideoRow[]; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const channels = useMemo(() => channelOptions(videos), [videos]);
  const current = value ? channels.find((c) => c.key === value) : undefined;
  const label = current?.label ?? (value ? 'Kanal ni na seznamu' : null);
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
          aria-label={label ? `Kanal: ${label} (zamenjaj)` : 'Izberi kanal'}
          className={cn('min-w-0', label && 'rounded-r-none border-accent/60 bg-accent-soft text-accent hover:bg-accent-soft')}
        >
          {current ? <ChannelAvatar label={current.label} channelKey={current.key} className="size-5 text-[10px]" /> : <Tv className="size-4" aria-hidden />}
          {label ? <span className={cn('truncate', compact ? 'max-w-24' : 'max-w-48')}>{label}</span> : compact ? null : 'Kanal'}
        </Button>
        {label ? (
          <Button variant="secondary" size="icon" className="rounded-l-none border-l-0 border-accent/60 bg-accent-soft text-accent hover:bg-accent-soft" aria-label="Počisti kanal" onClick={() => onChange(null)}>
            <X className="size-4" aria-hidden />
          </Button>
        ) : null}
      </div>
      <Dialog open={open} onOpenChange={setOpen} title="Kanal" description={`${channels.length.toLocaleString('sl-SI')} kanalov na seznamu, razvrščeni po številu videov.`} sheet>
        <Command label="Kanali" className="-mx-2">
          <div className="relative mx-2 mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <Command.Input
              value={search}
              onValueChange={setSearch}
              autoFocus={!compact}
              placeholder="Išči kanal …"
              className="min-h-11 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-base outline-none focus:border-accent sm:text-sm"
            />
          </div>
          <Command.List className="max-h-[55dvh] overflow-y-auto px-2">
            <Command.Empty className="px-3 py-6 text-center text-sm text-muted">Ni takega kanala.</Command.Empty>
            {!search ? (
              <Command.Item value="__all" onSelect={() => pick(null)} className={pickerItem}>
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2">
                  <Tv className="size-4 text-muted" aria-hidden />
                </span>
                <span className="flex-1">Vsi kanali</span>
                {!value ? <Check className="size-4" aria-hidden /> : null}
              </Command.Item>
            ) : null}
            {channels.map((c) => (
              <Command.Item key={c.key} value={`${c.label} ${c.key}`} onSelect={() => pick(c.key)} className={pickerItem}>
                <ChannelAvatar label={c.label} channelKey={c.key} />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                <span className="tabular-nums text-xs text-muted">{c.count.toLocaleString('sl-SI')}</span>
                {value === c.key ? <Check className="size-4" aria-hidden /> : null}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </Dialog>
    </>
  );
}

/** A toggle or removable chip for quick filters (score, watched, group, month). */
export function FilterChip({ on, onClick, children, removable = false }: { on: boolean; onClick(): void; children: ReactNode; removable?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={removable ? undefined : on}
      onClick={onClick}
      className={cn('min-h-9 rounded-full border px-3 text-xs font-medium', on ? 'border-accent/60 bg-accent-soft text-accent' : 'border-border text-muted hover:text-text')}
    >
      {children}
      {removable ? <X className="ml-1 inline size-3" aria-hidden /> : null}
    </button>
  );
}

export function SortSelect({ value, onChange }: { value: Filters['sort']; onChange(v: Filters['sort']): void }) {
  return (
    <Select aria-label="Razvrsti" value={value} onChange={(e) => onChange(e.target.value as Filters['sort'])} className="w-auto">
      {SORT_KEYS.map((k) => (
        <option key={k} value={k}>
          {SORT_LABELS[k]}
        </option>
      ))}
    </Select>
  );
}

export function FilterBar({
  filters,
  onChange,
  videos,
  resultCount,
  counts,
  compact = false,
  showWatched = false,
  chips,
}: {
  filters: Filters;
  onChange(f: Filters): void;
  videos: readonly VideoRow[];
  resultCount: number;
  counts?: Record<Decision, number>;
  compact?: boolean;
  showWatched?: boolean;
  /** Extra quick filters next to the decision chips. */
  chips?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  // The channel and the topic have their own buttons next to the search, so they are not counted in "Filtri".
  const n = activeFilterCount({ ...filters, q: '', decisions: [], channel: null, topic: null });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className={cn('relative flex-1', compact ? 'min-w-28' : 'min-w-48')}>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input
            id="triage-search"
            type="search"
            aria-label="Iskanje po naslovu, kanalu, opombi, oznakah (/)"
            placeholder="Išči …  ( / )"
            value={filters.q}
            onChange={(e) => onChange({ ...filters, q: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
            }}
            className="pl-9"
          />
        </div>
        <ChannelPicker value={filters.channel} onChange={(channel) => onChange({ ...filters, channel })} videos={videos} compact={compact} />
        <TopicPicker value={filters.topic} onChange={(topic) => onChange({ ...filters, topic })} videos={videos} compact={compact} />
        <Button variant="secondary" onClick={() => setOpen(true)} aria-label={`Filtri${n ? ` (${n} vklopljenih)` : ''}`}>
          <SlidersHorizontal className="size-4" aria-hidden />
          {compact ? null : 'Filtri'}
          {n ? <span className="rounded-full bg-accent px-1.5 text-[11px] text-accent-fg">{n}</span> : null}
        </Button>
        <Button variant="secondary" onClick={() => setViewsOpen(true)} aria-label="Shranjeni pogledi">
          <Bookmark className="size-4" aria-hidden />
          {compact ? null : 'Pogledi'}
        </Button>
        {!compact ? <SortSelect value={filters.sort} onChange={(sort) => onChange({ ...filters, sort })} /> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <DecisionChips value={filters.decisions} onChange={(decisions) => onChange({ ...filters, decisions })} counts={counts} />
          {chips}
        </div>
        <p className="text-xs text-muted" aria-live="polite">
          {resultCount.toLocaleString('sl-SI')} najdenih
          {n || filters.q || filters.decisions.length ? (
            <button type="button" className="ml-2 underline" onClick={() => onChange({ ...DEFAULT_FILTERS, sort: filters.sort })}>
              počisti
            </button>
          ) : null}
        </p>
      </div>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Filtri"
        sheet
        footer={
          <>
            <Button variant="ghost" onClick={() => onChange({ ...DEFAULT_FILTERS, q: filters.q, decisions: filters.decisions, sort: filters.sort })}>
              Ponastavi
            </Button>
            <Button onClick={() => setOpen(false)}>Pokaži {resultCount.toLocaleString('sl-SI')}</Button>
          </>
        }
      >
        <div className="space-y-4">
          {compact ? (
            <div className="space-y-1">
              <Label>Razvrsti</Label>
              <SortSelect value={filters.sort} onChange={(sort) => onChange({ ...filters, sort })} />
            </div>
          ) : null}
          <AdvancedFilters filters={filters} onChange={onChange} videos={videos} showWatched={showWatched} />
        </div>
      </Dialog>
      <SavedViewsDialog open={viewsOpen} onOpenChange={setViewsOpen} filters={filters} onApply={(f) => onChange(f)} />
    </div>
  );
}

export function SavedViewsDialog({ open, onOpenChange, filters, onApply }: { open: boolean; onOpenChange(o: boolean): void; filters: Filters; onApply(f: Filters): void }) {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const views = useSavedViews();
  const [name, setName] = useState('');
  const [asDefault, setAsDefault] = useState(false);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['saved_views', session?.userId] });
  const onError = (e: unknown) => toast.error(describeError(e));

  const save = useMutation({
    mutationFn: async () => {
      const trimmed = name.trim();
      if (asDefault) for (const v of views.data ?? []) if (v.is_default) await backend.updateSavedView(v.id, { is_default: false });
      const existing = views.data?.find((v) => v.name === trimmed);
      if (existing) await backend.updateSavedView(existing.id, { filters, is_default: asDefault || existing.is_default });
      else await backend.insertSavedView({ name: trimmed, filters, is_default: asDefault });
    },
    onSuccess: () => {
      toast.success(`Pogled »${name.trim()}« shranjen.`);
      setName('');
      setAsDefault(false);
      void invalidate();
    },
    onError,
  });
  const makeDefault = useMutation({
    mutationFn: async (view: SavedView) => {
      for (const v of views.data ?? []) if (v.is_default) await backend.updateSavedView(v.id, { is_default: false });
      if (!view.is_default) await backend.updateSavedView(view.id, { is_default: true });
    },
    onSuccess: () => void invalidate(),
    onError,
  });
  const remove = useMutation({
    mutationFn: (view: SavedView) => backend.deleteSavedView(view.id),
    onSuccess: () => void invalidate(),
    onError,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Shranjeni pogledi" description="Pogled si zapomni filtre in razvrstitev. Privzeti se odpre, ko odpreš Triage brez filtrov." sheet>
      <ul className="space-y-1">
        {(views.data ?? []).map((v) => (
          <li key={v.id} className="flex items-center gap-1 rounded-lg border border-border p-1 pl-3">
            <button
              type="button"
              className="min-h-9 flex-1 truncate text-left text-sm font-medium"
              onClick={() => {
                onApply(normalizeFilters(v.filters));
                onOpenChange(false);
              }}
            >
              {v.name}
            </button>
            <Button variant="ghost" size="iconSm" aria-label={v.is_default ? `${v.name} je privzeti pogled (odstrani)` : `Nastavi ${v.name} kot privzeti`} aria-pressed={v.is_default} onClick={() => makeDefault.mutate(v)}>
              <Star className={cn('size-4', v.is_default && 'fill-current text-maybe')} aria-hidden />
            </Button>
            <Button variant="ghost" size="iconSm" aria-label={`Izbriši pogled ${v.name}`} onClick={() => remove.mutate(v)}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
        {views.data && !views.data.length ? <li className="text-sm text-muted">Ni shranjenih pogledov.</li> : null}
      </ul>
      <form
        className="mt-4 space-y-2 border-t border-border pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <Label htmlFor="view-name">Shrani trenutne filtre kot</Label>
        <div className="flex gap-2">
          <Input id="view-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Ime pogleda" />
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            Shrani
          </Button>
        </div>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={asDefault} onChange={(e) => setAsDefault(e.target.checked)} />
          Privzeti pogled
        </label>
      </form>
    </Dialog>
  );
}
