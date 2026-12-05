import { useQuery } from '@tanstack/react-query';
import { History, Undo2 } from 'lucide-react';
import { videoCount } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { Button, EmptyState, PageHeader, Spinner, formatDateTime } from '@/components/ui';
import { listActions } from '@/lib/api';
import { useData, useQueueSnapshot } from '@/lib/data';

export function HistoryPage() {
  const { backend, session } = useAuth();
  const { undo } = useData();
  const snapshot = useQueueSnapshot();
  const actions = useQuery({
    queryKey: ['actions', session?.userId, snapshot.pending.length === 0 ? 'synced' : 'pending'],
    queryFn: () => listActions(backend),
  });

  const rows = (actions.data ?? []).filter((a) => (a.payload.count ?? 0) > 0 || a.payload.undo_of);

  return (
    <>
      <PageHeader title="Zgodovina" description="Vsa dejanja z odločitvami. Razveljavitev preskoči videe, ki so bili medtem spremenjeni." />
      {snapshot.pending.length ? (
        <section className="mb-4 rounded-xl border border-maybe/50 bg-maybe/10 p-4 text-sm" aria-label="Neshranjeno">
          <p className="font-medium">Še ni shranjeno ({snapshot.pending.length})</p>
          <ul className="mt-1 text-muted">
            {snapshot.pending.map((c) => (
              <li key={c.id}>{c.label}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {actions.isPending ? <Spinner /> : null}
      {actions.data && !rows.length ? (
        <EmptyState icon={<History className="size-6" />} title="Še ni dejanj">
          Ko v Triage ali Novo sprejmeš odločitev, se pojavi tukaj.
        </EmptyState>
      ) : null}
      {rows.length ? (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {rows.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <p className={a.undone_at ? 'text-sm text-muted line-through' : 'text-sm font-medium'}>{a.action}</p>
                <p className="text-xs text-muted">
                  {formatDateTime(a.created_at)} · {videoCount(a.payload.count ?? 0)}
                  {a.undone_at ? ` · razveljavljeno ${formatDateTime(a.undone_at)}` : ''}
                </p>
              </div>
              {!a.undone_at && (a.payload.count ?? 0) > 0 ? (
                <Button variant="secondary" size="sm" onClick={() => undo(a.request_id ?? a.id, a.action)}>
                  <Undo2 className="size-3.5" aria-hidden /> Razveljavi
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
