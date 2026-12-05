import { beforeEach, describe, expect, it } from 'vitest';
import { createRun, DEFAULT_SETTINGS, Executor, remaining, type DailyCounter, type DeleteRun, type ExecSettings } from '../src/execute';
import { buildExport, checkExport, exportWarnings } from '../src/export';
import { loadAll } from '../src/load';
import type { Plan } from '../src/plan';
import { planFromFile } from '../src/plan';
import { buildReconciliationReport } from '../src/reconcile';
import { fakeVideos, mountFakeYouTube, VirtualClock, type FakeFaults, type FakeVideo } from '../src/testing/fake-youtube';
import { parseReconciliationReport } from '@wlh/domain';

// jsdom has no layout: scrolling is a no-op and "visible" means attached to the document.
Element.prototype.scrollIntoView ??= function () {};
const visible = (el: Element) => el.isConnected;

const FAST: ExecSettings = { ...DEFAULT_SETTINGS, longPauseEvery: [30, 50] };

function setup(videos: FakeVideo[], faults: FakeFaults = {}, lang: 'sl' | 'en' = 'sl', pageSize = 100) {
  document.body.innerHTML = '';
  const clock = new VirtualClock();
  const yt = mountFakeYouTube(document, { lang, videos, pageSize, schedule: clock.schedule, faults });
  let daily: DailyCounter = { date: '2026-12-05', count: 0 };
  let today = '2026-12-05';
  const saved: DeleteRun[] = [];
  const deps = {
    doc: document,
    wait: clock.wait,
    now: clock.now,
    random: () => 0.5,
    visible,
    isWatchLaterPage: () => true,
    today: () => today,
    getDaily: () => daily,
    setDaily: (c: DailyCounter) => {
      daily = c;
    },
    save: (r: DeleteRun) => saved.push(structuredClone(r)),
  };
  return {
    clock,
    yt,
    deps,
    saved,
    setToday: (d: string) => {
      today = d;
    },
    daily: () => daily,
  };
}

async function loadIds(env: ReturnType<typeof setup>) {
  const res = await loadAll(document, 'sl', env.clock);
  return { res, ids: new Set(res.videos.map((v) => v.videoId)) };
}

const plan = (deleteIds: string[], protectedIds: string[] = []): Plan => ({ planId: 'plan-1', source: 'hub', deleteIds, protectedIds, withdrawn: 0 });

describe('nalaganje', () => {
  it('naloži vse strani prek elementa za nadaljevanje', async () => {
    const videos = fakeVideos(250, 7);
    const env = setup(videos);
    const progress: number[] = [];
    const res = await loadAll(document, 'sl', env.clock, { onProgress: (p) => progress.push(p.loaded) });
    expect(res.complete).toBe(true);
    expect(res.videos.map((v) => v.videoId)).toEqual(videos.map((v) => v.id));
    expect(res.videos.map((v) => v.position)).toEqual(videos.map((_, i) => i));
    expect(res.reportedTotal).toBe(250);
    expect(progress).toContain(100);
    expect(progress).toContain(200);
    const exp = buildExport(res, { exportedAt: '2026-12-05T10:00:00.000Z', locale: 'sl', lang: 'sl-si', version: '1.0.0' });
    expect(checkExport(exp)).toEqual({ ok: true });
    expect(exportWarnings(res, 'sl')).toEqual([]);
  });

  it('YouTube neha nalagati → nepopoln izvoz z opozorilom', async () => {
    const env = setup(fakeVideos(250, 7), { stallAfterPages: 2 });
    const res = await loadAll(document, 'sl', env.clock);
    expect(res.complete).toBe(false);
    expect(res.incompleteReason).toBe('timeout');
    expect(res.videos).toHaveLength(200);
    expect(exportWarnings(res, 'sl').map((w) => w.code)).toEqual(['script_incomplete_load', 'script_missing']);
  });

  it('ročna ustavitev', async () => {
    const env = setup(fakeVideos(250, 7));
    let n = 0;
    const res = await loadAll(document, 'sl', env.clock, { shouldStop: () => ++n > 3 });
    expect(res.stopped).toBe(true);
    expect(res.complete).toBe(false);
  });

  it('angleška stran', async () => {
    const videos = fakeVideos(30, 3, 'en');
    setup(videos, {}, 'en');
    const res = await loadAll(document, 'en', new VirtualClock());
    expect(res.videos).toHaveLength(30);
    expect(res.videos.find((v) => !v.isUnavailable)?.viewsText).toMatch(/K views$/);
  });
});

describe('brisanje na lažnem YouTubu', () => {
  let videos: FakeVideo[];
  beforeEach(() => {
    videos = fakeVideos(60, 11).filter((v) => !v.unavailable);
  });

  it('izbriše cilje, zaščitenih se ne dotakne, razmik 2,5–6 s', async () => {
    const env = setup(videos);
    const { ids } = await loadIds(env);
    const targets = videos.slice(0, 5).map((v) => v.id);
    const prot = [videos[5]!.id, videos[0]!.id]; // videos[0] is both: protected wins
    const run = createRun(plan(targets, prot), ids, FAST, '2026-12-05T10:00:00.000Z', () => 0.5);
    expect(run.skipped).toEqual([{ videoId: videos[0]!.id, reason: 'protected' }]);
    const t0 = env.clock.now();
    const done = await new Executor(run, env.deps).start();
    expect(done.status).toBe('completed');
    expect(env.yt.removed).toEqual(targets.slice(1));
    expect(env.yt.ids()).toContain(videos[5]!.id);
    expect(env.yt.ids()).toContain(videos[0]!.id);
    const elapsed = env.clock.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(3 * 2500);
    expect(env.daily().count).toBe(4);
    expect(env.saved.length).toBeGreaterThan(4);
  });

  it('napačen ID vrstice ob odprtem meniju → preskok, nič izbrisano', async () => {
    const victim = videos[1]!.id;
    const env = setup(videos, { recycleRowOnOpen: new Map([[videos[0]!.id, victim]]) });
    const { ids } = await loadIds(env);
    const run = createRun(plan([videos[0]!.id]), ids, FAST, '2026-12-05T10:00:00.000Z');
    const done = await new Executor(run, env.deps).start();
    expect(done.skipped).toEqual([{ videoId: videos[0]!.id, reason: 'row-changed' }]);
    expect(env.yt.removed).toEqual([]);
    expect(document.querySelector('ytd-menu-popup-renderer')).toBeNull();
  });

  it('CAPTCHA → takojšnja ustavitev brez ponovnih poskusov', async () => {
    const env = setup(videos, { captchaAfter: 2 });
    const { ids } = await loadIds(env);
    const run = createRun(plan(videos.slice(0, 6).map((v) => v.id)), ids, FAST, '2026-12-05T10:00:00.000Z');
    const done = await new Executor(run, env.deps).start();
    expect(done.status).toBe('paused');
    expect(done.stopReason).toBe('blocked');
    expect(done.message).toMatch(/CAPTCHA/);
    expect(env.yt.removed).toHaveLength(2);
    expect(remaining(done)).toHaveLength(4);
  });

  it('»nenavaden promet« → ustavitev', async () => {
    const env = setup(videos, { unusualTrafficAfter: 1 });
    const { ids } = await loadIds(env);
    const run = createRun(plan(videos.slice(0, 3).map((v) => v.id)), ids, FAST, '2026-12-05T10:00:00.000Z');
    const done = await new Executor(run, env.deps).start();
    expect(done.stopReason).toBe('blocked');
    expect(done.message).toMatch(/nenavaden promet/);
    expect(env.yt.removed).toHaveLength(1);
  });

  it('meni se ne odpre → ustavitev', async () => {
    const env = setup(videos, { menuUnresponsive: new Set([videos[1]!.id]) });
    const { ids } = await loadIds(env);
    const run = createRun(plan(videos.slice(0, 3).map((v) => v.id)), ids, FAST, '2026-12-05T10:00:00.000Z');
    const done = await new Executor(run, env.deps).start();
    expect(done.stopReason).toBe('menu-unresponsive');
    expect(env.yt.removed).toEqual([videos[0]!.id]);
    expect(env.yt.menuOpens).toBe(1);
  });

  it('en ponovni poskus: prvič ne uspe, drugič uspe; dvakrat ne → napaka', async () => {
    const [a, b, c] = videos;
    const env = setup(videos, { failRemove: new Map([[a!.id, 1], [b!.id, 5]]) });
    const { ids } = await loadIds(env);
    const run = createRun(plan([a!.id, b!.id, c!.id]), ids, { ...FAST, confirmTimeoutMs: 2000 }, '2026-12-05T10:00:00.000Z');
    const done = await new Executor(run, env.deps).start();
    expect(done.status).toBe('completed');
    expect(env.yt.removed).toEqual([a!.id, c!.id]);
    expect(done.failures.map((f) => f.videoId)).toEqual([b!.id]);
    expect(env.yt.menuOpens).toBe(5);
  });

  it('dnevna meja → ustavitev, naslednji dan nadaljevanje', async () => {
    const env = setup(videos);
    const { ids } = await loadIds(env);
    const targets = videos.slice(0, 8).map((v) => v.id);
    const run = createRun(plan(targets), ids, { ...FAST, dailyLimit: 3 }, '2026-12-05T10:00:00.000Z');
    const ex = new Executor(run, env.deps);
    let done = await ex.start();
    expect(done.stopReason).toBe('daily-limit');
    expect(env.yt.removed).toHaveLength(3);
    done = await ex.start();
    expect(done.stopReason).toBe('daily-limit');
    expect(env.yt.removed).toHaveLength(3);
    env.setToday('2026-12-06');
    await ex.start();
    expect(env.yt.removed).toHaveLength(6);
    env.setToday('2026-12-07');
    done = await ex.start();
    expect(done.status).toBe('completed');
    expect(env.yt.removed).toEqual(targets);
  });

  it('dolg premor po 30–50 videih', async () => {
    const env = setup(videos);
    const { ids } = await loadIds(env);
    const s: ExecSettings = { ...FAST, longPauseEvery: [3, 3], longPauseMs: [100_000, 100_000], minDelayMs: 1000, maxDelayMs: 1000 };
    const run = createRun(plan(videos.slice(0, 5).map((v) => v.id)), ids, s, '2026-12-05T10:00:00.000Z');
    const t0 = env.clock.now();
    await new Executor(run, env.deps).start();
    expect(env.clock.now() - t0).toBeGreaterThanOrEqual(100_000 + 3 * 1000);
  });

  it('pavza in nadaljevanje', async () => {
    const env = setup(videos);
    const { ids } = await loadIds(env);
    const run = createRun(plan(videos.slice(0, 4).map((v) => v.id)), ids, FAST, '2026-12-05T10:00:00.000Z');
    const ex = new Executor(run, { ...env.deps, onUpdate: (r) => r.successes.length === 1 && ex.pause() });
    let done = await ex.start();
    expect(done.stopReason).toBe('user-pause');
    expect(env.yt.removed).toHaveLength(1);
    const ex2 = new Executor(done, env.deps);
    done = await ex2.start();
    expect(done.status).toBe('completed');
    expect(env.yt.removed).toHaveLength(4);
  });

  it('cilj, ki ga ni na seznamu, ni nikoli »izbrisan«', async () => {
    const env = setup(videos);
    const { ids } = await loadIds(env);
    const run = createRun(plan([videos[0]!.id, 'ZZZZZZZZZZZ']), ids, FAST, '2026-12-05T10:00:00.000Z');
    expect(run.notFound).toEqual(['ZZZZZZZZZZZ']);
    await new Executor(run, env.deps).start();
    env.yt.reload();
    const after = await loadIds(env);
    const report = buildReconciliationReport(run, after.ids, '2026-12-05T11:00:00.000Z', '1.0.0');
    expect(report.confirmedRemoved).toEqual([videos[0]!.id]);
    expect(report.notFound).toEqual(['ZZZZZZZZZZZ']);
  });
});

describe('poročilo', () => {
  it('hubov parser ga sprejme; manjkajoč zaščiten video je javljen', async () => {
    const videos = fakeVideos(20, 5).filter((v) => !v.unavailable);
    const env = setup(videos);
    const { ids } = await loadIds(env);
    const run = createRun(plan(videos.slice(0, 3).map((v) => v.id), [videos[10]!.id, videos[11]!.id]), ids, FAST, '2026-12-05T10:00:00.000Z');
    await new Executor(run, env.deps).start();
    // The user removed a protected video by hand meanwhile.
    const current = new Set(env.yt.ids().filter((id) => id !== videos[11]!.id));
    const report = buildReconciliationReport(run, current, '2026-12-05T11:00:00.000Z', '1.0.0');
    expect(report.summary).toMatchObject({ plannedTargets: 3, confirmedRemoved: 3, remainingCandidates: 0, missingProtected: 1 });
    expect(report.missingProtected).toEqual([videos[11]!.id]);
    const parsed = parseReconciliationReport(JSON.parse(JSON.stringify(report)));
    expect(parsed.ok).toBe(true);
  });
});

describe('načrt iz datoteke (rezerva)', () => {
  it('delete = cilj, keep/maybe = zaščiten', () => {
    const res = planFromFile({
      source: 'watchlater-hub',
      mode: 'scoped-videos',
      planId: 'p-9',
      videos: [
        { videoId: 'AAAAAAAAAA1', status: 'delete' },
        { videoId: 'BBBBBBBBBB2', status: 'keep' },
        { videoId: 'CCCCCCCCCC3', status: 'maybe' },
        { videoId: 'bad', status: 'delete' },
      ],
    });
    expect(res).toEqual({ ok: true, plan: { planId: 'p-9', source: 'file', deleteIds: ['AAAAAAAAAA1'], protectedIds: ['BBBBBBBBBB2', 'CCCCCCCCCC3'], withdrawn: 0 } });
    expect(planFromFile({ mode: 'export' }).ok).toBe(false);
  });
});
