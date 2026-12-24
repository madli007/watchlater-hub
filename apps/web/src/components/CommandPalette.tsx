import { Command, defaultFilter } from 'cmdk';
import { Bookmark, CircleHelp, LogOut, Monitor, Moon, Shapes, Sun, Trash2, Tv, Video } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { channelKey, channelLabel, DECISION_LABELS, filtersToParams, foldText, normalizeFilters, videoCount, type Decision, type VideoRow } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { useData } from '@/lib/data';
import { useTopics } from '@/lib/insights';
import { NAV_ITEMS } from '@/nav';
import { useTheme } from '@/theme';
import { useSavedViews } from './filters';
import { MiniVideoList } from './insights-ui';
import { Button, Dialog } from './ui';

const itemClass =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm text-text data-[selected=true]:bg-accent-soft data-[selected=true]:text-accent';
const groupClass = 'text-xs text-muted [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2';

/**
 * Results computed here (videos, channels, topics) always match: cmdk must not filter them out again.
 * Not done with `keywords`, because cmdk keeps the ones an item had when it was first shown.
 */
const HIT = 'hit:';
const paletteFilter: typeof defaultFilter = (value, search, keywords) => (value.startsWith(HIT) ? 1 : defaultFilter(value, search, keywords));

const MAX_VIDEOS = 8;
const MAX_CHANNELS = 5;

/** A channel or a topic, with "everything from it → maybe/delete". */
type BulkHit = { kind: 'kanal' | 'tematika'; to: string; key: string; label: string; videos: VideoRow[]; undecided: VideoRow[] };
const FROM: Record<BulkHit['kind'], string> = { kanal: 'od kanala', tematika: 'od tematike' };
type BulkAction = { hit: BulkHit; decision: Decision };

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const navigate = useNavigate();
  const { signOut } = useAuth();
  const { setPreference } = useTheme();
  const { videos, decide } = useData();
  const { topics, assignment } = useTopics();
  const views = useSavedViews();
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<BulkAction | null>(null);
  const query = useDeferredValue(search);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  // Videos and channels matching the search (title, channel, note, tags; accents ignored).
  const hits = useMemo(() => {
    const terms = foldText(query).split(/\s+/).filter(Boolean);
    if (!open || !terms.length || terms.join('').length < 2) return { videos: [] as VideoRow[], channels: [] as BulkHit[], topics: [] as BulkHit[] };
    const found: VideoRow[] = [];
    const channels = new Map<string, BulkHit>();
    for (const v of videos) {
      if (!v.present) continue;
      const label = channelLabel(v);
      const ch = foldText(`${label} ${v.channel_handle ?? ''}`);
      if (terms.every((t) => ch.includes(t))) {
        const key = channelKey(v);
        let hit = channels.get(key);
        if (!hit) channels.set(key, (hit = { kind: 'kanal', to: `/triage?ch=${encodeURIComponent(key)}`, key, label, videos: [], undecided: [] }));
        hit.videos.push(v);
        if (v.decision === 'undecided') hit.undecided.push(v);
      }
      if (found.length < MAX_VIDEOS) {
        const hay = foldText(`${v.title} ${label} ${v.note} ${v.tags.join(' ')} ${v.rule_tags.join(' ')}`);
        if (terms.every((t) => hay.includes(t))) found.push(v);
      }
    }
    const topicHits = topics.filter((t) => terms.every((x) => foldText(t.name).includes(x))).slice(0, MAX_CHANNELS);
    const inTopics = topicHits.map((t): BulkHit => {
      const members = new Set(assignment.byTopic.get(t.id));
      const list = videos.filter((v) => v.present && members.has(v.video_id));
      return { kind: 'tematika', to: `/triage?topic=${t.id}`, key: t.id, label: t.name, videos: list, undecided: list.filter((v) => v.decision === 'undecided') };
    });
    return { videos: found, topics: inTopics, channels: [...channels.values()].sort((a, b) => b.videos.length - a.videos.length).slice(0, MAX_CHANNELS) };
  }, [open, query, videos, topics, assignment]);

  const run = (fn: () => void) => {
    onOpenChange(false);
    setSearch('');
    fn();
  };
  const bulkItem = (c: BulkHit) => (
    <div key={c.key}>
      <Command.Item value={`${HIT}${c.kind} ${c.key}`} onSelect={() => run(() => navigate(c.to))} className={itemClass}>
        {c.kind === 'kanal' ? <Tv className="size-4 shrink-0" aria-hidden /> : <Shapes className="size-4 shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">{c.label}</span>
        <span className="text-xs tabular-nums text-muted">{c.videos.length}</span>
      </Command.Item>
      {c.undecided.length ? (
        <>
          <Command.Item value={`${HIT}${c.kind} ${c.key} mogoce`} onSelect={() => run(() => setAction({ hit: c, decision: 'maybe' }))} className={itemClass}>
            <CircleHelp className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              Vse {FROM[c.kind]} {c.label} → {DECISION_LABELS.maybe.toLowerCase()}
            </span>
            <span className="text-xs tabular-nums text-muted">{c.undecided.length}</span>
          </Command.Item>
          <Command.Item value={`${HIT}${c.kind} ${c.key} izbrisi`} onSelect={() => run(() => setAction({ hit: c, decision: 'delete' }))} className={itemClass}>
            <Trash2 className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              Vse {FROM[c.kind]} {c.label} → {DECISION_LABELS.delete.toLowerCase()}
            </span>
            <span className="text-xs tabular-nums text-muted">{c.undecided.length}</span>
          </Command.Item>
        </>
      ) : null}
    </div>
  );

  return (
    <>
      <Command.Dialog
        open={open}
        onOpenChange={onOpenChange}
        label="Ukazna paleta"
        filter={paletteFilter}
        overlayClassName="fixed inset-0 z-40 bg-black/40"
        contentClassName="fixed left-1/2 top-[12vh] z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
      >
        <Command.Input
          value={search}
          onValueChange={setSearch}
          placeholder="Išči videe, kanale, tematike, poglede ali ukaz …"
          className="min-h-12 w-full border-b border-border bg-transparent px-4 text-base outline-none placeholder:text-muted"
        />
        <Command.List className="max-h-[60vh] overflow-y-auto p-2">
          <Command.Empty className="px-3 py-6 text-center text-sm text-muted">Ni zadetkov.</Command.Empty>
          {hits.videos.length ? (
            <Command.Group heading="Videi" className={groupClass}>
              {hits.videos.map((v) => (
                <Command.Item key={v.video_id} value={`${HIT}video ${v.video_id}`} onSelect={() => run(() => navigate(`/triage?q=${v.video_id}&pres=all`))} className={itemClass}>
                  <Video className="size-4 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{v.title || v.video_id}</span>
                  <span className="max-w-32 shrink-0 truncate text-xs text-muted">{channelLabel(v)}</span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
          {hits.topics.length ? (
            <Command.Group heading="Tematike" className={groupClass}>
              {hits.topics.map(bulkItem)}
            </Command.Group>
          ) : null}
          {hits.channels.length ? (
            <Command.Group heading="Kanali" className={groupClass}>
              {hits.channels.map(bulkItem)}
            </Command.Group>
          ) : null}
          <Command.Group heading="Strani" className={groupClass}>
            {NAV_ITEMS.map((item) => (
              <Command.Item key={item.to} value={`${item.label} ${item.keywords}`} onSelect={() => run(() => navigate(item.to))} className={itemClass}>
                <item.icon className="size-4" aria-hidden />
                {item.label}
              </Command.Item>
            ))}
          </Command.Group>
          {views.data?.length ? (
            <Command.Group heading="Shranjeni pogledi" className={groupClass}>
              {views.data.map((v) => (
                <Command.Item key={v.id} value={`pogled ${v.name}`} onSelect={() => run(() => navigate(`/triage?${filtersToParams(normalizeFilters(v.filters)).toString()}`))} className={itemClass}>
                  <Bookmark className="size-4" aria-hidden />
                  {v.name}
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
          <Command.Group heading="Tema" className={groupClass}>
            <Command.Item value="tema sistemska" onSelect={() => run(() => setPreference('system'))} className={itemClass}>
              <Monitor className="size-4" aria-hidden /> Tema: po sistemu
            </Command.Item>
            <Command.Item value="tema svetla" onSelect={() => run(() => setPreference('light'))} className={itemClass}>
              <Sun className="size-4" aria-hidden /> Tema: svetla
            </Command.Item>
            <Command.Item value="tema temna" onSelect={() => run(() => setPreference('dark'))} className={itemClass}>
              <Moon className="size-4" aria-hidden /> Tema: temna
            </Command.Item>
          </Command.Group>
          <Command.Group heading="Račun" className={groupClass}>
            <Command.Item value="odjava logout" onSelect={() => run(() => void signOut('local'))} className={itemClass}>
              <LogOut className="size-4" aria-hidden /> Odjava
            </Command.Item>
          </Command.Group>
        </Command.List>
      </Command.Dialog>

      <Dialog
        open={!!action}
        onOpenChange={(o) => !o && setAction(null)}
        title={action ? `Vse ${FROM[action.hit.kind]} ${action.hit.label} → ${DECISION_LABELS[action.decision].toLowerCase()}?` : ''}
        description="Samo neodločeni videi; odločenih in zaščitenih ne spremenim. Dejanje lahko razveljaviš."
        footer={
          <>
            <Button variant="secondary" onClick={() => setAction(null)}>
              Prekliči
            </Button>
            <Button
              variant={action?.decision === 'delete' ? 'dangerSolid' : 'primary'}
              autoFocus
              onClick={() => {
                if (!action) return;
                const ids = action.hit.undecided.filter((v) => !v.protected).map((v) => v.video_id);
                decide(ids, { decision: action.decision }, { label: `${action.hit.label}: ${videoCount(ids.length)} → ${DECISION_LABELS[action.decision].toLowerCase()}` });
                setAction(null);
              }}
            >
              Potrdi ({videoCount(action?.hit.undecided.filter((v) => !v.protected).length ?? 0)})
            </Button>
          </>
        }
      >
        {action ? <MiniVideoList videos={action.hit.undecided.filter((v) => !v.protected)} limit={30} className="max-h-80 overflow-y-auto" /> : null}
      </Dialog>
    </>
  );
}
