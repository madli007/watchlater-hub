import { Inbox, Upload } from 'lucide-react';
import { Link } from 'react-router';
import { Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { useOverview } from '@/lib/queries';

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value.toLocaleString('sl-SI')}</p>
    </Card>
  );
}

export function InboxPage() {
  const overview = useOverview();

  return (
    <>
      <PageHeader title="Novo" description="Neodločeni videi iz zadnjega uvoza." />
      {overview.isPending ? <Spinner /> : null}
      {overview.isError ? (
        <Card role="alert" className="p-4 text-sm text-danger">
          Podatkov ni bilo mogoče naložiti. Preveri povezavo in osveži stran.
        </Card>
      ) : null}
      {overview.data ? (
        overview.data.videos_present === 0 ? (
          <EmptyState
            icon={<Inbox className="size-6" />}
            title="Še ni nobenega videa"
            action={
              <Button asChild>
                <Link to="/uvoz">
                  <Upload className="size-4" aria-hidden /> Na uvoz
                </Link>
              </Button>
            }
          >
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-left">
              <li>Na YouTubu odpri Watch Later in s skripto naredi export.</li>
              <li>Export uvozi tukaj (pregled pred potrditvijo).</li>
              <li>Začni z odločanjem: obdrži, mogoče, izbriši.</li>
            </ol>
          </EmptyState>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Na seznamu" value={overview.data.videos_present} />
            <Stat label="Neodločeni" value={overview.data.undecided} tone="text-undecided" />
            <Stat label="Za brisanje" value={overview.data.marked_delete} tone="text-delete" />
            <Stat label="Uvozi na čakanju" value={overview.data.pending_imports} />
          </div>
        )
      ) : null}
    </>
  );
}
