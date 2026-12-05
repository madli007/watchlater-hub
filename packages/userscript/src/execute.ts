import { cleanText } from '@wlh/domain';
import { extractRow, readVideoId } from './extract';
import { BLOCK_TEXT, ERROR_TEXT, isRemoveLabel } from './locale';
import type { Plan } from './plan';
import { SELECTORS } from './selectors';

/**
 * Deletion on YouTube: one video at a time through its ⋮ menu → "Remove from Watch later", slowly and
 * with the safeguards of script 0.9.0 (row ID checked before the click and again with the menu open,
 * protected videos never touched, progress saved after every video) plus: random 2.5–6 s spacing,
 * a longer pause every 30–50 videos, a daily limit, one retry, and an immediate stop (no retries) on
 * CAPTCHA / "unusual traffic" / an error notice / a menu that does not open.
 */

export type ExecSettings = {
  dailyLimit: number;
  minDelayMs: number;
  maxDelayMs: number;
  longPauseEvery: [number, number];
  longPauseMs: [number, number];
  menuTimeoutMs: number;
  confirmTimeoutMs: number;
  retryPauseMs: number;
};

export const DEFAULT_SETTINGS: ExecSettings = {
  dailyLimit: 300,
  minDelayMs: 2500,
  maxDelayMs: 6000,
  longPauseEvery: [30, 50],
  longPauseMs: [60_000, 180_000],
  menuTimeoutMs: 5000,
  confirmTimeoutMs: 10_000,
  retryPauseMs: 3000,
};

export type RunStatus = 'running' | 'paused' | 'completed' | 'stopped';
export type StopReason = 'user-pause' | 'user-stop' | 'daily-limit' | 'blocked' | 'menu-unresponsive' | 'page-left' | 'error';

export type DeleteRun = {
  version: 1;
  planId: string;
  source: Plan['source'];
  targetIds: string[];
  /** Protected IDs that were on the list when the run started (only those can go "missing"). */
  protectedIds: string[];
  /** Plan targets that were not on the list at the start (never counted as removed). */
  notFound: string[];
  status: RunStatus;
  stopReason: StopReason | null;
  message: string | null;
  successes: { videoId: string; at: string }[];
  failures: { videoId: string; error: string; at: string }[];
  skipped: { videoId: string; reason: string }[];
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  settings: ExecSettings;
  sinceLongPause: number;
  nextLongPauseAfter: number;
};

export type DailyCounter = { date: string; count: number };

export type ExecDeps = {
  doc: Document;
  wait(ms: number): Promise<void>;
  now(): number;
  random(): number;
  visible(el: Element): boolean;
  isWatchLaterPage(): boolean;
  /** Local date, YYYY-MM-DD (the daily limit restarts at local midnight). */
  today(): string;
  getDaily(): DailyCounter;
  setDaily(c: DailyCounter): void;
  save(run: DeleteRun): void;
  onUpdate?(run: DeleteRun): void;
};

const randInt = (random: () => number, [min, max]: [number, number]) => Math.floor(min + random() * (max - min + 1));

/** Builds a run from a plan and the IDs that are actually on the (fully loaded) list right now. */
export function createRun(plan: Plan, loadedIds: ReadonlySet<string>, settings: ExecSettings, nowIso: string, random: () => number = Math.random): DeleteRun {
  const protectedSet = new Set(plan.protectedIds);
  const targetIds: string[] = [];
  const notFound: string[] = [];
  const skipped: DeleteRun['skipped'] = [];
  for (const id of new Set(plan.deleteIds)) {
    if (protectedSet.has(id)) skipped.push({ videoId: id, reason: 'protected' });
    else if (loadedIds.has(id)) targetIds.push(id);
    else notFound.push(id);
  }
  return {
    version: 1,
    planId: plan.planId,
    source: plan.source,
    targetIds,
    protectedIds: plan.protectedIds.filter((id) => loadedIds.has(id)),
    notFound,
    status: 'paused',
    stopReason: null,
    message: null,
    successes: [],
    failures: [],
    skipped,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
    settings,
    sinceLongPause: 0,
    nextLongPauseAfter: randInt(random, settings.longPauseEvery),
  };
}

export function processedIds(run: DeleteRun): Set<string> {
  return new Set([...run.successes.map((s) => s.videoId), ...run.failures.map((f) => f.videoId), ...run.skipped.map((s) => s.videoId)]);
}

export function remaining(run: DeleteRun): string[] {
  const done = processedIds(run);
  return run.targetIds.filter((id) => !done.has(id));
}

/** Expected duration: average spacing + long pauses; and how many days the daily limit needs. */
export function estimate(count: number, s: ExecSettings, usedToday = 0): { ms: number; days: number } {
  const perVideo = (s.minDelayMs + s.maxDelayMs) / 2 + 1500; // + the menu clicks themselves
  const longPauses = Math.floor(count / ((s.longPauseEvery[0] + s.longPauseEvery[1]) / 2));
  const ms = count * perVideo + longPauses * ((s.longPauseMs[0] + s.longPauseMs[1]) / 2);
  const firstDay = Math.max(0, s.dailyLimit - usedToday);
  const days = count <= firstDay ? 1 : 1 + Math.ceil((count - firstDay) / s.dailyLimit);
  return { ms, days };
}

export function formatDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'manj kot minuto';
  if (min < 60) return `~${min} min`;
  return `~${Math.floor(min / 60)} h ${min % 60} min`;
}

/** CAPTCHA, "unusual traffic" or an error notice on the page → a reason, otherwise null. */
export function detectBlock(doc: Document): string | null {
  if (doc.querySelector(SELECTORS.captcha)) return 'YouTube zahteva CAPTCHA';
  if (BLOCK_TEXT.test(doc.title)) return 'YouTube javlja nenavaden promet';
  for (const el of doc.querySelectorAll(SELECTORS.notices)) {
    const text = cleanText(el.textContent);
    if (BLOCK_TEXT.test(text)) return 'YouTube javlja nenavaden promet';
    if (ERROR_TEXT.test(text) && !(el as HTMLElement).hidden) return `YouTube javlja napako: ${text.slice(0, 120)}`;
  }
  return null;
}

export function findRow(doc: Document, videoId: string): Element | null {
  for (const row of doc.querySelectorAll(SELECTORS.row)) if (readVideoId(row) === videoId) return row;
  return null;
}

type Attempt = 'removed' | 'row-changed' | 'menu-unresponsive' | { failure: string; retry: boolean };

export class Executor {
  private pauseRequested = false;
  private stopRequested = false;
  private active = false;
  readonly run: DeleteRun;
  private readonly d: ExecDeps;

  constructor(run: DeleteRun, deps: ExecDeps) {
    this.run = run;
    this.d = deps;
  }

  get isActive(): boolean {
    return this.active;
  }

  pause(): void {
    this.pauseRequested = true;
  }

  stop(): void {
    this.stopRequested = true;
  }

  private save(): void {
    this.run.updatedAt = new Date(this.d.now()).toISOString();
    this.d.save(this.run);
    this.d.onUpdate?.(this.run);
  }

  private halt(status: 'paused' | 'stopped' | 'completed', reason: StopReason | null, message: string | null): DeleteRun {
    this.run.status = status;
    this.run.stopReason = reason;
    this.run.message = message;
    if (status !== 'paused') this.run.finishedAt = new Date(this.d.now()).toISOString();
    this.save();
    return this.run;
  }

  /** Waits, but wakes up early for pause/stop. */
  private async sleep(ms: number): Promise<void> {
    const end = this.d.now() + ms;
    while (this.d.now() < end && !this.pauseRequested && !this.stopRequested) {
      await this.d.wait(Math.min(250, end - this.d.now()));
    }
  }

  private async poll<T>(read: () => T | null | false, timeoutMs: number): Promise<T | null> {
    const end = this.d.now() + timeoutMs;
    for (;;) {
      const v = read();
      if (v) return v;
      if (this.d.now() >= end) return null;
      await this.d.wait(100);
    }
  }

  private openPopup(): Element | null {
    return [...this.d.doc.querySelectorAll(SELECTORS.menuPopup)].find((el) => this.d.visible(el)) ?? null;
  }

  private async closeMenus(): Promise<void> {
    if (!this.openPopup()) return;
    const esc = () => new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true });
    this.d.doc.dispatchEvent(esc());
    this.d.doc.defaultView?.dispatchEvent(esc());
    await this.poll(() => !this.openPopup(), 1500);
  }

  private findMenuButton(row: Element): HTMLElement | null {
    for (const sel of SELECTORS.menuButton) {
      const btn = [...row.querySelectorAll<HTMLElement>(sel)].find((b) => this.d.visible(b));
      if (btn) return btn;
    }
    return null;
  }

  private findRemoveItem(): HTMLElement | null {
    const items = [...this.d.doc.querySelectorAll<HTMLElement>(SELECTORS.menuItems)].filter((el) => this.d.visible(el));
    return items.find((el) => isRemoveLabel(el.querySelector(SELECTORS.menuLabel)?.textContent ?? el.textContent ?? '')) ?? null;
  }

  private async removeOnce(row: Element, id: string): Promise<Attempt> {
    row.scrollIntoView({ block: 'center' });
    await this.d.wait(250);
    if (readVideoId(row) !== id) return 'row-changed';
    await this.closeMenus();
    const button = this.findMenuButton(row);
    if (!button) return { failure: 'Gumba ⋮ te vrstice ni mogoče najti.', retry: true };
    button.click();
    const item = await this.poll(() => this.findRemoveItem(), this.run.settings.menuTimeoutMs);
    if (!item) {
      const opened = Boolean(this.openPopup());
      await this.closeMenus();
      if (!opened) return 'menu-unresponsive';
      return { failure: 'V meniju ni prepoznanega ukaza »Odstrani iz Poznejši ogled«.', retry: true };
    }
    // Verify again with the menu open: the row must still be the same video.
    if (readVideoId(row) !== id) {
      await this.closeMenus();
      return 'row-changed';
    }
    item.click();
    const gone = await this.poll(() => !row.isConnected || readVideoId(row) !== id, this.run.settings.confirmTimeoutMs);
    if (!gone) return { failure: 'YouTube ni pravočasno potrdil odstranitve.', retry: true };
    return 'removed';
  }

  private async removeWithRetry(row: Element, id: string): Promise<Attempt | 'blocked'> {
    const first = await this.removeOnce(row, id);
    if (typeof first === 'string' || !first.retry) return first;
    if (detectBlock(this.d.doc)) return 'blocked';
    await this.sleep(this.run.settings.retryPauseMs);
    const again = findRow(this.d.doc, id);
    if (!again) return 'removed'; // YouTube removed it after all
    const second = await this.removeOnce(again, id);
    return typeof second === 'string' ? second : { failure: second.failure, retry: false };
  }

  /** Runs until done, paused, stopped or blocked. Safe to call again to resume. */
  async start(): Promise<DeleteRun> {
    if (this.active) return this.run;
    this.active = true;
    this.pauseRequested = false;
    this.stopRequested = false;
    const run = this.run;
    const s = run.settings;
    const protectedSet = new Set(run.protectedIds);
    run.status = 'running';
    run.stopReason = null;
    run.message = null;
    this.save();
    try {
      for (const id of remaining(run)) {
        if (!this.d.isWatchLaterPage()) return this.halt('paused', 'page-left', 'Stran Poznejši ogled ni več odprta.');
        if (this.stopRequested) return this.halt('stopped', 'user-stop', 'Ustavljeno.');
        if (this.pauseRequested) return this.halt('paused', 'user-pause', 'Pavza.');
        const block = detectBlock(this.d.doc);
        if (block) return this.halt('paused', 'blocked', `${block}. Brisanje je ustavljeno; nadaljuj šele, ko je stran spet normalna.`);
        const today = this.d.today();
        const daily = this.d.getDaily();
        const used = daily.date === today ? daily.count : 0;
        if (used >= s.dailyLimit) return this.halt('paused', 'daily-limit', `Dnevna meja (${s.dailyLimit}) je dosežena. Nadaljuj jutri.`);

        const at = new Date(this.d.now()).toISOString();
        if (protectedSet.has(id)) {
          run.skipped.push({ videoId: id, reason: 'protected' });
        } else {
          const row = findRow(this.d.doc, id);
          if (!row) run.skipped.push({ videoId: id, reason: 'not-found' });
          else if (extractRow(row, 0, 'unknown')?.isUnavailable) run.skipped.push({ videoId: id, reason: 'unavailable' });
          else {
            const result = await this.removeWithRetry(row, id);
            if (result === 'removed') {
              run.successes.push({ videoId: id, at });
              this.d.setDaily({ date: today, count: used + 1 });
            } else if (result === 'row-changed') run.skipped.push({ videoId: id, reason: 'row-changed' });
            else if (result === 'menu-unresponsive') return this.halt('paused', 'menu-unresponsive', 'Meni ⋮ se ni odprl. Brisanje je ustavljeno (brez ponovnih poskusov).');
            else if (result === 'blocked') return this.halt('paused', 'blocked', `${detectBlock(this.d.doc) ?? 'YouTube blokira'}. Brisanje je ustavljeno.`);
            else run.failures.push({ videoId: id, error: result.failure, at });
          }
        }
        this.save();

        if (!remaining(run).length) break;
        run.sinceLongPause += 1;
        if (run.sinceLongPause >= run.nextLongPauseAfter) {
          run.sinceLongPause = 0;
          run.nextLongPauseAfter = randInt(this.d.random, s.longPauseEvery);
          await this.sleep(randInt(this.d.random, s.longPauseMs));
        } else {
          await this.sleep(randInt(this.d.random, [s.minDelayMs, s.maxDelayMs]));
        }
      }
      if (this.stopRequested) return this.halt('stopped', 'user-stop', 'Ustavljeno.');
      return this.halt('completed', null, null);
    } catch (e) {
      return this.halt('paused', 'error', `Nepričakovana napaka: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.active = false;
    }
  }
}
