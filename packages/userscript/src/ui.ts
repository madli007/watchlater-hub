import { videoCount, type ExportV2 } from '@wlh/domain';
import { DEFAULT_SETTINGS, Executor, createRun, estimate, formatDuration, remaining, type DeleteRun } from './execute';
import { buildExport, checkExport, downloadJson, exportFileName, exportWarnings, type ScriptWarning } from './export';
import { healthCheck } from './extract';
import type { Settings, Store } from './gm';
import { HubError, createHub, type Transport } from './hub';
import { loadAll, type LoadResult } from './load';
import { detectLocale } from './locale';
import { planFromFile, planFromHub, type Plan } from './plan';
import { buildReconciliationReport, reportFileName, type ReconciliationReport } from './reconcile';

export type Env = {
  doc: Document;
  version: string;
  store: Store;
  transport: Transport;
  wait(ms: number): Promise<void>;
  now(): number;
  random(): number;
  visible(el: Element): boolean;
  isWatchLaterPage(): boolean;
  today(): string;
  newId(): string;
};

type Tone = 'info' | 'ok' | 'warn' | 'error';
type Busy = null | 'loading' | 'sending' | 'plan' | 'preparing' | 'deleting' | 'reconciling' | 'report';

type State = {
  collapsed: boolean;
  busy: Busy;
  status: string;
  tone: Tone;
  progress: { value: number; max: number | null } | null;
  exported: { exp: ExportV2; warnings: ScriptWarning[]; load: LoadResult } | null;
  sent: string | null;
  sendFailed: boolean;
  plan: Plan | null;
  confirm: { run: DeleteRun; expected: string } | null;
  run: DeleteRun | null;
  report: { report: ReconciliationReport; requestId: string; sent: boolean } | null;
  settingsOpen: boolean;
};

const fmt = (n: number) => n.toLocaleString('sl-SI');

const CSS = `
:host { all: initial; }
.panel { position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; width: 380px; max-height: calc(100vh - 32px); overflow: auto;
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #e8eaf0; background: #12151c; border: 1px solid #2a2f3a;
  border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.45); }
.panel.collapsed { width: auto; }
header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #2a2f3a; }
header strong { flex: 1; font-size: 14px; }
header small { color: #8b93a7; font-weight: normal; }
section { padding: 10px 12px; border-bottom: 1px solid #2a2f3a; }
section:last-child { border-bottom: 0; }
h3 { margin: 0 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #8b93a7; }
p { margin: 4px 0; }
.status { white-space: pre-line; padding: 8px 12px; }
.status.ok { color: #6ee7a8; } .status.warn { color: #fbbf24; } .status.error { color: #f87171; }
.row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
button { font: inherit; min-height: 32px; padding: 4px 10px; border-radius: 8px; border: 1px solid #343a48; background: #1c212b; color: inherit; cursor: pointer; }
button:hover:not(:disabled) { background: #252b37; }
button.primary { background: #3b82f6; border-color: #3b82f6; color: white; }
button.danger { background: #b91c1c; border-color: #b91c1c; color: white; }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, input:focus-visible { outline: 2px solid #93c5fd; outline-offset: 1px; }
input { font: inherit; width: 100%; box-sizing: border-box; min-height: 32px; padding: 4px 8px; border-radius: 8px; border: 1px solid #343a48; background: #0b0d12; color: inherit; }
label { display: block; margin-top: 6px; color: #b4bbcc; }
progress { width: 100%; height: 8px; }
ul { margin: 4px 0; padding-left: 18px; }
.muted { color: #8b93a7; }
.warn { color: #fbbf24; }
.hint { background: #1a1f29; border-radius: 8px; padding: 6px 8px; color: #b4bbcc; }
`;

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'className') el.className = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** The floating panel on the Watch Later page (Shadow DOM, so YouTube's styles do not leak in). */
export function mountPanel(env: Env): { destroy(): void } {
  const { doc } = env;
  const host = h(doc, 'div', { id: 'wlh-userscript' });
  const root = host.attachShadow({ mode: 'open' });
  doc.body.append(host);

  const stored = env.store.run();
  const state: State = {
    collapsed: false,
    busy: null,
    status: stored ? describeRun(stored) : 'Pripravljeno.',
    tone: 'info',
    progress: null,
    exported: null,
    sent: null,
    sendFailed: false,
    plan: null,
    confirm: null,
    run: stored,
    report: null,
    settingsOpen: !env.store.settings().token,
  };
  let executor: Executor | null = null;
  let stopLoading = false;

  const set = (patch: Partial<State>) => {
    Object.assign(state, patch);
    render();
  };
  const say = (status: string, tone: Tone = 'info') => set({ status, tone });
  const clock = { wait: env.wait, now: env.now };

  function hub() {
    const s = env.store.settings();
    if (!s.hubUrl || !s.token) throw new HubError(0, 'V nastavitvah skripte vpiši naslov huba in žeton.');
    return createHub({ baseUrl: s.hubUrl, token: s.token, transport: env.transport, wait: env.wait, newId: env.newId });
  }

  function load(label: string) {
    stopLoading = false;
    const { locale } = detectLocale(doc);
    return loadAll(doc, locale, clock, {
      shouldStop: () => stopLoading,
      onProgress: (p) => {
        state.progress = { value: p.loaded, max: p.reportedTotal };
        state.status = `${label}: ${fmt(p.loaded)}${p.reportedTotal ? ` / ${fmt(p.reportedTotal)}` : ''}${p.loading ? ' …' : ''}`;
        renderStatus();
      },
    });
  }

  // ---------------------------------------------------------------- export
  async function doExport() {
    set({ busy: 'loading', exported: null, sent: null, sendFailed: false, tone: 'info' });
    try {
      const { locale, lang } = detectLocale(doc);
      const result = await load('Nalagam seznam');
      const health = healthCheck(result.videos);
      if (!health.ok) return set({ busy: null, progress: null, status: health.message, tone: 'error' });
      const exp = buildExport(result, { exportedAt: new Date(env.now()).toISOString(), locale, lang, version: env.version });
      const check = checkExport(exp);
      if (!check.ok) return set({ busy: null, progress: null, status: check.error, tone: 'error' });
      const warnings = exportWarnings(result, locale);
      set({
        busy: null,
        progress: null,
        exported: { exp, warnings, load: result },
        status: `Pripravljenih ${fmt(exp.videos.length)} videov${result.reportedTotal ? ` (YouTube navaja ${fmt(result.reportedTotal)})` : ''}. Pošlji v hub ali prenesi JSON.`,
        tone: warnings.length ? 'warn' : 'ok',
      });
    } catch (e) {
      set({ busy: null, progress: null, status: `Nalaganje ni uspelo: ${e instanceof Error ? e.message : String(e)}`, tone: 'error' });
    }
  }

  async function doSend() {
    const data = state.exported;
    if (!data) return;
    set({ busy: 'sending', sendFailed: false, progress: { value: 0, max: data.exp.videos.length } });
    try {
      const id = await hub().sendExport(data.exp, data.warnings, (sent, total) => {
        state.progress = { value: sent, max: total };
        state.status = `Pošiljam v hub: ${fmt(sent)} / ${fmt(total)}`;
        renderStatus();
      });
      set({ busy: null, progress: null, sent: id, status: 'Poslano. V hubu odpri Uvoz: »Nov uvoz iz skripte čaka na pregled«.', tone: 'ok' });
    } catch (e) {
      set({
        busy: null,
        progress: null,
        sendFailed: true,
        status: `${e instanceof Error ? e.message : String(e)}\nIzvoz ni izgubljen: prenesi ga kot JSON in ga uvozi v hubu ročno.`,
        tone: 'error',
      });
    }
  }

  // ---------------------------------------------------------------- deletion
  async function fetchPlan() {
    set({ busy: 'plan', plan: null, confirm: null });
    try {
      const p = await hub().getPlan();
      if (!p) return set({ busy: null, status: 'V hubu ni odobrenega načrta čiščenja.', tone: 'warn' });
      const plan = planFromHub(p);
      set({ busy: null, plan, status: describePlan(plan), tone: 'info' });
    } catch (e) {
      set({ busy: null, status: e instanceof Error ? e.message : String(e), tone: 'error' });
    }
  }

  async function readPlanFile(file: File | undefined) {
    if (!file) return;
    try {
      const res = planFromFile(JSON.parse(await file.text()));
      if (!res.ok) return say(res.error, 'error');
      set({ plan: res.plan, confirm: null, status: describePlan(res.plan), tone: 'info' });
    } catch {
      say('Datoteka ni veljaven JSON.', 'error');
    }
  }

  function describePlan(plan: Plan): string {
    const s = { ...DEFAULT_SETTINGS, dailyLimit: env.store.settings().dailyLimit };
    const daily = env.store.daily();
    const used = daily.date === env.today() ? daily.count : 0;
    const est = estimate(plan.deleteIds.length, s, used);
    return [
      `Načrt ${plan.planId.slice(0, 8)} (${plan.source === 'hub' ? 'iz huba' : 'iz datoteke'}): ${fmt(plan.deleteIds.length)} za brisanje, ${fmt(plan.protectedIds.length)} zaščitenih.`,
      plan.withdrawn ? `Hub je umaknil ${videoCount(plan.withdrawn)} (odločitev spremenjena po odobritvi).` : '',
      `Ocena: ${formatDuration(est.ms)}; dnevna meja ${fmt(s.dailyLimit)} → ${est.days === 1 ? 'en dan' : `${est.days} dni`}.`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  async function prepare() {
    const plan = state.plan;
    if (!plan) return;
    set({ busy: 'preparing' });
    try {
      const result = await load('Nalagam cel seznam pred brisanjem');
      if (!result.complete) {
        return set({ busy: null, progress: null, status: 'Seznam ni bil naložen do konca, zato brisanje ni varno. Poskusi znova.', tone: 'error' });
      }
      const ids = new Set(result.videos.map((v) => v.videoId));
      const settings = { ...DEFAULT_SETTINGS, dailyLimit: env.store.settings().dailyLimit };
      const run = createRun(plan, ids, settings, new Date(env.now()).toISOString(), env.random);
      if (!run.targetIds.length) {
        return set({ busy: null, progress: null, status: `Nobenega videa iz načrta ni na seznamu (${fmt(run.notFound.length)} jih ni najdenih).`, tone: 'warn' });
      }
      // Local copy of the whole list before anything is deleted.
      const { locale, lang } = detectLocale(doc);
      const backup = buildExport(result, { exportedAt: new Date(env.now()).toISOString(), locale, lang, version: env.version });
      downloadJson(doc, `watchlater_pre_delete_backup_${backup.exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`, backup);
      const est = estimate(run.targetIds.length, settings);
      set({
        busy: null,
        progress: null,
        confirm: { run, expected: `DELETE ${run.targetIds.length}` },
        status: [
          `Kopija seznama (${fmt(result.videos.length)}) je prenesena.`,
          `Za brisanje: ${fmt(run.targetIds.length)}; ni na seznamu: ${fmt(run.notFound.length)}; zaščitenih na seznamu: ${fmt(run.protectedIds.length)}.`,
          `Ocena: ${formatDuration(est.ms)}. Vpiši »DELETE ${run.targetIds.length}« za začetek.`,
        ].join('\n'),
        tone: 'warn',
      });
    } catch (e) {
      set({ busy: null, progress: null, status: `Priprava ni uspela: ${e instanceof Error ? e.message : String(e)}`, tone: 'error' });
    }
  }

  function startRun(run: DeleteRun) {
    env.store.saveRun(run);
    state.run = run;
    state.confirm = null;
    state.plan = null;
    state.report = null;
    void execute(run);
  }

  async function execute(run: DeleteRun) {
    executor = new Executor(run, {
      doc,
      wait: env.wait,
      now: env.now,
      random: env.random,
      visible: env.visible,
      isWatchLaterPage: env.isWatchLaterPage,
      today: env.today,
      getDaily: () => env.store.daily(),
      setDaily: (c) => env.store.saveDaily(c),
      save: (r) => env.store.saveRun(r),
      onUpdate: (r) => {
        state.status = describeRun(r);
        state.progress = { value: r.targetIds.length - remaining(r).length, max: r.targetIds.length };
        renderStatus();
      },
    });
    set({ busy: 'deleting', status: describeRun(run), tone: 'info' });
    const result = await executor.start();
    executor = null;
    const tone: Tone = result.status === 'completed' ? 'ok' : result.stopReason === 'blocked' || result.stopReason === 'menu-unresponsive' || result.stopReason === 'error' ? 'error' : 'warn';
    set({ busy: null, run: result, progress: null, status: describeRun(result), tone });
  }

  function describeRun(run: DeleteRun): string {
    const left = remaining(run);
    const s = run.settings;
    const head =
      run.status === 'running'
        ? `Brišem: ${fmt(run.targetIds.length - left.length)} / ${fmt(run.targetIds.length)} · ostane ${formatDuration(estimate(left.length, s).ms)}`
        : run.status === 'completed'
          ? `Brisanje končano: ${fmt(run.successes.length)} odstranjenih.`
          : run.status === 'stopped'
            ? `Brisanje ustavljeno: ${fmt(run.successes.length)} odstranjenih, ${fmt(left.length)} neobdelanih.`
            : `Pavza: ${fmt(run.successes.length)} odstranjenih, ${fmt(left.length)} še čaka.`;
    const tail = `${fmt(run.failures.length)} napak, ${fmt(run.skipped.length)} preskočenih.`;
    return [head, tail, run.message].filter(Boolean).join('\n');
  }

  async function reconcile() {
    const run = state.run;
    if (!run || executor) return;
    set({ busy: 'reconciling' });
    try {
      const result = await load('Preverjam seznam');
      if (!result.complete) return set({ busy: null, progress: null, status: 'Seznam ni bil naložen do konca; poročilo bi bilo napačno. Poskusi znova.', tone: 'error' });
      const report = buildReconciliationReport(run, new Set(result.videos.map((v) => v.videoId)), new Date(env.now()).toISOString(), env.version);
      const s = report.summary;
      set({
        busy: null,
        progress: null,
        report: { report, requestId: env.newId(), sent: false },
        status: [
          `Poročilo: potrjeno odstranjenih ${fmt(s.confirmedRemoved)} / ${fmt(s.plannedTargets)}, še na seznamu ${fmt(s.remainingCandidates)}.`,
          s.missingProtected ? `POZOR: ${fmt(s.missingProtected)} zaščitenih videov ni več na seznamu!` : 'Vsi zaščiteni videi so še na seznamu.',
        ].join('\n'),
        tone: s.missingProtected ? 'error' : 'ok',
      });
    } catch (e) {
      set({ busy: null, progress: null, status: `Preverjanje ni uspelo: ${e instanceof Error ? e.message : String(e)}`, tone: 'error' });
    }
  }

  async function sendReport() {
    const r = state.report;
    if (!r || !state.run) return;
    if (state.run.source !== 'hub' && !/^[0-9a-f-]{36}$/.test(state.run.planId)) return say('Ta načrt ni iz huba; prenesi poročilo in ga uvozi ročno.', 'warn');
    set({ busy: 'report' });
    try {
      await hub().sendReport(state.run.planId, r.report, r.requestId);
      set({ busy: null, report: { ...r, sent: true }, status: 'Poročilo je v hubu in čaka na potrditev (Čiščenje).', tone: 'ok' });
    } catch (e) {
      set({ busy: null, status: `${e instanceof Error ? e.message : String(e)}\nPrenesi poročilo in ga uvozi v hubu ročno.`, tone: 'error' });
    }
  }

  function forgetRun() {
    if (executor) return;
    if (!doc.defaultView?.confirm('Pozabim shranjen zagon brisanja (napredek in poročilo)?')) return;
    env.store.saveRun(null);
    set({ run: null, report: null, status: 'Zagon pozabljen.', tone: 'info' });
  }

  // ---------------------------------------------------------------- render
  let statusEl: HTMLElement | null = null;
  let progressEl: HTMLProgressElement | null = null;

  function renderStatus() {
    if (statusEl) {
      statusEl.textContent = state.status;
      statusEl.className = `status ${state.tone}`;
    }
    if (progressEl) {
      const p = state.progress;
      progressEl.hidden = !p;
      if (p) {
        if (p.max) {
          progressEl.max = p.max;
          progressEl.value = Math.min(p.value, p.max);
        } else progressEl.removeAttribute('value');
      }
    }
  }

  function render() {
    root.replaceChildren();
    root.append(h(doc, 'style', {}, CSS));
    const busy = state.busy !== null;
    const panel = h(doc, 'div', { className: `panel${state.collapsed ? ' collapsed' : ''}`, role: 'region', 'aria-label': 'Watch Later Hub' });
    panel.append(
      h(
        doc,
        'header',
        {},
        h(doc, 'strong', {}, 'Watch Later Hub ', h(doc, 'small', {}, `v${env.version}`)),
        h(doc, 'button', { type: 'button', 'aria-expanded': String(!state.collapsed), onClick: () => set({ collapsed: !state.collapsed }) }, state.collapsed ? 'Odpri' : 'Skrij'),
      ),
    );
    root.append(panel);
    if (state.collapsed) return;

    statusEl = h(doc, 'p', { role: 'status', 'aria-live': 'polite' });
    progressEl = h(doc, 'progress', {});
    panel.append(h(doc, 'div', { className: 'statusbox' }, statusEl, h(doc, 'div', { style: 'padding: 0 12px 8px' }, progressEl)));
    renderStatus();

    const run = state.run;
    const running = state.busy === 'deleting';
    const loading = state.busy === 'loading' || state.busy === 'preparing' || state.busy === 'reconciling';

    // Export
    const exp = state.exported;
    panel.append(
      h(
        doc,
        'section',
        { 'aria-labelledby': 'wlh-exp' },
        h(doc, 'h3', { id: 'wlh-exp' }, '1. Izvoz'),
        h(
          doc,
          'div',
          { className: 'row' },
          h(doc, 'button', { type: 'button', className: exp ? '' : 'primary', disabled: busy, onClick: () => void doExport() }, exp ? 'Naloži znova' : 'Naloži seznam in pripravi izvoz'),
          loading ? h(doc, 'button', { type: 'button', onClick: () => (stopLoading = true) }, 'Ustavi') : null,
        ),
        exp && exp.warnings.length ? h(doc, 'ul', { className: 'warn' }, ...exp.warnings.map((w) => h(doc, 'li', {}, w.message))) : null,
        exp
          ? h(
              doc,
              'div',
              { className: 'row' },
              h(doc, 'button', { type: 'button', className: state.sent ? '' : 'primary', disabled: busy, onClick: () => void doSend() }, state.sent ? 'Pošlji znova' : 'Pošlji v hub'),
              h(doc, 'button', { type: 'button', className: state.sendFailed ? 'primary' : '', disabled: busy, onClick: () => downloadJson(doc, exportFileName(exp.exp.exportedAt), exp.exp) }, 'Prenesi JSON'),
            )
          : null,
      ),
    );

    // Deletion
    const del = h(doc, 'section', { 'aria-labelledby': 'wlh-del' }, h(doc, 'h3', { id: 'wlh-del' }, '2. Brisanje'));
    if (!run || run.status === 'completed' || run.status === 'stopped') {
      if (!run) {
        del.append(
          h(doc, 'p', { className: 'hint' }, 'Namig: že ogledane videe najprej odstrani z YouTubovim »Odstrani ogledane videoposnetke« (⋮ v glavi seznama) — en klik namesto stotih. Klik naredi sam(-a).'),
        );
      }
      const fileInput = h(doc, 'input', { type: 'file', accept: '.json,application/json', hidden: true, onChange: (e: Event) => void readPlanFile((e.target as HTMLInputElement).files?.[0]) });
      del.append(
        h(
          doc,
          'div',
          { className: 'row' },
          h(doc, 'button', { type: 'button', disabled: busy, onClick: () => void fetchPlan() }, 'Povleci odobren načrt iz huba'),
          h(doc, 'button', { type: 'button', disabled: busy, onClick: () => fileInput.click() }, 'Načrt iz datoteke'),
          fileInput,
        ),
      );
      if (state.plan && !state.confirm) {
        del.append(h(doc, 'div', { className: 'row' }, h(doc, 'button', { type: 'button', className: 'primary', disabled: busy, onClick: () => void prepare() }, 'Pripravi brisanje (naloži cel seznam)')));
      }
      if (state.confirm) {
        const c = state.confirm;
        const input = h(doc, 'input', { type: 'text', autocomplete: 'off', 'aria-label': `Vpiši ${c.expected}`, placeholder: c.expected });
        const go = h(doc, 'button', { type: 'button', className: 'danger', disabled: true, onClick: () => input.value.trim() === c.expected && startRun(c.run) }, 'Začni brisanje');
        input.addEventListener('input', () => (go.disabled = input.value.trim() !== c.expected));
        del.append(
          h(doc, 'label', {}, `Vpiši ${c.expected}`, input),
          h(doc, 'div', { className: 'row' }, go, h(doc, 'button', { type: 'button', onClick: () => set({ confirm: null, status: 'Preklicano.', tone: 'info' }) }, 'Prekliči')),
        );
      }
    }
    if (run) {
      const resumable = run.status === 'paused' && !running;
      del.append(
        h(
          doc,
          'div',
          { className: 'row' },
          running ? h(doc, 'button', { type: 'button', onClick: () => executor?.pause() }, 'Pavza') : null,
          running || resumable ? h(doc, 'button', { type: 'button', className: 'danger', onClick: () => (running ? executor?.stop() : void stopPaused()) }, 'Ustavi') : null,
          resumable ? h(doc, 'button', { type: 'button', className: 'primary', disabled: busy, onClick: () => void resume() }, 'Nadaljuj') : null,
          !running ? h(doc, 'button', { type: 'button', disabled: busy, onClick: () => void reconcile() }, 'Preveri seznam in naredi poročilo') : null,
          !running && !busy ? h(doc, 'button', { type: 'button', onClick: forgetRun }, 'Pozabi zagon') : null,
        ),
      );
      if (state.report) {
        const r = state.report;
        del.append(
          h(
            doc,
            'div',
            { className: 'row' },
            h(doc, 'button', { type: 'button', className: r.sent ? '' : 'primary', disabled: busy, onClick: () => void sendReport() }, r.sent ? 'Poročilo poslano' : 'Pošlji poročilo v hub'),
            h(doc, 'button', { type: 'button', onClick: () => downloadJson(doc, reportFileName(r.report.reconciledAt), r.report) }, 'Prenesi poročilo'),
          ),
        );
      }
    }
    panel.append(del);

    // Settings
    const s = env.store.settings();
    const settings = h(doc, 'details', { open: state.settingsOpen, onToggle: (e: Event) => (state.settingsOpen = (e.target as HTMLDetailsElement).open) });
    const url = h(doc, 'input', { type: 'url', value: s.hubUrl, autocomplete: 'off' });
    const token = h(doc, 'input', { type: 'password', value: s.token, autocomplete: 'off', placeholder: 'wlh_…' });
    const limit = h(doc, 'input', { type: 'number', min: '1', max: '2000', value: String(s.dailyLimit) });
    settings.append(
      h(doc, 'summary', {}, 'Nastavitve skripte'),
      h(doc, 'label', {}, 'Naslov huba (Supabase)', url),
      h(doc, 'label', {}, 'Žeton (iz huba: Nastavitve → Skripta)', token),
      h(doc, 'label', {}, 'Dnevna meja brisanj', limit),
      h(
        doc,
        'div',
        { className: 'row' },
        h(
          doc,
          'button',
          {
            type: 'button',
            disabled: running,
            onClick: () => {
              const next: Settings = {
                hubUrl: url.value.trim().replace(/\/+$/, ''),
                token: token.value.trim(),
                dailyLimit: Math.max(1, Math.min(2000, Math.round(Number(limit.value) || 300))),
              };
              if (next.token && !/^wlh_[0-9a-f]{64}$/.test(next.token)) return say('Žeton nima prave oblike (wlh_ + 64 znakov).', 'error');
              env.store.saveSettings(next);
              set({ settingsOpen: false, status: 'Nastavitve shranjene (samo v Tampermonkeyju, ne na strani).', tone: 'ok' });
            },
          },
          'Shrani',
        ),
      ),
    );
    panel.append(h(doc, 'section', {}, settings));
  }

  async function resume() {
    const run = state.run;
    if (!run) return;
    set({ busy: 'preparing' });
    const result = await load('Nalagam seznam pred nadaljevanjem');
    if (!result.complete) return set({ busy: null, progress: null, status: 'Seznam ni bil naložen do konca. Poskusi znova.', tone: 'error' });
    state.busy = null;
    await execute(run);
  }

  async function stopPaused() {
    const run = state.run;
    if (!run || !doc.defaultView?.confirm('Ustavim brisanje? Neobdelani videi ostanejo na seznamu.')) return;
    run.status = 'stopped';
    run.stopReason = 'user-stop';
    run.message = 'Ustavljeno.';
    run.finishedAt = new Date(env.now()).toISOString();
    env.store.saveRun(run);
    set({ run, status: describeRun(run), tone: 'warn' });
  }

  render();
  return {
    destroy() {
      executor?.pause();
      host.remove();
    },
  };
}
