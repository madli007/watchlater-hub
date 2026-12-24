import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileJson, Inbox, Upload } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  buildImportPreview,
  channelLabel,
  DECISION_LABELS,
  describeRulePlan,
  planImportRules,
  type ImportRules,
  IMPORT_LIMITS,
  parseExport,
  parseExportText,
  type ImportPreview,
  type ParsedExport,
  type VideoRow,
  videoCount,
} from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { Alert, Button, Card, ConfirmDialog, PageHeader, Progress, Segmented, Spinner, Stat, formatDateTime } from '@/components/ui';
import {
  describeError,
  discardImport,
  getIngestPayload,
  getOverview,
  getRules,
  getTopics,
  getVideos,
  isRulesChanged,
  listGroupOverrides,
  listImports,
  runImport,
  runScriptImport,
  SERIOUS_SCRIPT_WARNINGS,
  type CommitImportResult,
} from '@/lib/api';
import { MiniVideoList } from '@/components/insights-ui';
import { overviewKey, useData, useOverview, videosKey } from '@/lib/data';
import { overridesKey, rulesKey, topicsKey } from '@/lib/insights';
import { cn } from '@/lib/utils';

type ScriptWarning = { code: string; message: string; serious: boolean };

type Loaded = {
  fileName: string;
  parsed: ParsedExport;
  preview: ImportPreview;
  requestId: string;
  parseMs: number;
  /** Set while the preview belongs to a waiting userscript import (committed in place). */
  scriptImportId?: string;
  /** Warnings the script raised on YouTube (shown with the preview's own). */
  scriptWarnings: ScriptWarning[];
  /** Rule outcome of this import (exactly what commit_import writes). */
  ruled: ImportRules;
};

const LIST_LIMIT = 200;

/** Milliseconds since the call, for the result card. */
function stopwatch() {
  const t0 = performance.now();
  return () => Math.round(performance.now() - t0);
}

export function ImportPage() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const { loading, undo } = useData();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'reading' | 'committing' | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [result, setResult] = useState<CommitImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const imports = useQuery({ queryKey: ['imports', session?.userId], queryFn: () => listImports(backend) });
  const overviewQuery = useOverview();
  const waiting = overviewQuery.data?.script_import ?? null;
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const refreshLists = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: videosKey(session?.userId) }),
      queryClient.invalidateQueries({ queryKey: overviewKey(session?.userId) }),
      queryClient.invalidateQueries({ queryKey: ['imports', session?.userId] }),
    ]);

  /** Fresh server state (not the optimistic overlay) is the baseline of the preview. */
  async function buildPreview(fileName: string, text: string) {
    const t0 = performance.now();
    const parsed = parseExportText(text);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    await showPreview(fileName, parsed.data, t0, { scriptWarnings: [] });
  }

  /**
   * Fresh server state, the latest import and the current rules: the baseline of a preview.
   * The rules revision covers topics and group corrections, so it is read before them: a change in
   * between makes the commit fail (rules_changed) instead of writing an outcome nobody saw.
   */
  async function fetchBaseline() {
    const rules = await queryClient.fetchQuery({ queryKey: rulesKey(session?.userId), queryFn: () => getRules(backend), staleTime: 0 });
    const [current, overview, topics, groupOverrides] = await Promise.all([
      queryClient.fetchQuery({ queryKey: videosKey(session?.userId), queryFn: () => getVideos(backend), staleTime: 0 }),
      queryClient.fetchQuery({ queryKey: overviewKey(session?.userId), queryFn: () => getOverview(backend), staleTime: 0 }),
      queryClient.fetchQuery({ queryKey: topicsKey(session?.userId), queryFn: () => getTopics(backend), staleTime: 0 }),
      queryClient.fetchQuery({ queryKey: overridesKey(session?.userId), queryFn: () => listGroupOverrides(backend), staleTime: 0 }),
    ]);
    const last = overview.latest_import_id
      ? { id: overview.latest_import_id, exported_at: overview.latest_import_exported_at, fingerprint: overview.latest_import_fingerprint }
      : null;
    return { current: current as VideoRow[], last, rules, topics: { topics: topics.topics, topicOverrides: topics.overrides, groupOverrides } };
  }

  function previewOf(parsed: ParsedExport, base: Awaited<ReturnType<typeof fetchBaseline>>) {
    const preview = buildImportPreview(parsed, base.current, base.last);
    return { preview, ruled: planImportRules(preview, base.current, base.rules.rules, base.rules.revision, base.topics) };
  }

  async function showPreview(fileName: string, parsed: ParsedExport, t0: number, extra: Pick<Loaded, 'scriptImportId' | 'scriptWarnings'>) {
    const { preview, ruled } = previewOf(parsed, await fetchBaseline());
    const parseMs = Math.round(performance.now() - t0);
    setLoaded({ fileName, parsed, preview, ruled, requestId: crypto.randomUUID(), parseMs, ...extra });
  }

  /** A script export is reviewed exactly like a file: the same parser and the same preview. */
  async function openScriptImport(importId: string) {
    setError(null);
    setResult(null);
    setAcknowledged(false);
    setBusy('reading');
    try {
      const t0 = performance.now();
      const payload = await getIngestPayload(backend, importId);
      if (!payload) {
        setError('Uvoza iz skripte ni več (morda je bil medtem potrjen ali zavržen).');
        await refreshLists();
        return;
      }
      const imp = payload.import;
      const parsed = parseExport({
        schemaVersion: 2,
        exportedAt: imp.exported_at,
        reportedTotal: imp.reported_total,
        source: { script: 'watchlater-hub-userscript', version: imp.script_version ?? undefined },
        videos: payload.videos,
      });
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      const scriptWarnings = (imp.warnings ?? []).map((w) => ({ code: w.code, message: w.message, serious: SERIOUS_SCRIPT_WARNINGS.has(w.code) }));
      await showPreview('izvoz iz skripte', parsed.data, t0, { scriptImportId: importId, scriptWarnings });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  async function discardWaiting() {
    if (!waiting) return;
    try {
      await discardImport(backend, waiting.id);
      if (loaded?.scriptImportId === waiting.id) setLoaded(null);
      toast.success('Uvoz iz skripte je zavržen.');
    } catch (e) {
      setError(describeError(e));
    } finally {
      setConfirmDiscard(false);
      await refreshLists();
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setResult(null);
    setLoaded(null);
    setAcknowledged(false);
    if (file.size > IMPORT_LIMITS.maxFileBytes) {
      setError(`Datoteka je prevelika (${Math.round(file.size / 1e6)} MB, največ ${IMPORT_LIMITS.maxFileBytes / 1e6} MB).`);
      return;
    }
    setBusy('reading');
    try {
      await buildPreview(file.name, await file.text());
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  async function commit() {
    if (!loaded) return;
    setBusy('committing');
    setError(null);
    try {
      const elapsed = stopwatch();
      const onProgress = (done: number, total: number) => setProgress({ done, total });
      const res = loaded.scriptImportId
        ? await runScriptImport(backend, loaded.scriptImportId, loaded.preview, [...loaded.scriptWarnings, ...loaded.preview.warnings], loaded.ruled.payload, onProgress)
        : await runImport(backend, loaded.requestId, loaded.parsed, loaded.preview, loaded.ruled.payload, onProgress);
      const ms = elapsed();
      if (res.status === 'rejected') {
        // A rejected script import is closed on the server; the reviewed data stays here and is
        // committed as a regular import after the refreshed preview.
        setError('Medtem je bil potrjen drug uvoz (npr. v drugem zavihku). Pregled sem osvežil — preveri ga in potrdi znova.');
        await refreshPreview();
        await refreshLists();
        return;
      }
      setResult(res);
      setLoaded(null);
      void queryClient.invalidateQueries({ queryKey: ['actions', session?.userId] });
      toast.success(`Uvoz potrjen v ${(ms / 1000).toLocaleString('sl-SI', { maximumFractionDigits: 1 })} s.`);
      await refreshLists();
    } catch (e) {
      if (isRulesChanged(e)) {
        // Nothing was written; the staged rows stay and are committed again after the new preview.
        setError('Pravila ali tematike so se medtem spremenile (drug zavihek ali naprava). Pregled sem osvežil z novimi pravili — preveri ga in potrdi znova.');
        await refreshPreview(true);
      } else setError(describeError(e));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  /**
   * After a rejected commit: same file, new baseline, new request id. A stale baseline closes a
   * script import (committed as a file import then); changed rules leave it waiting (`keepImport`).
   */
  async function refreshPreview(keepImport = false) {
    if (!loaded) return;
    const { preview, ruled } = previewOf(loaded.parsed, await fetchBaseline());
    setLoaded({
      ...loaded,
      preview,
      ruled,
      requestId: keepImport ? loaded.requestId : crypto.randomUUID(),
      scriptImportId: keepImport ? loaded.scriptImportId : undefined,
    });
    setAcknowledged(false);
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void onFile(e.dataTransfer.files[0]);
  };

  const serious = [...(loaded?.scriptWarnings ?? []), ...(loaded?.preview.warnings ?? [])].filter((w) => w.serious);
  const canCommit = !!loaded && busy === null && (serious.length === 0 || acknowledged);

  return (
    <>
      <PageHeader title="Uvoz" description="Export iz skripte na YouTubu → pregled sprememb → potrditev. Do potrditve se ne spremeni nič." />

      {waiting && loaded?.scriptImportId !== waiting.id ? (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-accent/50 p-4" data-testid="script-import">
          <div className="flex items-start gap-3">
            <Inbox className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
            <div>
              <p className="font-semibold">Nov uvoz iz skripte čaka na pregled</p>
              <p className="text-sm text-muted">
                Export {formatDateTime(waiting.exported_at)} · {videoCount(waiting.item_count)}
                {waiting.script_version ? ` · skripta ${waiting.script_version}` : ''}
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => void openScriptImport(waiting.id)} disabled={busy !== null || loading}>
              Preglej
            </Button>
            <Button variant="secondary" onClick={() => setConfirmDiscard(true)} disabled={busy !== null}>
              Zavrzi
            </Button>
          </div>
        </Card>
      ) : null}
      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Zavržem uvoz iz skripte?"
        confirmLabel="Zavrzi"
        danger
        onConfirm={() => void discardWaiting()}
      >
        Poslani seznam se izbriše, videi v hubu ostanejo nespremenjeni. Skripta lahko kadar koli pošlje nov izvoz.
      </ConfirmDialog>

      {!loaded ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn('flex flex-col items-center rounded-xl border-2 border-dashed border-border bg-surface px-6 py-10 text-center', dragging && 'border-accent bg-accent-soft')}
        >
          <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden>
            <FileJson className="size-6" />
          </div>
          <p className="font-semibold">Povleci export (JSON) sem</p>
          <p className="mt-1 text-sm text-muted">
            ali ga izberi. Podprta sta format skripte 0.9.0 (v1) in v2. Nova skripta pošlje izvoz neposredno (<Link to="/nastavitve" className="underline">Nastavitve → Skripta</Link>); datoteka ostaja kot rezerva.
          </p>
          <input ref={inputRef} type="file" accept=".json,application/json" className="sr-only" id="import-file" onChange={(e) => void onFile(e.target.files?.[0] ?? undefined)} />
          <Button className="mt-4" onClick={() => inputRef.current?.click()} disabled={busy !== null || loading}>
            <Upload className="size-4" aria-hidden /> Izberi datoteko
          </Button>
          {busy === 'reading' ? <div className="mt-4"><Spinner label="Berem in primerjam …" /></div> : null}
        </div>
      ) : null}

      {error ? <Alert tone="danger" title="Uvoz ni mogoč" className="mt-4">{error}</Alert> : null}

      {result ? (
        <Card className="mt-4 p-5">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-keep" aria-hidden />
            <h2 className="font-semibold">{result.replayed ? 'Uvoz je bil že potrjen' : 'Uvoz potrjen'}</h2>
          </div>
          <p className="mt-2 text-sm text-muted">
            Novih {result.added ?? 0}, odstranjenih {result.removed ?? 0}, vrnjenih {result.returned ?? 0}, spremenjenih {result.changed ?? 0}. Na seznamu je zdaj {result.present_after ?? 0} videov.
          </p>
          {result.rules?.changed ? (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              Pravila so spremenila {videoCount(result.rules.changed)}.
              {result.rules.action_id ? (
                <Button size="sm" variant="ghost" onClick={() => undo(result.rules!.action_id!, 'Pravila ob uvozu')}>
                  Razveljavi pravila
                </Button>
              ) : null}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button asChild>
              <Link to="/novo">Na nove videe</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link to="/triage?new=1">Novi v Triage</Link>
            </Button>
          </div>
        </Card>
      ) : null}

      {loaded ? (
        <PreviewView
          loaded={loaded}
          busy={busy}
          progress={progress}
          acknowledged={acknowledged}
          setAcknowledged={setAcknowledged}
          canCommit={canCommit}
          onCommit={() => void commit()}
          onCancel={() => setLoaded(null)}
          onDiscard={loaded.scriptImportId ? () => setConfirmDiscard(true) : undefined}
        />
      ) : null}

      <section className="mt-8" aria-labelledby="import-history">
        <h2 id="import-history" className="mb-2 font-semibold">
          Zgodovina uvozov
        </h2>
        {imports.isPending ? <Spinner /> : null}
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {(imports.data ?? [])
            .filter((i) => i.status !== 'pending')
            .map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>
                  <span className="font-medium">{formatDateTime(i.committed_at ?? i.created_at)}</span>
                  <span className="text-muted"> · export {formatDateTime(i.exported_at)} · {videoCount(i.item_count)}</span>
                </span>
                {i.status === 'committed' ? (
                  <span className="text-xs text-muted">
                    +{i.counts.added ?? 0} / −{i.counts.removed ?? 0} / ↺{i.counts.returned ?? 0} / ~{i.counts.changed ?? 0}
                  </span>
                ) : (
                  <span className="text-xs text-danger">zavrnjen{i.counts.reason === 'stale_baseline' ? ' (zastarelo izhodišče)' : ''}</span>
                )}
              </li>
            ))}
          {imports.data && !imports.data.some((i) => i.status !== 'pending') ? <li className="px-4 py-3 text-sm text-muted">Še ni uvozov.</li> : null}
        </ul>
      </section>
    </>
  );
}

type Tab = 'added' | 'removed' | 'returned' | 'changed' | 'invalid';

function PreviewView({
  loaded,
  busy,
  progress,
  acknowledged,
  setAcknowledged,
  canCommit,
  onCommit,
  onCancel,
  onDiscard,
}: {
  loaded: Loaded;
  busy: 'reading' | 'committing' | null;
  progress: { done: number; total: number } | null;
  acknowledged: boolean;
  setAcknowledged(v: boolean): void;
  canCommit: boolean;
  onCommit(): void;
  onCancel(): void;
  onDiscard?: () => void;
}) {
  const { preview, parsed } = loaded;
  const c = preview.counts;
  const [tab, setTab] = useState<Tab>(c.added ? 'added' : c.removed ? 'removed' : c.changed ? 'changed' : c.returned ? 'returned' : 'invalid');
  const warnings = [...loaded.scriptWarnings, ...preview.warnings];
  const serious = warnings.filter((w) => w.serious);
  const items: { id: string; title: string; detail: string }[] =
    tab === 'added'
      ? preview.added.map((v) => ({ id: v.video_id, title: v.title, detail: v.channel_name ?? '' }))
      : tab === 'returned'
        ? preview.returned.map((v) => ({ id: v.video_id, title: v.title, detail: v.channel_name ?? '' }))
        : tab === 'removed'
          ? preview.removed.map((v) => ({ id: v.video_id, title: v.title, detail: `${channelLabel(v)}${v.decision !== 'undecided' ? ' · odločitev ostane' : ''}` }))
          : tab === 'changed'
            ? preview.changed.map((ch) => ({
                id: ch.row.video_id,
                title: ch.row.title,
                detail: Object.entries(ch.fields)
                  .map(([k, f]) => `${FIELD_LABELS[k] ?? k}: ${String(f!.before ?? '–')} → ${String(f!.after ?? '–')}`)
                  .join('; '),
              }))
            : [
                ...parsed.invalid.map((i) => ({ id: i.videoId ?? `#${i.index + 1}`, title: `Vnos ${i.index + 1}`, detail: i.reason })),
                ...parsed.duplicates.map((id) => ({ id, title: 'Podvojen', detail: 'ostane prvi' })),
              ];

  return (
    <div className="mt-4 space-y-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">Pregled: {loaded.fileName}</h2>
            <p className="mt-1 text-xs text-muted">
              Export {formatDateTime(parsed.exportedAt)} · format v{parsed.schemaVersion}
              {parsed.scriptVersion ? ` · skripta ${parsed.scriptVersion}` : ''} · {c.total.toLocaleString('sl-SI')} vnosov · pregled v {loaded.parseMs} ms
            </p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <Stat label="Novi" value={c.added} tone="text-accent" />
          <Stat label="Odstranjeni" value={c.removed} tone={c.removed ? 'text-delete' : ''} />
          <Stat label="Vrnjeni" value={c.returned} />
          <Stat label="Spremenjeni" value={c.changed} />
          <Stat label="Nespremenjeni" value={c.unchanged} />
          <Stat label="Neveljavni" value={c.invalid} tone={c.invalid ? 'text-maybe' : ''} />
          <Stat label="Podvojeni" value={c.duplicates} tone={c.duplicates ? 'text-maybe' : ''} />
        </div>
        <p className="mt-3 text-sm text-muted">
          Ohranjeno: {preview.preserved.decisions} odločitev, {preview.preserved.tags} z oznakami, {preview.preserved.notes} z opombami, {preview.preserved.protected} zaščitenih. Uvoz
          teh nikoli ne spremeni. Po uvozu bo na seznamu {c.presentAfter.toLocaleString('sl-SI')} videov (prej {c.presentBefore.toLocaleString('sl-SI')}).
        </p>
      </Card>

      <RulesOutcome ruled={loaded.ruled} />

      {warnings.length ? (
        <div className="space-y-2">
          {warnings.map((w) => (
            <Alert key={w.code} tone={w.serious ? 'warning' : 'info'} title={w.message} />
          ))}
          {serious.length ? (
            <label className="flex min-h-11 items-center gap-3 rounded-lg border border-maybe/50 px-3 text-sm">
              <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
              Razumem opozorila in želim vseeno uvoziti.
            </label>
          ) : null}
        </div>
      ) : null}

      <Card className="p-4">
        <Segmented<Tab>
          label="Seznam sprememb"
          value={tab}
          onChange={setTab}
          className="flex-wrap"
          options={[
            { value: 'added', label: `Novi ${c.added}` },
            { value: 'removed', label: `Odstranjeni ${c.removed}` },
            { value: 'returned', label: `Vrnjeni ${c.returned}` },
            { value: 'changed', label: `Spremenjeni ${c.changed}` },
            { value: 'invalid', label: `Neveljavni ${c.invalid + c.duplicates}` },
          ]}
        />
        <ul className="mt-3 max-h-80 divide-y divide-border overflow-y-auto text-sm">
          {items.slice(0, LIST_LIMIT).map((it) => (
            <li key={it.id + it.title} className="py-2">
              <p className="truncate font-medium">{it.title || <span className="text-muted">(brez naslova)</span>}</p>
              <p className="truncate text-xs text-muted">
                {it.id} · {it.detail}
              </p>
            </li>
          ))}
          {!items.length ? <li className="py-2 text-muted">Nič.</li> : null}
          {items.length > LIST_LIMIT ? <li className="py-2 text-xs text-muted">… in še {(items.length - LIST_LIMIT).toLocaleString('sl-SI')}</li> : null}
        </ul>
      </Card>

      {busy === 'committing' && progress ? <Progress value={progress.done} max={progress.total} label="Pošiljam (potrditev v eni transakciji na koncu)" /> : null}

      <div className="flex flex-wrap gap-2">
        <Button onClick={onCommit} disabled={!canCommit}>
          {busy === 'committing' ? 'Potrjujem …' : `Potrdi uvoz (${c.valid.toLocaleString('sl-SI')})`}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={busy !== null}>
          {onDiscard ? 'Pozneje' : 'Prekliči'}
        </Button>
        {onDiscard ? (
          <Button variant="ghost" onClick={onDiscard} disabled={busy !== null}>
            Zavrzi uvoz iz skripte
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function RulesOutcome({ ruled }: { ruled: ImportRules }) {
  const plan = ruled.plan;
  if (!plan.changes.length && !plan.conflicts.length && !plan.skippedManual.length && !plan.skippedProtected.length) return null;
  const to = new Map(plan.decisions.map((d) => [d.video.video_id, d]));
  return (
    <Card className="p-4" data-testid="import-rules">
      <h3 className="font-semibold">Pravila ob uvozu</h3>
      <p className="mt-1 text-sm text-muted">
        Ob potrditvi se zapiše: <span className="font-medium text-text">{describeRulePlan(plan)}</span>
        {plan.skippedManual.length ? ` · ročno odločenih ne spremenim: ${plan.skippedManual.length}` : ''}
        {plan.skippedProtected.length ? ` · zaščitenih: ${plan.skippedProtected.length}` : ''}. Razveljaviš jih z enim klikom v Zgodovini.
      </p>
      {plan.conflicts.length ? (
        <Alert tone="warning" className="mt-2" title={`Spori med pravili: ${videoCount(plan.conflicts.length)}`}>
          {plan.conflicts.slice(0, 5).map((c) => (
            <p key={c.video_id} className="truncate text-xs">
              {c.title}: {c.rules.map((r) => `${r.name} → ${r.decision ? DECISION_LABELS[r.decision] : '–'}`).join(', ')}
            </p>
          ))}
        </Alert>
      ) : null}
      {plan.decisions.length ? (
        <MiniVideoList
          videos={plan.decisions.map((d) => d.video)}
          limit={30}
          className="mt-2 max-h-64 overflow-y-auto"
          detail={(v) => <>→ {DECISION_LABELS[to.get(v.video_id)!.to]} ({to.get(v.video_id)!.rule.name})</>}
        />
      ) : null}
    </Card>
  );
}

const FIELD_LABELS: Record<string, string> = {
  title: 'naslov',
  channel: 'kanal',
  channel_name: 'ime kanala',
  duration_s: 'trajanje (s)',
  is_unavailable: 'nedostopen',
};
