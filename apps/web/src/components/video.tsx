import { Check, CircleHelp, ExternalLink, Play, Shield, ShieldOff, Tag, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  ageInDays,
  channelLabel,
  DECISION_KEYS,
  DECISION_LABELS,
  embedUrl,
  formatAge,
  formatDuration,
  formatViews,
  normalizeTag,
  thumbnailUrl,
  videoUrl,
  type Decision,
  type VideoRow,
} from '@wlh/domain';
import { useData } from '@/lib/data';
import { today } from '@/lib/hotkeys';
import { cn } from '@/lib/utils';
import { Button, Kbd, Textarea } from './ui';
import { VideoInsights } from './VideoInsights';

export const DECISION_TONE: Record<Decision, { text: string; bg: string; border: string }> = {
  keep: { text: 'text-keep', bg: 'bg-keep/15', border: 'border-keep/50' },
  maybe: { text: 'text-maybe', bg: 'bg-maybe/15', border: 'border-maybe/50' },
  delete: { text: 'text-delete', bg: 'bg-delete/15', border: 'border-delete/50' },
  undecided: { text: 'text-undecided', bg: 'bg-surface-2', border: 'border-border' },
};

const DECISION_ICON: Record<Decision, typeof Check> = { keep: Check, maybe: CircleHelp, delete: Trash2, undecided: Undo2 };

/** Compact marker for narrow rows; nothing for undecided (most rows). */
export function DecisionIcon({ decision, className }: { decision: Decision; className?: string }) {
  if (decision === 'undecided') return null;
  const Icon = DECISION_ICON[decision];
  const tone = DECISION_TONE[decision];
  return (
    <span className={cn('inline-flex size-7 items-center justify-center rounded-full', tone.bg, tone.text, className)} role="img" aria-label={DECISION_LABELS[decision]}>
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

export function DecisionPill({ decision, className }: { decision: Decision; className?: string }) {
  const tone = DECISION_TONE[decision];
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium', tone.bg, tone.text, className)}>
      {DECISION_LABELS[decision]}
    </span>
  );
}

/** Removed/private videos have no thumbnail: leave the grey box instead of a broken image. */
const hideBroken = (e: { currentTarget: HTMLImageElement }) => {
  e.currentTarget.style.visibility = 'hidden';
};

export function VideoThumb({ video, className, children }: { video: Pick<VideoRow, 'video_id' | 'thumbnail_url' | 'duration_s'>; className?: string; children?: ReactNode }) {
  return (
    <div className={cn('relative shrink-0 overflow-hidden rounded-md bg-surface-2', className)}>
      <img src={thumbnailUrl(video)} alt="" loading="lazy" decoding="async" className="size-full object-cover" draggable={false} onError={hideBroken} />
      {video.duration_s !== null ? (
        <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[10px] font-medium tabular-nums text-white">{formatDuration(video.duration_s)}</span>
      ) : null}
      {children}
    </div>
  );
}

export function videoMetaLine(v: VideoRow): string {
  const parts = [formatAge(ageInDays(v.published_at_approx, today()))];
  if (v.view_count !== null) parts.push(`${formatViews(v.view_count)} ogledov`);
  if (v.is_unavailable) parts.push('nedostopen');
  return parts.join(' · ');
}

export function DecisionButtons({
  decision,
  onDecide,
  size = 'md',
  showKeys = false,
  className,
}: {
  decision: Decision;
  onDecide(d: Decision): void;
  size?: 'md' | 'lg';
  showKeys?: boolean;
  className?: string;
}) {
  const order: Decision[] = ['keep', 'maybe', 'delete', 'undecided'];
  return (
    <div role="group" aria-label="Odločitev" className={cn('grid grid-cols-4 gap-2', className)}>
      {order.map((d) => {
        const Icon = DECISION_ICON[d];
        const active = decision === d;
        return (
          <button
            key={d}
            type="button"
            aria-pressed={active}
            onClick={() => onDecide(d)}
            className={cn(
              'flex flex-col items-center justify-center gap-0.5 rounded-lg border text-xs font-medium transition-colors',
              size === 'lg' ? 'min-h-14' : 'min-h-11',
              active ? cn(DECISION_TONE[d].bg, DECISION_TONE[d].text, DECISION_TONE[d].border) : 'border-border text-muted hover:bg-surface-2 hover:text-text',
            )}
          >
            <Icon className="size-4" aria-hidden />
            <span>{d === 'undecided' ? 'Neodl.' : DECISION_LABELS[d]}</span>
            {showKeys ? <span className="sr-only">(tipka {DECISION_KEYS[d]})</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Player loads only on click (youtube-nocookie, nothing is contacted before that). */
export function Player({ video, autoLoad = false }: { video: VideoRow; autoLoad?: boolean }) {
  const [loaded, setLoaded] = useState(autoLoad);
  const [prevId, setPrevId] = useState(video.video_id);
  if (prevId !== video.video_id) {
    setPrevId(video.video_id);
    setLoaded(autoLoad);
  }
  // Key "p" (handled by the page) toggles the player of the active video.
  useEffect(() => {
    const onPlay = () => setLoaded((l) => !l);
    window.addEventListener('wlh:play', onPlay);
    return () => window.removeEventListener('wlh:play', onPlay);
  }, []);
  if (loaded) {
    return (
      <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
        <iframe
          src={embedUrl(video.video_id)}
          title={`Predvajalnik: ${video.title}`}
          className="size-full"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setLoaded(true)}
      className="group relative block aspect-video w-full overflow-hidden rounded-lg bg-surface-2"
      aria-label={`Predvajaj »${video.title || video.video_id}« (p)`}
    >
      <img src={thumbnailUrl(video)} alt="" className="size-full object-cover" onError={hideBroken} />
      <span className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/35">
        <span className="flex size-14 items-center justify-center rounded-full bg-black/70 text-white">
          <Play className="size-6" aria-hidden />
        </span>
      </span>
    </button>
  );
}

export function TagEditor({ video }: { video: VideoRow }) {
  const { decide } = useData();
  const [draft, setDraft] = useState('');
  const add = () => {
    const t = normalizeTag(draft);
    if (!t) return;
    decide([video.video_id], { add_tags: [t] });
    setDraft('');
  };
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {video.tags.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-accent-soft py-0.5 pl-2 pr-1 text-xs text-accent">
            {t}
            <button type="button" className="rounded-full p-0.5 hover:bg-accent/20" aria-label={`Odstrani oznako ${t}`} onClick={() => decide([video.video_id], { remove_tags: [t] })}>
              <X className="size-3" aria-hidden />
            </button>
          </span>
        ))}
        {!video.tags.length ? <span className="text-xs text-muted">Brez oznak</span> : null}
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label className="sr-only" htmlFor={`tag-${video.video_id}`}>
          Nova oznaka
        </label>
        <input
          id={`tag-${video.video_id}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Nova oznaka"
          maxLength={50}
          className="min-h-9 flex-1 rounded-lg border border-border bg-surface px-3 text-base sm:text-sm"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={!draft.trim()}>
          <Tag className="size-3.5" aria-hidden /> Dodaj
        </Button>
      </form>
    </div>
  );
}

export function NoteEditor({ video }: { video: VideoRow }) {
  const { decide } = useData();
  const [draft, setDraft] = useState(video.note);
  const [prev, setPrev] = useState({ id: video.video_id, note: video.note });
  if (prev.id !== video.video_id || prev.note !== video.note) {
    setPrev({ id: video.video_id, note: video.note });
    setDraft(video.note);
  }
  const dirty = draft !== video.note;
  const save = () => {
    if (dirty) decide([video.video_id], { note: draft }, { label: 'Opomba shranjena' });
  };
  return (
    <div>
      <label htmlFor={`note-${video.video_id}`} className="sr-only">
        Opomba
      </label>
      <Textarea
        id={`note-${video.video_id}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
          if (e.key === 'Escape') {
            setDraft(video.note);
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        maxLength={10_000}
        placeholder="Opomba (shrani se ob izhodu iz polja ali s Ctrl+Enter)"
        className="min-h-20"
      />
      {dirty ? <p className="mt-1 text-xs text-muted">Neshranjeno</p> : null}
    </div>
  );
}

export function VideoDetail({ video, onDecide }: { video: VideoRow; onDecide?(d: Decision): void }) {
  const { decide } = useData();
  const decideOne = onDecide ?? ((d: Decision) => decide([video.video_id], { decision: d }));
  return (
    <div className="space-y-4">
      <Player video={video} />
      <div>
        <h2 className="text-base font-semibold leading-snug">{video.title || <span className="text-muted">(brez naslova)</span>}</h2>
        <p className="mt-1 text-sm text-muted">
          {channelLabel(video)}
          {video.channel_handle && video.channel_name ? <span> · {video.channel_handle}</span> : null}
        </p>
        <p className="mt-1 text-xs text-muted">
          {formatDuration(video.duration_s)} · {videoMetaLine(video)}
          {video.published_text ? <span title="Besedilo iz exporta"> · »{video.published_text}«</span> : null}
        </p>
        {!video.present ? <p className="mt-2 text-xs font-medium text-danger">Ni več na seznamu Watch Later{video.archived_at ? ' (izbrisan s čiščenjem)' : ''}.</p> : null}
        {video.badges.length ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {video.badges.map((b) => (
              <span key={b} className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">
                {b}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <DecisionButtons decision={video.decision} onDecide={decideOne} showKeys />
      <VideoInsights video={video} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant={video.protected ? 'primary' : 'secondary'}
          size="sm"
          aria-pressed={video.protected}
          onClick={() => decide([video.video_id], { protected: !video.protected })}
        >
          {video.protected ? <Shield className="size-3.5" aria-hidden /> : <ShieldOff className="size-3.5" aria-hidden />}
          {video.protected ? 'Zaščiten' : 'Zaščiti'}
        </Button>
        <Button asChild variant="secondary" size="sm">
          <a href={videoUrl(video.video_id)} target="_blank" rel="noreferrer noopener">
            <ExternalLink className="size-3.5" aria-hidden /> YouTube
          </a>
        </Button>
      </div>
      <section aria-label="Oznake">
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Oznake</h3>
        <TagEditor video={video} />
      </section>
      <section aria-label="Opomba">
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Opomba</h3>
        <NoteEditor video={video} />
      </section>
      <p className="text-[11px] text-muted">
        Bližnjice: <Kbd>1</Kbd> obdrži <Kbd>2</Kbd> mogoče <Kbd>3</Kbd> izbriši <Kbd>0</Kbd> neodločeno <Kbd>p</Kbd> predvajaj <Kbd>z</Kbd> razveljavi <Kbd>?</Kbd> vse
      </p>
    </div>
  );
}
