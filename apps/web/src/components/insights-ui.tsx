import { useQueryClient } from '@tanstack/react-query';
import { ListPlus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { addToPlan, channelLabel, formatDuration, ruleChangesPayload, type GroupOverride, type RulePlan, type VideoRow, videoCount } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { applyRuleChangesRpc, deleteGroupOverride, describeError, isRulesChanged, saveGroupOverride, saveWatchPlan } from '@/lib/api';
import { overviewKey, useData, videosKey } from '@/lib/data';
import { activityKey, overridesKey, plansKey, rulesKey, usePlans } from '@/lib/insights';
import { cn } from '@/lib/utils';
import { Button, Dialog, Input, Label, Select } from './ui';
import { DecisionPill } from './video';

/** Comma separated words ↔ list (keywords, tags). */
export function WordsInput({ id, value, onChange, placeholder }: { id: string; value: string[]; onChange(v: string[]): void; placeholder?: string }) {
  const [text, setText] = useState(value.join(', '));
  const [prev, setPrev] = useState(value);
  if (prev !== value && value.join(', ') !== text.split(',').map((s) => s.trim()).filter(Boolean).join(', ')) {
    setPrev(value);
    setText(value.join(', '));
  }
  return (
    <Input
      id={id}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        const list = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
        setPrev(list);
        onChange(list);
      }}
    />
  );
}

/** Short list of videos for previews (first `limit`, then "… in še N"). */
export function MiniVideoList({ videos, limit = 30, detail, empty = 'Nič.', className }: { videos: readonly VideoRow[]; limit?: number; detail?(v: VideoRow): ReactNode; empty?: string; className?: string }) {
  return (
    <ul className={cn('divide-y divide-border text-sm', className)}>
      {videos.slice(0, limit).map((v) => (
        <li key={v.video_id} className="flex items-center gap-2 py-1.5">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{v.title || <span className="text-muted">(brez naslova)</span>}</p>
            <p className="truncate text-xs text-muted">
              {channelLabel(v)} · {formatDuration(v.duration_s)}
              {detail ? <> · {detail(v)}</> : null}
            </p>
          </div>
          <DecisionPill decision={v.decision} className="shrink-0" />
        </li>
      ))}
      {!videos.length ? <li className="py-2 text-muted">{empty}</li> : null}
      {videos.length > limit ? <li className="py-2 text-xs text-muted">… in še {(videos.length - limit).toLocaleString('sl-SI')}</li> : null}
    </ul>
  );
}

/** Writes a rule plan (preview = what is written) as one undoable action. */
export function useApplyRulePlan() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const { undo } = useData();
  const uid = session?.userId;
  return async (plan: RulePlan, revision: string, label: string): Promise<boolean> => {
    try {
      const res = await applyRuleChangesRpc(backend, crypto.randomUUID(), label, revision, ruleChangesPayload(plan.changes));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: videosKey(uid) }),
        queryClient.invalidateQueries({ queryKey: overviewKey(uid) }),
        queryClient.invalidateQueries({ queryKey: ['actions', uid] }),
        queryClient.invalidateQueries({ queryKey: activityKey(uid) }),
      ]);
      const skipped = res.skipped.length ? ` Preskočeno: ${videoCount(res.skipped.length)} (medtem odločeni ročno).` : '';
      if (res.action_id) {
        const actionId = res.action_id;
        toast.success(`${label}: spremenjenih ${videoCount(res.changed)}.${skipped}`, { duration: 8000, action: { label: 'Razveljavi', onClick: () => undo(actionId, label) } });
      } else toast.info(`${label}: nič za spremeniti.${skipped}`);
      return true;
    } catch (e) {
      if (isRulesChanged(e)) {
        toast.warning('Pravila ali tematike so se medtem spremenile (drug zavihek ali naprava). Nič ni zapisano; odpri predogled znova.');
        await queryClient.invalidateQueries({ queryKey: rulesKey(uid) });
      } else toast.error(describeError(e));
      return false;
    }
  };
}

/** "Dodaj v plan": an existing plan or a new one. Already planned videos stay where they are. */
export function AddToPlanDialog({ open, onOpenChange, videoIds, onDone }: { open: boolean; onOpenChange(o: boolean): void; videoIds: readonly string[]; onDone?(): void }) {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const plans = usePlans();
  const [planId, setPlanId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const target = plans.data?.find((p) => p.id === planId);
  const creating = !target;

  async function submit() {
    setBusy(true);
    try {
      if (target) {
        const items = addToPlan(target, videoIds);
        await saveWatchPlan(backend, { id: target.id, name: target.name, budget_minutes: target.budget_minutes, items });
        toast.success(`Dodano v plan »${target.name}«: ${videoCount(items.length - target.items.length)}.`);
      } else {
        const n = name.trim();
        await saveWatchPlan(backend, { name: n, budget_minutes: 60, items: addToPlan({ items: [] }, videoIds) });
        toast.success(`Nov plan »${n}« z ${videoCount(videoIds.length)}.`, { action: { label: 'Odpri', onClick: () => (location.hash = '#/plani') } });
      }
      await queryClient.invalidateQueries({ queryKey: plansKey(session?.userId) });
      onOpenChange(false);
      setName('');
      onDone?.();
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Dodaj v plan (${videoCount(videoIds.length)})`}
      sheet
      footer={
        <Button onClick={() => void submit()} disabled={busy || (creating && !name.trim()) || !videoIds.length}>
          <ListPlus className="size-4" aria-hidden /> {creating ? 'Ustvari plan' : 'Dodaj'}
        </Button>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="plan-target">Plan</Label>
          <Select id="plan-target" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            <option value="">Nov plan …</option>
            {(plans.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.items.length})
              </option>
            ))}
          </Select>
        </div>
        {creating ? (
          <div className="space-y-1">
            <Label htmlFor="plan-name">Ime novega plana</Label>
            <Input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="npr. Vikend" autoFocus />
          </div>
        ) : null}
        <p className="text-xs text-muted">
          Plani so v <Link to="/plani" className="underline">Planih</Link>: vrstni red, proračun časa, povezave za YouTube.
        </p>
      </form>
    </Dialog>
  );
}

/** Group corrections (merge/split/exclude/alias): saved on the server, grouping is recomputed locally. */
export function useGroupOverrideActions() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  // The rules revision covers group corrections when a rule uses a topic (series).
  const invalidate = () =>
    Promise.all([queryClient.invalidateQueries({ queryKey: overridesKey(session?.userId) }), queryClient.invalidateQueries({ queryKey: rulesKey(session?.userId) })]);
  return {
    async save(kind: 'merge' | 'split' | 'exclude' | 'alias', payload: Record<string, unknown>, message: string): Promise<boolean> {
      try {
        const res = await saveGroupOverride(backend, kind, payload);
        await invalidate();
        toast.success(message, {
          action: {
            label: 'Razveljavi',
            onClick: () =>
              void deleteGroupOverride(backend, res.id)
                .then(invalidate)
                .catch((e: unknown) => toast.error(describeError(e))),
          },
        });
        return true;
      } catch (e) {
        toast.error(describeError(e));
        return false;
      }
    },
    async remove(id: string): Promise<void> {
      try {
        await deleteGroupOverride(backend, id);
        await invalidate();
        toast.success('Popravek odstranjen.');
      } catch (e) {
        toast.error(describeError(e));
      }
    },
  };
}

export const OVERRIDE_LABELS: Record<GroupOverride['kind'], string> = { merge: 'Združeno', split: 'Ločeno', exclude: 'Izločeno iz skupin', alias: 'Vzdevek serije' };

export function overrideText(o: GroupOverride): string {
  if (o.kind === 'alias') return `»${o.payload.from ?? ''}« = »${o.payload.to ?? ''}«`;
  return `${o.payload.title ? `»${o.payload.title}« · ` : ''}${videoCount(o.payload.video_ids?.length ?? 0)}`;
}

