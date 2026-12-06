import { useState } from 'react';
import { KEEP_MODE_LABELS, planGroupKeep, videoCount, type KeepMode, type VideoGroup } from '@wlh/domain';
import { useData } from '@/lib/data';
import { liveMembers } from '@/lib/insights';
import { MiniVideoList } from './insights-ui';
import { Button, Dialog, Segmented } from './ui';

/** Group action "keep one, delete the rest" with a preview; one undoable action. */
export function GroupKeepDialog({ group, onClose }: { group: VideoGroup; onClose(): void }) {
  const { byId, decide } = useData();
  const [mode, setMode] = useState<KeepMode>('earliest');
  const members = liveMembers(group, byId);
  const plan = planGroupKeep({ members }, mode);
  const changes = plan.keep.length + plan.delete.length;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`»${group.title}«: obdrži enega`}
      description="Izbrani dobi »obdrži«, ostali »izbriši«. Zaščitenih in ročno odločenih ne spremenim."
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Prekliči
          </Button>
          <Button onClick={() => {
              const winner = plan.winner!.video_id;
              decide([...plan.keep, ...plan.delete].map((v) => v.video_id), (v) => ({ decision: v.video_id === winner ? 'keep' : 'delete' }), {
                label: `Skupina »${group.title}«: ${KEEP_MODE_LABELS[mode].toLowerCase()}`,
              });
              onClose();
            }} disabled={!plan.winner || !changes}>
            Potrdi ({videoCount(changes)})
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <Segmented<KeepMode>
          label="Katerega obdržim"
          value={mode}
          onChange={setMode}
          className="flex-wrap"
          options={(['earliest', 'newest', 'most_viewed'] as const).map((m) => ({ value: m, label: KEEP_MODE_LABELS[m] }))}
        />
        {!plan.winner ? (
          <p className="text-muted">Za ta način ni podatkov (številka epizode, datum objave ali število ogledov).</p>
        ) : (
          <>
            <p>
              Obdržim: <span className="font-semibold">{plan.winner.title}</span>
            </p>
            <section>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Za brisanje ({plan.delete.length})</h3>
              <MiniVideoList videos={plan.delete} limit={50} className="max-h-60 overflow-y-auto" />
            </section>
            {plan.exempt.length ? (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Ostanejo, kot so (zaščiteni ali ročno odločeni): {plan.exempt.length}</h3>
                <MiniVideoList videos={plan.exempt} limit={20} />
              </section>
            ) : null}
            {plan.unchanged.length ? <p className="text-xs text-muted">Že pravilno odločenih: {plan.unchanged.length}</p> : null}
          </>
        )}
      </div>
    </Dialog>
  );
}

