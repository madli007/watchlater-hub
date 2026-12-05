import { FileJson, ListChecks, Trash2, Upload } from 'lucide-react';
import { Link } from 'react-router';
import { Button, EmptyState, PageHeader } from '@/components/ui';
import { DECISION_LABELS } from '@wlh/domain';

const toImport = (
  <Button asChild variant="secondary">
    <Link to="/uvoz">
      <Upload className="size-4" aria-hidden /> Na uvoz
    </Link>
  </Button>
);

export function TriagePage() {
  return (
    <>
      <PageHeader title="Triage" description="Vsi videi s filtri in množičnimi dejanji." />
      <EmptyState icon={<ListChecks className="size-6" />} title="Seznam je prazen" action={toImport}>
        Ko uvoziš prvi export, tu odločaš za vsak video:{' '}
        <span className="font-medium text-keep">{DECISION_LABELS.keep}</span>,{' '}
        <span className="font-medium text-maybe">{DECISION_LABELS.maybe}</span> ali{' '}
        <span className="font-medium text-delete">{DECISION_LABELS.delete}</span>.
      </EmptyState>
    </>
  );
}

export function CleanupPage() {
  return (
    <>
      <PageHeader title="Čiščenje" description="Načrt brisanja na YouTubu in potrditev, kaj je res izbrisano." />
      <EmptyState icon={<Trash2 className="size-6" />} title="Ni ničesar za brisanje">
        Načrt nastane iz videov z odločitvijo <span className="font-medium text-delete">{DECISION_LABELS.delete}</span>, ki niso zaščiteni.
        Videi z odločitvijo »{DECISION_LABELS.keep}« ali »{DECISION_LABELS.maybe}« nikoli ne pridejo v načrt.
      </EmptyState>
    </>
  );
}

export function ImportPage() {
  return (
    <>
      <PageHeader title="Uvoz" description="Export iz skripte na YouTubu → pregled sprememb → potrditev." />
      <EmptyState icon={<FileJson className="size-6" />} title="Uvoz datotek pride v naslednji različici">
        Vsak uvoz bo pred potrditvijo pokazal nove, odstranjene in spremenjene videe. Odločitve, oznake in opombe uvoz nikoli ne spremeni.
      </EmptyState>
    </>
  );
}
