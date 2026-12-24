import { Download, Inbox, Play, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { channelOptions, compareVideos, DEFAULT_FILTERS, filterVideos, isFromLatestImport, normalizeFilters, pendingItems, ruleMatches, sortRules, tagOptions, topicStats, type VideoRow } from '@wlh/domain';
import { CardTriage, emptyStats, loadCardSession, saveCardSession, type CardSession } from '@/components/CardTriage';
import { useSavedViews } from '@/components/filters';
import { Button, Card, EmptyState, Label, PageHeader, Select, Spinner, Stat, formatDateTime } from '@/components/ui';
import { useData, useOverview } from '@/lib/data';
import { liveMembers, useFilterContext, useGrouping, usePlans, useRules, useTopics } from '@/lib/insights';

const STORAGE = 'inbox';

type Source = 'new' | 'oldest' | 'channel' | 'view' | 'group' | 'rule' | 'tag' | 'topic' | 'plan';

export function InboxPage() {
  const overview = useOverview();
  const { videos, byId, loading, latestImportId } = useData();
  const ctx = useFilterContext();
  const plans = usePlans();
  const { topics } = useTopics();
  const rules = useRules();
  const [pick, setPick] = useState('');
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
  const tags = useMemo(() => tagOptions(undecided), [undecided]);
  const sortedRules = useMemo(() => sortRules(rules.data?.rules ?? []), [rules.data]);
  const topicRows = useMemo(() => topicStats(undecided, topics, ctx.topicsOf ?? new Map()).rows, [undecided, topics, ctx.topicsOf]);
  // Grouping is computed once and cached across pages.
  const { grouping } = useGrouping();
  const openGroups = useMemo(
    () =>
      grouping.groups
        .map((g) => ({ g, ids: liveMembers(g, byId).filter((v) => v.present && v.decision === 'undecided').map((v) => v.video_id) }))
        .filter((x) => x.ids.length > 0)
        .sort((a, b) => b.ids.length - a.ids.length),
    [grouping, byId],
  );

  function idsFor(src: Source): { ids: string[]; label: string } {
    const list = (rows: VideoRow[]) => rows.map((v) => v.video_id);
    if (src === 'new') return { ids: list(fresh), label: 'Novo iz zadnjega uvoza' };
    if (src === 'oldest') return { ids: list([...undecided].sort(compareVideos('oldest'))), label: 'Najstarejši neodločeni' };
    if (src === 'channel') {
      const c = channels.find((x) => x.key === channel);
      return { ids: list(filterVideos(undecided, { ...DEFAULT_FILTERS, channel }, ctx)), label: `Kanal: ${c?.label ?? channel}` };
    }
    if (src === 'group') {
      const x = openGroups.find((o) => o.g.id === pick);
      return { ids: x?.ids ?? [], label: `Skupina: ${x?.g.title ?? ''}` };
    }
    if (src === 'rule') {
      const r = sortedRules.find((o) => o.id === pick);
      return { ids: r ? list(undecided.filter((v) => ruleMatches(r, v, ctx.topicsOf))) : [], label: `Pravilo: ${r?.name ?? ''}` };
    }
    if (src === 'tag') return { ids: pick ? list(filterVideos(undecided, { ...DEFAULT_FILTERS, tag: pick }, ctx)) : [], label: `Oznaka: ${pick}` };
    if (src === 'topic') {
      const t = topics.find((o) => o.id === pick);
      return { ids: t ? list(filterVideos(undecided, { ...DEFAULT_FILTERS, topic: t.id }, ctx)) : [], label: `Tematika: ${t?.name ?? ''}` };
    }
    if (src === 'plan') {
      const p = plans.data?.find((o) => o.id === pick);
      return { ids: p ? pendingItems(p).map((i) => i.video_id).filter((id) => byId.get(id)?.present) : [], label: `Plan: ${p?.name ?? ''}` };
    }
    const view = views.data?.find((v) => v.id === viewId);
    const f = normalizeFilters(view?.filters);
    return { ids: list(filterVideos(videos, f, ctx)), label: `Pogled: ${view?.name ?? ''}` };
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
  const needsPick = source === 'group' || source === 'rule' || source === 'tag' || source === 'topic' || source === 'plan';
  const canStart = preview.ids.length > 0 && (source !== 'channel' || channel) && (source !== 'view' || viewId) && (!needsPick || pick);

  return (
    <>
      <PageHeader title="Novo" description="Odločanje en video naenkrat: novi iz zadnjega uvoza, najstarejši, kanal, tematika ali shranjen pogled." />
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
                  <Select
                    id="inbox-source"
                    value={source}
                    onChange={(e) => {
                      setSource(e.target.value as Source);
                      setPick('');
                    }}
                  >
                    <option value="new">Novo iz zadnjega uvoza ({fresh.length})</option>
                    <option value="oldest">Najstarejši neodločeni ({undecided.length})</option>
                    <option value="channel">Kanal …</option>
                    <option value="view">Shranjen pogled …</option>
                    <option value="group">Skupina ali serija …</option>
                    <option value="rule">Pravilo …</option>
                    <option value="tag">Oznaka …</option>
                    <option value="topic">Tematika …</option>
                    <option value="plan">Plan …</option>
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
                {needsPick ? (
                  <div className="space-y-1">
                    <Label htmlFor="inbox-pick">{source === 'group' ? 'Skupina (neodločeni)' : source === 'rule' ? 'Pravilo (neodločeni)' : source === 'tag' ? 'Oznaka (neodločeni)' : source === 'topic' ? 'Tematika (neodločeni)' : 'Plan (čakajoči)'}</Label>
                    <Select id="inbox-pick" value={pick} onChange={(e) => setPick(e.target.value)}>
                      <option value="">Izberi …</option>
                      {source === 'group'
                        ? openGroups.slice(0, 300).map(({ g, ids }) => (
                            <option key={g.id} value={g.id}>
                              {g.title} · {g.channelLabel} ({ids.length})
                            </option>
                          ))
                        : null}
                      {source === 'rule'
                        ? sortedRules.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))
                        : null}
                      {source === 'tag'
                        ? tags.map((t) => (
                            <option key={t.tag} value={t.tag}>
                              {t.tag} ({t.count})
                            </option>
                          ))
                        : null}
                      {source === 'topic'
                        ? topicRows.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name} ({t.count})
                            </option>
                          ))
                        : null}
                      {source === 'plan'
                        ? (plans.data ?? []).map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({pendingItems(p).length})
                            </option>
                          ))
                        : null}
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
