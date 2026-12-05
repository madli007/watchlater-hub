import { Download, Inbox, Play, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { channelOptions, compareVideos, DEFAULT_FILTERS, filterVideos, isFromLatestImport, normalizeFilters, type VideoRow } from '@wlh/domain';
import { CardTriage, emptyStats, loadCardSession, saveCardSession, type CardSession } from '@/components/CardTriage';
import { useSavedViews } from '@/components/filters';
import { Button, Card, EmptyState, Label, PageHeader, Select, Spinner, Stat, formatDateTime } from '@/components/ui';
import { useData, useOverview } from '@/lib/data';
import { today } from '@/lib/hotkeys';

const STORAGE = 'inbox';

type Source = 'new' | 'oldest' | 'channel' | 'view';

export function InboxPage() {
  const overview = useOverview();
  const { videos, loading, latestImportId } = useData();
  const views = useSavedViews();
  const [session, setSessionState] = useState<CardSession | null>(() => loadCardSession(STORAGE));
  const [source, setSource] = useState<Source>('new');
  const [channel, setChannel] = useState('');
  const [viewId, setViewId] = useState('');

  const setSession = (s: CardSession | null) => {
    saveCardSession(STORAGE, s);
    setSessionState(s);
  };

  const undecided = useMemo(() => videos.filter((v) => v.present && v.decision === 'undecided'), [videos]);
  const fresh = useMemo(() => undecided.filter((v) => isFromLatestImport(v, latestImportId)).sort(compareVideos('playlist')), [undecided, latestImportId]);
  const channels = useMemo(() => channelOptions(undecided), [undecided]);

  function idsFor(src: Source): { ids: string[]; label: string } {
    const list = (rows: VideoRow[]) => rows.map((v) => v.video_id);
    if (src === 'new') return { ids: list(fresh), label: 'Novo iz zadnjega uvoza' };
    if (src === 'oldest') return { ids: list([...undecided].sort(compareVideos('oldest'))), label: 'Najstarejši neodločeni' };
    if (src === 'channel') {
      const c = channels.find((x) => x.key === channel);
      return { ids: list(filterVideos(undecided, { ...DEFAULT_FILTERS, channel }, { today: today(), latestImportId })), label: `Kanal: ${c?.label ?? channel}` };
    }
    const view = views.data?.find((v) => v.id === viewId);
    const f = normalizeFilters(view?.filters);
    return { ids: list(filterVideos(videos, f, { today: today(), latestImportId })), label: `Pogled: ${view?.name ?? ''}` };
  }

  const start = (src: Source) => {
    const { ids, label } = idsFor(src);
    setSession({ source: src, label, ids, index: 0, stats: emptyStats(), startedAt: new Date().toISOString() });
  };

  if (session) {
    return (
      <>
        <PageHeader
          title="Novo"
          actions={
            <Button variant="secondary" size="sm" onClick={() => setSession(null)}>
              Končaj sejo
            </Button>
          }
        />
        <CardTriage session={session} onChange={setSession} onExit={() => setSession(null)} />
      </>
    );
  }

  const ov = overview.data;
  const preview = idsFor(source);
  const canStart = preview.ids.length > 0 && (source !== 'channel' || channel) && (source !== 'view' || viewId);

  return (
    <>
      <PageHeader title="Novo" description="Odločanje en video naenkrat: novi iz zadnjega uvoza, najstarejši, kanal ali shranjen pogled." />
      {overview.isPending || loading ? <Spinner /> : null}
      {overview.isError ? (
        <Card role="alert" className="p-4 text-sm text-danger">
          Podatkov ni bilo mogoče naložiti. Preveri povezavo in osveži stran.
        </Card>
      ) : null}
      {ov?.script_import ? (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-accent/50 p-4" data-testid="script-import-banner">
          <div>
            <p className="font-semibold">Nov uvoz iz skripte čaka na pregled</p>
            <p className="text-sm text-muted">
              Export {formatDateTime(ov.script_import.exported_at)} · {ov.script_import.item_count.toLocaleString('sl-SI')} videov
            </p>
          </div>
          <Button asChild>
            <Link to="/uvoz">Preglej uvoz</Link>
          </Button>
        </Card>
      ) : null}
      {ov && ov.script_reports > 0 ? (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="font-semibold">Skripta je poslala poročilo o brisanju</p>
          <Button asChild variant="secondary">
            <Link to="/ciscenje">Na čiščenje</Link>
          </Button>
        </Card>
      ) : null}
      {ov && !loading ? (
        ov.videos_present === 0 ? (
          <EmptyState
            icon={<Inbox className="size-6" />}
            title="Še ni nobenega videa"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button asChild>
                  <Link to="/nastavitve">
                    <Download className="size-4" aria-hidden /> Namesti skripto
                  </Link>
                </Button>
                <Button asChild variant="secondary">
                  <Link to="/uvoz">
                    <Upload className="size-4" aria-hidden /> Uvoz datoteke
                  </Link>
                </Button>
              </div>
            }
          >
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-left" data-testid="onboarding">
              <li>
                <span className="font-medium text-text">Namesti skripto</span> in vanjo vpiši žeton (Nastavitve → Skripta).
              </li>
              <li>
                <span className="font-medium text-text">Pošlji export:</span> na YouTubu odpri Poznejši ogled in v plošči skripte klikni »Naloži seznam« in »Pošlji v hub«, nato ga tu preglej in potrdi.
              </li>
              <li>
                <span className="font-medium text-text">Začni triage:</span> obdrži, mogoče, izbriši.
              </li>
            </ol>
          </EmptyState>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Novi neodločeni" value={fresh.length} tone="text-accent" />
              <Stat label="Vsi neodločeni" value={undecided.length} tone="text-undecided" />
              <Stat label="Na seznamu" value={ov.videos_present} />
              <Stat label="Za brisanje" value={ov.marked_delete} tone="text-delete" />
            </div>

            {fresh.length === 0 && source === 'new' ? (
              <Card className="p-5 text-sm">
                <p className="font-semibold">Vse novo je pregledano.</p>
                <p className="mt-1 text-muted">Izberi drug vir spodaj ali uvozi nov export.</p>
              </Card>
            ) : null}

            <Card className="space-y-4 p-5">
              <h2 className="font-semibold">Začni sejo</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="inbox-source">Vir</Label>
                  <Select id="inbox-source" value={source} onChange={(e) => setSource(e.target.value as Source)}>
                    <option value="new">Novo iz zadnjega uvoza ({fresh.length})</option>
                    <option value="oldest">Najstarejši neodločeni ({undecided.length})</option>
                    <option value="channel">Kanal …</option>
                    <option value="view">Shranjen pogled …</option>
                  </Select>
                </div>
                {source === 'channel' ? (
                  <div className="space-y-1">
                    <Label htmlFor="inbox-channel">Kanal (neodločeni)</Label>
                    <Select id="inbox-channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
                      <option value="">Izberi …</option>
                      {channels.map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.label} ({c.count})
                        </option>
                      ))}
                    </Select>
                  </div>
                ) : null}
                {source === 'view' ? (
                  <div className="space-y-1">
                    <Label htmlFor="inbox-view">Pogled</Label>
                    <Select id="inbox-view" value={viewId} onChange={(e) => setViewId(e.target.value)}>
                      <option value="">Izberi …</option>
                      {(views.data ?? []).map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                ) : null}
              </div>
              <Button onClick={() => start(source)} disabled={!canStart}>
                <Play className="size-4" aria-hidden /> Začni ({preview.ids.length.toLocaleString('sl-SI')})
              </Button>
            </Card>
          </div>
        )
      ) : null}
    </>
  );
}
