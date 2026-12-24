import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Pencil, Play, Plus, Trash2, Wand2 } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  assignTopics,
  buildGroups,
  DECISION_LABELS,
  describeRulePlan,
  emptyRuleConfig,
  normalizeTag,
  planRuleChanges,
  RULE_KIND_LABELS,
  RULE_KINDS,
  RULE_MODE_HELP,
  RULE_MODE_LABELS,
  RULE_MODES,
  ruleMatches,
  ruleUsesTopics,
  sortRules,
  validateRule,
  videoCount,
  type Rule,
  type RuleDecision,
  type RulePlan,
  type Topic,
  type TopicsOf,
  type VideoRow,
} from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { MiniVideoList, useApplyRulePlan, WordsInput } from '@/components/insights-ui';
import { ChannelMulti, MultiPicker } from '@/components/MultiPicker';
import { Alert, Button, Card, ConfirmDialog, Dialog, EmptyState, Input, Label, PageHeader, Segmented, Select, Spinner } from '@/components/ui';
import { DecisionPill } from '@/components/video';
import { deleteRule, describeError, getRules, getTopics, listGroupOverrides, saveRule } from '@/lib/api';
import { useData } from '@/lib/data';
import { overridesKey, rulesKey, topicsKey, useRules, useTopics } from '@/lib/insights';
import { cn } from '@/lib/utils';

type Draft = Omit<Rule, 'id'> & { id: string | null };

const newDraft = (): Draft => ({ id: null, name: '', kind: 'keyword', config: emptyRuleConfig(), decision: null, tag: null, mode: 'suggest', priority: 0, enabled: true });

const topicNames = (ids: readonly string[], topics: readonly Topic[]) => ids.map((id) => topics.find((t) => t.id === id)?.name ?? 'neznana tematika').join(', ');

function ruleSummary(r: Pick<Rule, 'kind' | 'config'>, topics: readonly Topic[]): string {
  const c = r.config;
  const parts: string[] = [];
  if (r.kind === 'channel') parts.push(`kanali: ${c.channels.map((k) => c.channelLabels[k] ?? k).join(', ')}`);
  else {
    if (c.keywords.length) parts.push(`besede: ${c.keywords.join(', ')}`);
    if (c.negative.length) parts.push(`brez: ${c.negative.join(', ')}`);
    if (c.topics.length) parts.push(`tematika: ${topicNames(c.topics, topics)}`);
    if (c.channels.length) parts.push(`le kanali: ${c.channels.map((k) => c.channelLabels[k] ?? k).join(', ')}`);
    if (c.tags.length) parts.push(`oznake (${c.tagLogic === 'and' ? 'vse' : 'katera koli'}): ${c.tags.join(', ')}`);
  }
  return parts.join(' · ') || '–';
}

export function RulesPage() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const { videos, loading } = useData();
  const rules = useRules();
  const { topics, assignment, ready: topicsReady } = useTopics();
  const { topicsOf } = assignment;
  const applyPlan = useApplyRulePlan();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [applying, setApplying] = useState<{ rule: Rule; plan: RulePlan; revision: string } | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const [busy, setBusy] = useState(false);
  const present = useMemo(() => videos.filter((v) => v.present), [videos]);
  const sorted = useMemo(() => sortRules(rules.data?.rules ?? []), [rules.data]);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: rulesKey(session?.userId) });

  // Matches and conflicts of all enabled rules on the current list (as "Uporabi na obstoječih" would see them).
  const overview = useMemo(() => {
    const enabled = sorted.filter((r) => r.enabled);
    return planRuleChanges(present, enabled, { kind: 'manual', ruleIds: new Set(enabled.map((r) => r.id)) }, topicsOf);
  }, [present, sorted, topicsOf]);

  /**
   * Fresh rules first, then what they depend on: if a topic changes in between, the revision is the
   * older one and the server rejects the write, never the other way round.
   */
  async function openApply(id: string) {
    const uid = session?.userId;
    try {
      const state = await queryClient.fetchQuery({ queryKey: rulesKey(uid), queryFn: () => getRules(backend), staleTime: 0 });
      const rule = state.rules.find((r) => r.id === id);
      if (!rule) {
        toast.warning('Tega pravila ni več.');
        return;
      }
      let fresh: TopicsOf | undefined;
      if (state.rules.some(ruleUsesTopics)) {
        const [t, groupOverrides] = await Promise.all([
          queryClient.fetchQuery({ queryKey: topicsKey(uid), queryFn: () => getTopics(backend), staleTime: 0 }),
          queryClient.fetchQuery({ queryKey: overridesKey(uid), queryFn: () => listGroupOverrides(backend), staleTime: 0 }),
        ]);
        fresh = assignTopics(present, t.topics, t.overrides, buildGroups(present, groupOverrides)).topicsOf;
      }
      setApplying({ rule, plan: planRuleChanges(present, sortRules(state.rules), { kind: 'manual', ruleIds: new Set([id]) }, fresh), revision: state.revision });
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  async function toggle(rule: Rule) {
    try {
      await saveRule(backend, { ...rule, enabled: !rule.enabled });
      await invalidate();
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  async function remove(rule: Rule) {
    setBusy(true);
    try {
      await deleteRule(backend, rule.id);
      toast.success(`Pravilo »${rule.name}« izbrisano. Odločitve, ki jih je že postavilo, ostanejo.`);
      await invalidate();
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Pravila"
        description="Samodejne oznake in odločitve po ključnih besedah, kanalih ali oznakah. Pravilo nikoli ne povozi ročne odločitve ali zaščitenega videa."
        actions={
          <Button onClick={() => setDraft(newDraft())}>
            <Plus className="size-4" aria-hidden /> Novo pravilo
          </Button>
        }
      />
      {rules.isPending || loading || !topicsReady ? <Spinner /> : null}
      {rules.isError ? <Alert tone="danger" title="Pravil ni bilo mogoče naložiti">{describeError(rules.error)}</Alert> : null}
      {rules.data && !sorted.length ? (
        <EmptyState icon={<Wand2 className="size-6" />} title="Še ni pravil" action={<Button onClick={() => setDraft(newDraft())}>Ustvari prvo pravilo</Button>}>
          Primer: vse z »trailer« v naslovu dobi oznako »napovednik« in odločitev »izbriši«, ob vsakem uvozu.
        </EmptyState>
      ) : null}

      {sorted.length ? (
        <div className="space-y-3">
          {overview.conflicts.length ? (
            <Alert tone="warning" title={`Spori med pravili: ${videoCount(overview.conflicts.length)}`}>
              Več pravil želi različno odločitev. Zmaga pravilo z višjo prednostjo (pri enaki starejše).
              <details className="mt-2">
                <summary className="cursor-pointer text-text">Pokaži spore</summary>
                <ul className="mt-2 space-y-1 text-xs">
                  {overview.conflicts.slice(0, 30).map((c) => (
                    <li key={c.video_id}>
                      <span className="font-medium text-text">{c.title || c.video_id}</span>:{' '}
                      {c.rules.map((r) => `${r.name} → ${r.decision ? DECISION_LABELS[r.decision] : '–'}${r.id === c.winner ? ' (zmaga)' : ''}`).join('; ')}
                    </li>
                  ))}
                </ul>
              </details>
            </Alert>
          ) : null}
          <ul className="space-y-2" aria-label="Pravila po prednosti">
            {sorted.map((r) => {
              const matched = overview.matched.get(r.id) ?? 0;
              return (
                <li key={r.id}>
                  <Card className={cn('flex flex-wrap items-start gap-3 p-4', !r.enabled && 'opacity-60')}>
                    <label className="flex min-h-9 items-center" title={r.enabled ? 'Vklopljeno' : 'Izklopljeno'}>
                      <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={r.enabled} onChange={() => void toggle(r)} aria-label={`Pravilo ${r.name} vklopljeno`} />
                    </label>
                    {/* basis: on narrow screens the buttons wrap below instead of squeezing the text */}
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        {r.name}
                        {r.decision ? <DecisionPill decision={r.decision} /> : null}
                        {r.tag ? <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] text-accent">#{r.tag}</span> : null}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {RULE_KIND_LABELS[r.kind]} · {ruleSummary(r, topics)}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {RULE_MODE_LABELS[r.mode]} · prednost {r.priority} ·{' '}
                        <Link className="underline" to={r.tag ? `/triage?tag=${encodeURIComponent(r.tag)}` : '/triage'}>
                          ujema se {videoCount(matched)}
                        </Link>
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="secondary" onClick={() => void openApply(r.id)}>
                        <Play className="size-3.5" aria-hidden /> Uporabi na obstoječih
                      </Button>
                      <Button size="iconSm" variant="ghost" aria-label={`Uredi ${r.name}`} onClick={() => setDraft({ ...r })}>
                        <Pencil className="size-4" aria-hidden />
                      </Button>
                      <Button size="iconSm" variant="ghost" aria-label={`Izbriši ${r.name}`} onClick={() => setRemoving(r)}>
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted">
            Pravila z načinom »{RULE_MODE_LABELS.apply_undecided}« ali »{RULE_MODE_LABELS.always}« se izvedejo ob vsakem uvozu; pregled uvoza pokaže, kaj bodo naredila. Ročna odločitev
            video za vedno vzame pravilom.
          </p>
        </div>
      ) : null}

      {draft ? (
        <RuleEditor
          key={draft.id ?? 'new'}
          initial={draft}
          others={sorted.filter((r) => r.id !== draft.id)}
          videos={present}
          topics={topics}
          topicsOf={topicsOf}
          onClose={() => setDraft(null)}
          onSaved={async () => {
            setDraft(null);
            await invalidate();
          }}
        />
      ) : null}

      <ApplyDialog
        state={applying}
        onClose={() => setApplying(null)}
        onConfirm={async () => {
          if (!applying) return;
          setBusy(true);
          const ok = await applyPlan(applying.plan, applying.revision, `Pravilo »${applying.rule.name}«`);
          setBusy(false);
          if (ok) setApplying(null);
          else setApplying(null);
        }}
        busy={busy}
      />

      <ConfirmDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title={`Izbrišem pravilo »${removing?.name ?? ''}«?`} confirmLabel="Izbriši" danger busy={busy} onConfirm={() => removing && void remove(removing)}>
        Videi, ki jih je pravilo že odločilo ali označilo, ostanejo takšni (razveljaviš jih v Zgodovini).
      </ConfirmDialog>
    </>
  );
}

function ApplyDialog({ state, onClose, onConfirm, busy }: { state: { rule: Rule; plan: RulePlan } | null; onClose(): void; onConfirm(): void; busy: boolean }) {
  const plan = state?.plan;
  return (
    <Dialog
      open={!!state}
      onOpenChange={(o) => !o && onClose()}
      title={`Uporabi »${state?.rule.name ?? ''}« na obstoječih`}
      description="Predogled je točno to, kar se zapiše. Dejanje je eno v Zgodovini in ga lahko razveljaviš."
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Prekliči
          </Button>
          <Button onClick={onConfirm} disabled={busy || !plan?.changes.length}>
            Potrdi ({describeRulePlan(plan ?? emptyPlan)})
          </Button>
        </>
      }
    >
      {plan ? <PlanPreview plan={plan} /> : null}
    </Dialog>
  );
}

const emptyPlan: RulePlan = { changes: [], matched: new Map(), decisions: [], tagged: 0, conflicts: [], skippedManual: [], skippedProtected: [] };

export function PlanPreview({ plan }: { plan: RulePlan }) {
  const decided = plan.decisions.map((d) => d.video);
  const toById = new Map(plan.decisions.map((d) => [d.video.video_id, d]));
  return (
    <div className="space-y-3 text-sm">
      <p>
        <span className="font-medium">{describeRulePlan(plan)}</span>
        {plan.skippedManual.length ? <span className="text-muted"> · ročno odločenih ne spremeni: {plan.skippedManual.length}</span> : null}
        {plan.skippedProtected.length ? <span className="text-muted"> · zaščitenih: {plan.skippedProtected.length}</span> : null}
      </p>
      {plan.conflicts.length ? (
        <Alert tone="warning" title={`Spori: ${videoCount(plan.conflicts.length)}`}>
          {plan.conflicts.slice(0, 5).map((c) => (
            <p key={c.video_id} className="truncate text-xs">
              {c.title}: {c.rules.map((r) => `${r.name} → ${r.decision ? DECISION_LABELS[r.decision] : '–'}`).join(', ')}
            </p>
          ))}
        </Alert>
      ) : null}
      {decided.length ? (
        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Nove odločitve</h3>
          <MiniVideoList videos={decided} limit={40} detail={(v) => <>→ {DECISION_LABELS[toById.get(v.video_id)!.to]} ({toById.get(v.video_id)!.rule.name})</>} className="max-h-72 overflow-y-auto" />
        </section>
      ) : null}
    </div>
  );
}

function RuleEditor({ initial, others, videos, topics, topicsOf, onClose, onSaved }: { initial: Draft; others: Rule[]; videos: VideoRow[]; topics: Topic[]; topicsOf: TopicsOf; onClose(): void; onSaved(): Promise<void> }) {
  const { backend } = useAuth();
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const setConfig = <K extends keyof Rule['config']>(k: K, v: Rule['config'][K]) => setD((x) => ({ ...x, config: { ...x.config, [k]: v } }));
  const problems = validateRule({ ...d, tag: d.tag });
  const deferred = useDeferredValue(d);

  // Live preview: what this rule matches now and what "Uporabi na obstoječih" would do.
  const preview = useMemo(() => {
    const rule: Rule = { ...deferred, id: deferred.id ?? '00000000-0000-4000-8000-000000000000', tag: deferred.tag ? normalizeTag(deferred.tag) || null : null };
    if (validateRule(rule).some((p) => !p.startsWith('Pravilo potrebuje ime') && !p.startsWith('Pravilo mora'))) return null;
    const matches = videos.filter((v) => ruleMatches(rule, v, topicsOf));
    const plan = planRuleChanges(videos, [...others.filter((r) => r.enabled), rule], { kind: 'manual', ruleIds: new Set([rule.id]) }, topicsOf);
    return { matches, plan };
  }, [deferred, videos, others, topicsOf]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const { id, ...rest } = d;
      // Only the keyword kind reads topics; a leftover would block deleting the topic.
      const config = d.kind === 'keyword' ? d.config : { ...d.config, topics: [] };
      await saveRule(backend, { ...(id ? { id } : {}), ...rest, config, tag: d.tag ? normalizeTag(d.tag) || null : null });
      toast.success(`Pravilo »${d.name.trim()}« shranjeno.`);
      await onSaved();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={initial.id ? 'Uredi pravilo' : 'Novo pravilo'}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Prekliči
          </Button>
          <Button onClick={() => void save()} disabled={busy || problems.length > 0}>
            <Check className="size-4" aria-hidden /> Shrani
          </Button>
        </>
      }
    >
      <form
        className="grid gap-4 lg:grid-cols-[1fr_1fr]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problems.length) void save();
        }}
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="rule-name">Ime</Label>
            <Input id="rule-name" value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={100} placeholder="npr. Napovedniki" autoFocus />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium">Vrsta</p>
            <Segmented label="Vrsta pravila" value={d.kind} onChange={(k) => set('kind', k)} options={RULE_KINDS.map((k) => ({ value: k, label: RULE_KIND_LABELS[k] }))} />
          </div>
          {d.kind === 'keyword' ? (
            <>
              <div className="space-y-1">
                <Label htmlFor="rule-kw">Ključne besede (katera koli, ločene z vejico)</Label>
                <WordsInput id="rule-kw" value={d.config.keywords} onChange={(v) => setConfig('keywords', v)} placeholder="trailer, napovednik, react*" />
                <p className="text-xs text-muted">Cele besede ali fraze v naslovu, kanalu ali oznakah; »react*« ujame začetek besede.</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="rule-neg">Izključi, če vsebuje</Label>
                <WordsInput id="rule-neg" value={d.config.negative} onChange={(v) => setConfig('negative', v)} placeholder="live, v živo" />
              </div>
            </>
          ) : null}
          {d.kind === 'keyword' && (topics.length || d.config.topics.length) ? (
            <MultiPicker
              label={d.config.keywords.length ? 'Samo v tematikah (neobvezno, katera koli)' : 'Tematike (katera koli; dovolj tudi brez besed)'}
              options={topics.map((t) => ({ key: t.id, label: t.name }))}
              value={d.config.topics}
              nameOf={(id) => topicNames([id], topics)}
              placeholder="Išči tematiko …"
              empty="Ni take tematike."
              removeLabel="Odstrani tematiko"
              onToggle={(id) => setConfig('topics', d.config.topics.includes(id) ? d.config.topics.filter((t) => t !== id) : [...d.config.topics, id])}
            />
          ) : null}
          {d.kind !== 'tag' ? (
            <ChannelMulti
              videos={videos}
              value={d.config.channels}
              labels={d.config.channelLabels}
              onChange={(channels, channelLabels) => setD((x) => ({ ...x, config: { ...x.config, channels, channelLabels } }))}
              label={d.kind === 'channel' ? 'Kanali' : 'Samo na kanalih (neobvezno)'}
            />
          ) : null}
          <div className="space-y-1">
            <Label htmlFor="rule-tags">{d.kind === 'tag' ? 'Oznake' : 'Samo z oznakami (neobvezno)'}</Label>
            <WordsInput id="rule-tags" value={d.config.tags} onChange={(v) => setConfig('tags', v)} placeholder="tutorial, glasba" />
            {d.config.tags.length > 1 ? (
              <Segmented
                label="Povezava oznak"
                value={d.config.tagLogic}
                onChange={(v) => setConfig('tagLogic', v)}
                options={[
                  { value: 'or', label: 'katera koli (ali)' },
                  { value: 'and', label: 'vse (in)' },
                ]}
              />
            ) : null}
          </div>
          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="sr-only">Izid</legend>
            <div className="space-y-1">
              <Label htmlFor="rule-decision">Odločitev</Label>
              <Select id="rule-decision" value={d.decision ?? ''} onChange={(e) => set('decision', (e.target.value || null) as RuleDecision | null)}>
                <option value="">brez (samo oznaka)</option>
                <option value="keep">{DECISION_LABELS.keep}</option>
                <option value="maybe">{DECISION_LABELS.maybe}</option>
                <option value="delete">{DECISION_LABELS.delete}</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-tag">Oznaka pravila</Label>
              <Input id="rule-tag" value={d.tag ?? ''} onChange={(e) => set('tag', e.target.value || null)} maxLength={50} placeholder="npr. napovednik" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-mode">Način</Label>
              <Select id="rule-mode" value={d.mode} onChange={(e) => set('mode', e.target.value as Rule['mode'])}>
                {RULE_MODES.map((m) => (
                  <option key={m} value={m}>
                    {RULE_MODE_LABELS[m]}
                  </option>
                ))}
              </Select>
              <p className="text-xs text-muted">{RULE_MODE_HELP[d.mode]}</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-prio">Prednost (višja zmaga)</Label>
              <Input id="rule-prio" type="number" min={-1000} max={1000} value={d.priority} onChange={(e) => set('priority', Math.max(-1000, Math.min(1000, Math.round(Number(e.target.value) || 0))))} />
            </div>
          </fieldset>
          {problems.length ? (
            <ul className="space-y-0.5 text-xs text-muted" aria-live="polite">
              {problems.map((p) => (
                <li key={p}>• {p}</li>
              ))}
            </ul>
          ) : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}
        </div>

        <section aria-label="Predogled pravila" className="min-w-0 space-y-2 rounded-lg border border-border p-3">
          <h3 className="text-sm font-semibold">Predogled na trenutnem seznamu</h3>
          {preview ? (
            <>
              <p className="text-sm" aria-live="polite">
                Ujema se <span className="font-semibold">{videoCount(preview.matches.length)}</span>. Ob »Uporabi na obstoječih«: {describeRulePlan(preview.plan)}
                {preview.plan.skippedManual.length ? `, ročno odločenih ostane ${preview.plan.skippedManual.length}` : ''}
                {preview.plan.skippedProtected.length ? `, zaščitenih ${preview.plan.skippedProtected.length}` : ''}.
              </p>
              {preview.plan.conflicts.length ? (
                <p className="flex items-center gap-1 text-xs text-maybe">
                  <AlertTriangle className="size-3.5" aria-hidden /> Spor z drugimi pravili pri {videoCount(preview.plan.conflicts.length)}.
                </p>
              ) : null}
              <MiniVideoList videos={preview.matches} limit={25} className="max-h-96 overflow-y-auto" empty="Noben video se ne ujema." />
            </>
          ) : (
            <p className="text-sm text-muted">Dopolni pogoje, da vidiš ujemanja.</p>
          )}
        </section>
      </form>
    </Dialog>
  );
}
