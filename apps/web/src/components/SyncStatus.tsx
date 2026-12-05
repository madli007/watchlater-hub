import { AlertTriangle, CheckCircle2, CloudOff, Loader2, LogIn } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { DECISION_LABELS, type DecisionPatch } from '@wlh/domain';
import type { ServerUserState } from '@/lib/api';
import { useData, useQueueSnapshot } from '@/lib/data';
import { cn } from '@/lib/utils';
import { Button, Dialog } from './ui';

/** Save state of the decision queue: "Vse shranjeno", "Shranjujem …", offline with N unsaved, expired session. */
export function SyncStatus({ className }: { className?: string }) {
  const snapshot = useQueueSnapshot();
  const n = snapshot.unsavedVideos;
  let icon = <CheckCircle2 className="size-4 text-keep" aria-hidden />;
  let text = 'Vse shranjeno';
  if (snapshot.status === 'offline') {
    icon = <CloudOff className="size-4 text-maybe" aria-hidden />;
    text = `Brez povezave — ${n} neshranjenih`;
  } else if (snapshot.status === 'auth') {
    icon = <LogIn className="size-4 text-delete" aria-hidden />;
    text = `Seja je potekla — ${n} neshranjenih`;
  } else if (snapshot.pending.length) {
    icon = <Loader2 className="size-4 animate-spin text-muted" aria-hidden />;
    text = `Shranjujem … (${n})`;
  }
  if (snapshot.conflicts.length) {
    icon = <AlertTriangle className="size-4 text-maybe" aria-hidden />;
    text = `Spori: ${snapshot.conflicts.length}`;
  }
  return (
    <Link to="/zgodovina" role="status" aria-live="polite" className={cn('flex items-center gap-2 text-xs text-muted hover:text-text', className)}>
      {icon}
      <span>{text}</span>
    </Link>
  );
}

function describeState(s: ServerUserState | DecisionPatch | null): string {
  if (!s) return 'video ne obstaja več';
  const parts: string[] = [];
  if (s.decision) parts.push(DECISION_LABELS[s.decision]);
  if (s.protected !== undefined) parts.push(s.protected ? 'zaščiten' : 'brez zaščite');
  if ('add_tags' in s && s.add_tags?.length) parts.push(`+ oznake ${s.add_tags.join(', ')}`);
  if ('remove_tags' in s && s.remove_tags?.length) parts.push(`− oznake ${s.remove_tags.join(', ')}`);
  if (s.tags?.length) parts.push(`oznake ${s.tags.join(', ')}`);
  if (s.note) parts.push(`opomba »${s.note.length > 40 ? s.note.slice(0, 40) + '…' : s.note}«`);
  return parts.join(' · ') || 'brez sprememb';
}

/** Opens by itself when another device changed videos this tab tried to change. Never overwrites silently. */
export function ConflictDialog() {
  const { queue, byId } = useData();
  const snapshot = useQueueSnapshot();
  const [dismissedAt, setDismissedAt] = useState(-1);
  const conflicts = snapshot.conflicts;
  const open = conflicts.length > 0 && dismissedAt !== conflicts.length;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && setDismissedAt(conflicts.length)}
      title="Spor: video je bil spremenjen drugje"
      description="Drug zavihek ali naprava je medtem shranila drugačno stanje. Izberi, katero velja."
      wide
      footer={
        <>
          <Button variant="secondary" onClick={() => queue.resolveWithServer()}>
            Obdrži s strežnika
          </Button>
          <Button onClick={() => queue.resolveWithMine()}>Uporabi moje</Button>
        </>
      }
    >
      <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto text-sm">
        {conflicts.map((c) => (
          <li key={c.id + c.video_id} className="py-2">
            <p className="truncate font-medium">{byId.get(c.video_id)?.title ?? c.video_id}</p>
            <p className="text-xs text-muted">Moje: {describeState(c.mine)}</p>
            <p className="text-xs text-muted">Strežnik: {describeState(c.server)}</p>
            <div className="mt-1 flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => queue.resolveWithServer([c.video_id])}>
                Strežnik
              </Button>
              <Button size="sm" variant="ghost" onClick={() => queue.resolveWithMine([c.video_id])} disabled={!c.server}>
                Moje
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
