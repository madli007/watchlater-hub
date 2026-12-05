import { ArrowLeft, Check, ChevronRight, CircleHelp, ExternalLink, PartyPopper, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type TouchEvent } from 'react';
import { channelLabel, DECISION_LABELS, formatDuration, videoUrl, type Decision } from '@wlh/domain';
import { useData } from '@/lib/data';
import { useHotkeys } from '@/lib/hotkeys';
import { cn } from '@/lib/utils';
import { Button, Card, Kbd } from './ui';
import { DecisionPill, NoteEditor, Player, TagEditor, VideoThumb, videoMetaLine } from './video';

export type CardStats = Record<Decision | 'skipped', number>;
export type CardSession = { source: string; label: string; ids: string[]; index: number; stats: CardStats; startedAt: string };


export const emptyStats = (): CardStats => ({ keep: 0, maybe: 0, delete: 0, undecided: 0, skipped: 0 });

/** The session survives a trip to the YouTube app and a reload (sessionStorage). */
export function loadCardSession(key: string): CardSession | null {
  try {
    const raw = sessionStorage.getItem('wlh-card-' + key);
    return raw ? (JSON.parse(raw) as CardSession) : null;
  } catch {
    return null;
  }
}
export function saveCardSession(key: string, s: CardSession | null) {
  if (s) sessionStorage.setItem('wlh-card-' + key, JSON.stringify(s));
  else sessionStorage.removeItem('wlh-card-' + key);
}

const SWIPE = 90;
const EDGE = 24; // leave the system back gesture alone

export function CardTriage({ session, onChange, onExit }: { session: CardSession; onChange(s: CardSession): void; onExit?(): void }) {
  const { byId, decide, queue, undo } = useData();
  const id = session.ids[session.index];
  const video = id ? byId.get(id) : undefined;
  const [drag, setDrag] = useState<{ dx: number; dy: number; mode: 'h' | 'v' | null } | null>(null);
  const [fly, setFly] = useState<'left' | 'right' | 'up' | null>(null);
  const start = useRef<{ x: number; y: number; scrollY: number; edge: boolean } | null>(null);

  const go = useCallback(
    (delta: number, stat?: keyof CardStats) => {
      const next = { ...session, index: Math.max(0, Math.min(session.ids.length, session.index + delta)), stats: { ...session.stats } };
      if (stat) next.stats[stat]++;
      onChange(next);
    },
    [session, onChange],
  );

  const choose = useCallback(
    (d: Decision) => {
      if (!video) return;
      decide([video.video_id], { decision: d }, { label: `${DECISION_LABELS[d]}: ${video.title.slice(0, 60) || video.video_id}` });
      setFly(d === 'keep' ? 'right' : d === 'delete' ? 'left' : d === 'maybe' ? 'up' : null);
      window.setTimeout(() => {
        setFly(null);
        go(1, d);
      }, 160);
    },
    [video, decide, go],
  );

  useHotkeys({
    '1': () => choose('keep'),
    '2': () => choose('maybe'),
    '3': () => choose('delete'),
    '0': () => choose('undecided'),
    j: () => go(1, 'skipped'),
    ArrowRight: () => go(1, 'skipped'),
    k: () => go(-1),
    ArrowLeft: () => go(-1),
    p: () => window.dispatchEvent(new Event('wlh:play')),
    z: () => {
      const last = queue.lastUndoable();
      if (!last) return;
      undo(last.id, last.label);
      // Back to the card that was just undone, so it can be decided again.
      const ids = [...last.before.keys()];
      const i = ids.length === 1 ? session.ids.indexOf(ids[0]!) : -1;
      if (i >= 0) onChange({ ...session, index: i });
    },
  });

  // Skip ids that no longer exist (e.g. restored backup).
  useEffect(() => {
    if (id && !byId.size) return;
    if (id && !byId.has(id)) go(1);
  }, [id, byId, go]);

  const onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0]!;
    const edge = t.clientX < EDGE || t.clientX > window.innerWidth - EDGE;
    start.current = { x: t.clientX, y: t.clientY, scrollY: window.scrollY, edge };
    setDrag({ dx: 0, dy: 0, mode: null });
  };
  const onTouchMove = (e: TouchEvent) => {
    const s = start.current;
    if (!s || s.edge) return;
    const t = e.touches[0]!;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    setDrag((d) => {
      const mode = d?.mode ?? (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) ? 'h' : Math.abs(dy) > 12 ? 'v' : null);
      return { dx, dy, mode };
    });
  };
  const onTouchEnd = () => {
    const s = start.current;
    const d = drag;
    start.current = null;
    setDrag(null);
    if (!s || s.edge || !d) return;
    if (d.mode === 'h' && Math.abs(d.dx) > SWIPE) choose(d.dx > 0 ? 'keep' : 'delete');
    // Swipe up only counts when the page itself did not scroll (vertical scrolling stays native).
    else if (d.mode === 'v' && d.dy < -SWIPE && Math.abs(d.dx) < 50 && Math.abs(window.scrollY - s.scrollY) < 4) choose('maybe');
  };

  if (session.index >= session.ids.length || !id) {
    return <SessionSummary session={session} onExit={onExit} onBack={() => go(-1)} />;
  }
  if (!video) return null;

  const dx = drag?.mode === 'h' ? drag.dx : 0;
  const dy = drag?.mode === 'v' && drag.dy < 0 ? drag.dy : 0;
  const hint = dx > 40 ? 'keep' : dx < -40 ? 'delete' : dy < -40 ? 'maybe' : null;
  const flyTransform = fly === 'right' ? 'translateX(120%) rotate(8deg)' : fly === 'left' ? 'translateX(-120%) rotate(-8deg)' : fly === 'up' ? 'translateY(-60%)' : null;

  return (
    <div className="mx-auto max-w-xl">
      <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted">
        <span className="truncate">{session.label}</span>
        <span className="tabular-nums" aria-live="polite">
          {session.index + 1} / {session.ids.length}
        </span>
      </div>
      <div className="mb-3 h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        <div className="h-full bg-accent transition-[width]" style={{ width: `${(session.index / session.ids.length) * 100}%` }} />
      </div>

      <Card
        className={cn('relative touch-pan-y overflow-hidden p-3 select-none', !drag && 'transition-transform duration-150')}
        style={{ transform: flyTransform ?? `translate(${dx}px, ${dy / 3}px) rotate(${dx / 30}deg)`, opacity: fly ? 0 : 1 }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => {
          start.current = null;
          setDrag(null);
        }}
        aria-roledescription="kartica videa"
        aria-label={video.title}
      >
        {hint ? (
          <div
            className={cn(
              'pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-2xl font-bold',
              hint === 'keep' ? 'bg-keep/20 text-keep' : hint === 'delete' ? 'bg-delete/20 text-delete' : 'bg-maybe/20 text-maybe',
            )}
            aria-hidden
          >
            {DECISION_LABELS[hint]}
          </div>
        ) : null}
        <a href={videoUrl(video.video_id)} target="_blank" rel="noreferrer noopener" className="block md:hidden" aria-label={`Odpri na YouTubu: ${video.title}`}>
          <VideoThumb video={video} className="aspect-video w-full" />
        </a>
        <div className="hidden md:block">
          <Player video={video} />
        </div>
        <div className="mt-3">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-base font-semibold leading-snug">{video.title || '(brez naslova)'}</h2>
            {video.decision !== 'undecided' ? <DecisionPill decision={video.decision} /> : null}
          </div>
          <p className="mt-1 text-sm text-muted">{channelLabel(video)}</p>
          <p className="mt-0.5 text-xs text-muted">
            {formatDuration(video.duration_s)} · {videoMetaLine(video)}
          </p>
          {video.tags.length ? <p className="mt-1 text-xs text-accent">{video.tags.join(' · ')}</p> : null}
          {video.note ? <p className="mt-1 line-clamp-3 text-xs text-muted">{video.note}</p> : null}
        </div>
      </Card>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <Button variant="danger" className="min-h-14 flex-col gap-0.5" onClick={() => choose('delete')}>
          <Trash2 className="size-5" aria-hidden /> Izbriši
        </Button>
        <Button variant="secondary" className="min-h-14 flex-col gap-0.5 text-maybe" onClick={() => choose('maybe')}>
          <CircleHelp className="size-5" aria-hidden /> Mogoče
        </Button>
        <Button variant="secondary" className="min-h-14 flex-col gap-0.5 border-keep/50 text-keep" onClick={() => choose('keep')}>
          <Check className="size-5" aria-hidden /> Obdrži
        </Button>
      </div>
      <div className="mt-2 flex justify-between gap-2">
        <Button variant="ghost" onClick={() => go(-1)} disabled={session.index === 0}>
          <ArrowLeft className="size-4" aria-hidden /> Nazaj
        </Button>
        <Button asChild variant="ghost" className="md:hidden">
          <a href={videoUrl(video.video_id)} target="_blank" rel="noreferrer noopener">
            <ExternalLink className="size-4" aria-hidden /> YouTube
          </a>
        </Button>
        <Button variant="ghost" onClick={() => go(1, 'skipped')}>
          Preskoči <ChevronRight className="size-4" aria-hidden />
        </Button>
      </div>
      <details className="mt-4 rounded-lg border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">Oznake in opomba</summary>
        <div className="mt-3 space-y-3">
          <TagEditor video={video} />
          <NoteEditor video={video} />
        </div>
      </details>
      <p className="mt-4 hidden text-center text-[11px] text-muted md:block">
        <Kbd>1</Kbd> obdrži · <Kbd>2</Kbd> mogoče · <Kbd>3</Kbd> izbriši · <Kbd>j</Kbd> preskoči · <Kbd>k</Kbd> nazaj · <Kbd>p</Kbd> predvajaj · <Kbd>z</Kbd> razveljavi
      </p>
      <p className="mt-4 text-center text-[11px] text-muted md:hidden">Poteg desno: obdrži · levo: izbriši · gor: mogoče</p>
    </div>
  );
}

export function SessionSummary({ session, onExit, onBack }: { session: CardSession; onExit?(): void; onBack?(): void }) {
  const s = session.stats;
  const decided = s.keep + s.maybe + s.delete + s.undecided;
  return (
    <Card className="mx-auto max-w-xl p-6 text-center">
      <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden>
        <PartyPopper className="size-6" />
      </div>
      <h2 className="text-lg font-semibold">Seja končana</h2>
      <p className="mt-1 text-sm text-muted">
        {session.label}: pregledanih {session.ids.length.toLocaleString('sl-SI')}, odločenih {decided.toLocaleString('sl-SI')}.
      </p>
      <dl className="mt-4 grid grid-cols-4 gap-2 text-sm">
        {(
          [
            ['Obdrži', s.keep, 'text-keep'],
            ['Mogoče', s.maybe, 'text-maybe'],
            ['Izbriši', s.delete, 'text-delete'],
            ['Preskočeno', s.skipped, 'text-muted'],
          ] as const
        ).map(([label, n, tone]) => (
          <div key={label} className="rounded-lg bg-surface-2 p-2">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className={cn('text-xl font-semibold tabular-nums', tone)}>{n}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {onBack && session.ids.length ? (
          <Button variant="secondary" onClick={onBack}>
            <ArrowLeft className="size-4" aria-hidden /> Zadnji video
          </Button>
        ) : null}
        {onExit ? <Button onClick={onExit}>Nova seja</Button> : null}
      </div>
    </Card>
  );
}
