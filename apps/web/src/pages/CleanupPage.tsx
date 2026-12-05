import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileCheck2, Trash2, Upload } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  buildCleanupDraft,
  buildReconciliationPreview,
  buildScriptCleanupFile,
  channelLabel,
  checkPlanDrift,
  DECISION_LABELS,
  DRIFT_LABELS,
  parseReconciliationReport,
  type ReconciliationPreview,
  type ReconciliationReport,
  videoCount,
} from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { Alert, Button, Card, ConfirmDialog, EmptyState, PageHeader, Spinner, Stat, downloadJson, formatDateTime } from '@/components/ui';
import { describeError, listCleanupRuns, listReconciliations, type CleanupRun } from '@/lib/api';
import { overviewKey, useData, videosKey } from '@/lib/data';

const STATUS_LABELS: Record<CleanupRun['status'], string> = {
  draft: 'osnutek',
  approved: 'odobren',
  executing: 'prenesen v skripto',
  reconciled: 'potrjen s poročilom',
  cancelled: 'preklican',
};

export function CleanupPage() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const { videos, byId, loading } = useData();
  const runsKey = ['cleanup_runs', session?.userId];
  const runs = useQuery({ queryKey: runsKey, queryFn: () => listCleanupRuns(backend) });
  const recs = useQuery({ queryKey: ['reconciliations', session?.userId], queryFn: () => listReconciliations(backend) });
  const candidates = useMemo(() => buildCleanupDraft(videos), [videos]);
  const current = runs.data?.find((r) => r.status === 'draft' || r.status === 'approved' || r.status === 'executing') ?? null;
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: runsKey }),
      queryClient.invalidateQueries({ queryKey: ['reconciliations', session?.userId] }),
      queryClient.invalidateQueries({ queryKey: videosKey(session?.userId) }),
      queryClient.invalidateQueries({ queryKey: overviewKey(session?.userId) }),
    ]);
  };
  const onError = (e: unknown) => toast.error(describeError(e));

  const create = useMutation({
    mutationFn: () => backend.rpc<CleanupRun>('create_cleanup_draft', { p_request_id: crypto.randomUUID() }),
    onSuccess: () => {
      setRemoved(new Set());
      void refresh();
    },
    onError,
  });
  const update = useMutation({
    mutationFn: (run: CleanupRun) => backend.rpc<CleanupRun>('update_cleanup_draft', { p_run_id: run.id, p_video_ids: run.video_ids.filter((id) => !removed.has(id)) }),
    onSuccess: () => {
      setRemoved(new Set());
      void refresh();
    },
    onError,
  });
  const approve = useMutation({
    mutationFn: (run: CleanupRun) => backend.rpc<CleanupRun>('approve_cleanup_run', { p_run_id: run.id, p_expected_count: run.video_ids.length }),
    onSuccess: () => {
      setConfirmApprove(false);
      toast.success('Načrt odobren in zamrznjen.');
      void refresh();
    },
    onError: (e) => {
      setConfirmApprove(false);
      onError(e);
    },
  });
  const cancel = useMutation({
    mutationFn: (run: CleanupRun) => backend.rpc<CleanupRun>('cancel_cleanup_run', { p_run_id: run.id }),
    onSuccess: () => void refresh(),
    onError,
  });
  const exported = useMutation({
    mutationFn: (run: CleanupRun) => backend.rpc<CleanupRun>('mark_cleanup_exported', { p_run_id: run.id }),
    onSuccess: () => void refresh(),
    onError,
  });

  if (loading || runs.isPending) return <Spinner />;

  const drift = current && current.status !== 'draft' ? checkPlanDrift(current.video_ids, byId) : [];

  return (
    <>
      <PageHeader title="Čiščenje" description="Načrt brisanja → pregled → odobritev → datoteka za skripto → poročilo skripte → potrditev. Hub nikoli ne briše fizično." />

      {!current ? (
        candidates.ids.length ? (
          <Card className="space-y-4 p-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Stat label="Kandidati za brisanje" value={candidates.ids.length} tone="text-delete" />
              <Stat label="Izbriši, a zaščiteni" value={candidates.excluded.protectedDelete} />
              <Stat label="Izbriši, a ni več na seznamu" value={candidates.excluded.absentDelete} />
            </div>
            <p className="text-sm text-muted">
              V osnutek pridejo samo prisotni, nezaščiteni videi z odločitvijo »{DECISION_LABELS.delete}«. »{DECISION_LABELS.keep}« in »{DECISION_LABELS.maybe}« nikoli.
            </p>
            <Button onClick={() => create.mutate()} disabled={create.isPending}>
              <Trash2 className="size-4" aria-hidden /> Ustvari osnutek ({candidates.ids.length})
            </Button>
          </Card>
        ) : (
          <EmptyState icon={<Trash2 className="size-6" />} title="Ni ničesar za brisanje" action={<Button asChild variant="secondary"><Link to="/triage?d=delete">Odpri Triage</Link></Button>}>
            Načrt nastane iz videov z odločitvijo <span className="font-medium text-delete">{DECISION_LABELS.delete}</span>, ki niso zaščiteni.
          </EmptyState>
        )
      ) : (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-semibold">
                Načrt {current.id.slice(0, 8)} · <span className="text-muted">{STATUS_LABELS[current.status]}</span>
              </h2>
              <p className="text-xs text-muted">
                Ustvarjen {formatDateTime(current.created_at)}
                {current.approved_at ? ` · odobren ${formatDateTime(current.approved_at)}` : ''}
                {current.exported_at ? ` · prenesen ${formatDateTime(current.exported_at)}` : ''}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => cancel.mutate(current)} disabled={cancel.isPending}>
              Prekliči načrt
            </Button>
          </div>

          {current.status === 'draft' ? (
            <>
              <p className="text-sm text-muted">
                Preglej seznam. Odkljukaj videe, ki jih ne želiš v načrtu (ostanejo označeni za brisanje, samo v tem načrtu jih ni). Po odobritvi se seznam ne more več spremeniti.
              </p>
              <PlanList ids={current.video_ids} removable removed={removed} onToggle={(id) => setRemoved((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />
              <div className="flex flex-wrap gap-2">
                {removed.size ? (
                  <Button variant="secondary" onClick={() => update.mutate(current)} disabled={update.isPending}>
                    Odstrani {removed.size} iz osnutka
                  </Button>
                ) : null}
                <Button onClick={() => setConfirmApprove(true)} disabled={!current.video_ids.length || removed.size > 0}>
                  <FileCheck2 className="size-4" aria-hidden /> Odobri načrt ({current.video_ids.length})
                </Button>
                <Button variant="ghost" onClick={() => create.mutate()} disabled={create.isPending}>
                  Nov osnutek iz trenutnih odločitev
                </Button>
              </div>
            </>
          ) : (
            <>
              {drift.length ? (
                <Alert tone="warning" title={`${drift.length} videov iz odobrenega načrta se je medtem spremenilo`}>
                  <ul className="mt-1 list-disc pl-5">
                    {drift.slice(0, 10).map((d) => (
                      <li key={d.videoId}>
                        {byId.get(d.videoId)?.title ?? d.videoId}: {DRIFT_LABELS[d.reason]}
                      </li>
                    ))}
                    {drift.length > 10 ? <li>… in še {drift.length - 10}</li> : null}
                  </ul>
                  <p className="mt-2">Načrt je zamrznjen in bi jih vseeno izbrisal. Če to ni prav, prekliči načrt in ustvari novega.</p>
                </Alert>
              ) : (
                <Alert tone="success" title="Odločitve so enake kot ob odobritvi." />
              )}
              <PlanList ids={current.video_ids} />
              <div className="space-y-2 rounded-lg bg-surface-2 p-4 text-sm">
                <p className="font-medium">1. Prenesi datoteko za skripto (Tampermonkey 0.9.0)</p>
                <Button
                  onClick={() => {
                    const file = buildScriptCleanupFile(current, videos, new Date().toISOString());
                    downloadJson(`watchlater_hub_cleanup_${current.id.slice(0, 8)}.json`, file);
                    if (current.status === 'approved') exported.mutate(current);
                  }}
                >
                  <Download className="size-4" aria-hidden /> Prenesi ({current.video_ids.length} za brisanje)
                </Button>
                <p className="text-muted">
                  2. Na YouTubu odpri Watch Later, v skripti izberi <em>Import triage JSON</em> in to datoteko, preveri predogled in zaženi brisanje. Zaščiteni videi so v datoteki
                  označeni kot keep/maybe in jih skripta ne briše.
                </p>
                <p className="text-muted">3. Ko skripta konča, naredi poročilo (reconciliation) in ga uvozi spodaj.</p>
              </div>
              <ReconciliationImport run={current} onDone={refresh} />
            </>
          )}
        </Card>
      )}

      <ConfirmDialog
        open={confirmApprove}
        onOpenChange={setConfirmApprove}
        title={`Odobri načrt za ${videoCount(current?.video_ids.length ?? 0)}?`}
        confirmLabel="Odobri in zamrzni"
        danger
        busy={approve.isPending}
        onConfirm={() => current && approve.mutate(current)}
      >
        Po odobritvi se seznam ne more več spremeniti. Datoteko za skripto boš lahko prenesel(-a) takoj zatem; na YouTubu se nič ne zgodi, dokler skripte ne zaženeš sam(-a).
      </ConfirmDialog>

      <section className="mt-8" aria-labelledby="cleanup-history">
        <h2 id="cleanup-history" className="mb-2 font-semibold">
          Pretekli načrti in poročila
        </h2>
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface text-sm">
          {(runs.data ?? [])
            .filter((r) => r.id !== current?.id)
            .map((r) => {
              const rec = recs.data?.find((x) => x.cleanup_run_id === r.id);
              return (
                <li key={r.id} className="flex flex-wrap justify-between gap-2 px-4 py-3">
                  <span>
                    <span className="font-medium">{formatDateTime(r.created_at)}</span>
                    <span className="text-muted"> · {videoCount(r.video_ids.length)} · {STATUS_LABELS[r.status]}</span>
                  </span>
                  {rec ? (
                    <span className="text-xs text-muted">
                      izbrisanih {rec.confirmed_removed.length}, še prisotnih {rec.still_present.length}
                      {rec.protected_missing.length ? <span className="text-danger">, manjka zaščitenih {rec.protected_missing.length}</span> : null}
                    </span>
                  ) : null}
                </li>
              );
            })}
          {runs.data && !runs.data.some((r) => r.id !== current?.id) ? <li className="px-4 py-3 text-muted">Še ni preteklih načrtov.</li> : null}
        </ul>
      </section>
    </>
  );
}

function PlanList({ ids, removable = false, removed, onToggle }: { ids: string[]; removable?: boolean; removed?: Set<string>; onToggle?(id: string): void }) {
  const { byId } = useData();
  const [all, setAll] = useState(false);
  const shown = all ? ids : ids.slice(0, 100);
  return (
    <div>
      <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-lg border border-border text-sm">
        {shown.map((id) => {
          const v = byId.get(id);
          return (
            <li key={id} className="flex items-center gap-3 px-3 py-2">
              {removable ? (
                <input
                  type="checkbox"
                  className="size-5 accent-[var(--accent)]"
                  aria-label={`V načrtu: ${v?.title ?? id}`}
                  checked={!removed?.has(id)}
                  onChange={() => onToggle?.(id)}
                />
              ) : null}
              <div className="min-w-0">
                <p className="truncate font-medium">{v?.title || id}</p>
                <p className="truncate text-xs text-muted">{v ? channelLabel(v) : 'neznan video'}</p>
              </div>
            </li>
          );
        })}
      </ul>
      {ids.length > 100 && !all ? (
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setAll(true)}>
          Pokaži vseh {ids.length}
        </Button>
      ) : null}
    </div>
  );
}

function ReconciliationImport({ run, onDone }: { run: CleanupRun; onDone(): Promise<void> }) {
  const { backend } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ report: ReconciliationReport; preview: ReconciliationPreview; requestId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const commit = useMutation({
    mutationFn: () =>
      backend.rpc<{ marked_absent: number }>('commit_reconciliation', {
        p_request_id: state!.requestId,
        p_run_id: run.id,
        p_confirmed: state!.preview.confirmedRemoved,
        p_still_present: state!.preview.stillPresent,
        p_protected_missing: state!.preview.protectedMissing,
        p_report: { runId: state!.report.runId, reconciledAt: state!.report.reconciledAt, notInPlan: state!.preview.notInPlan.length, notInReport: state!.preview.notInReport.length },
      }),
    onSuccess: async (res) => {
      setDone(res.marked_absent);
      setState(null);
      toast.success(`Potrjeno: ${res.marked_absent} videov označenih kot izbrisanih.`);
      await onDone();
    },
    onError: (e) => setError(describeError(e)),
  });

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setDone(null);
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      setError('Datoteka ni veljaven JSON.');
      return;
    }
    const parsed = parseReconciliationReport(json);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setState({ report: parsed.data, preview: buildReconciliationPreview(parsed.data, run.video_ids), requestId: crypto.randomUUID() });
  }

  const p = state?.preview;
  return (
    <div className="space-y-3 border-t border-border pt-4">
      <h3 className="font-semibold">Poročilo skripte</h3>
      <input ref={inputRef} type="file" accept=".json,application/json" className="sr-only" id="reconciliation-file" onChange={(e) => void onFile(e.target.files?.[0])} />
      <Button variant="secondary" onClick={() => inputRef.current?.click()}>
        <Upload className="size-4" aria-hidden /> Uvozi poročilo (reconciliation)
      </Button>
      {error ? <Alert tone="danger" title="Poročila ni mogoče uporabiti">{error}</Alert> : null}
      {done !== null ? (
        <Alert tone="success" title={`Potrjeno: ${done} videov je označenih kot izbrisanih (ne fizično).`}>
          <CheckCircle2 className="sr-only" />
        </Alert>
      ) : null}
      {p ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Potrjeno izbrisani" value={p.confirmedRemoved.length} tone="text-keep" />
            <Stat label="Še prisotni" value={p.stillPresent.length} tone={p.stillPresent.length ? 'text-maybe' : ''} />
            <Stat label="Manjka zaščitenih" value={p.protectedMissing.length} tone={p.protectedMissing.length ? 'text-danger' : ''} />
            <Stat label="Ni v načrtu" value={p.notInPlan.length} />
          </div>
          {p.problems.map((msg) => (
            <Alert key={msg} tone={msg.includes('zaščitenih') || msg.includes('drug načrt') ? 'danger' : 'warning'} title={msg} />
          ))}
          <div className="flex gap-2">
            <Button onClick={() => commit.mutate()} disabled={commit.isPending}>
              Potrdi poročilo
            </Button>
            <Button variant="ghost" onClick={() => setState(null)}>
              Prekliči
            </Button>
          </div>
          <p className="text-xs text-muted">Potrjeno izbrisani dobijo oznako »ni več na seznamu«; odločitve, oznake in opombe ostanejo.</p>
        </div>
      ) : null}
    </div>
  );
}
