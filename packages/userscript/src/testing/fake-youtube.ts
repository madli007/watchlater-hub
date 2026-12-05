/**
 * A small fake of YouTube's Watch Later page for tests and the mock lab page (never part of the
 * userscript bundle: only test files and apps/web/lab import it). Markup follows the invented fixtures
 * in test/fixtures. It loads more rows when the continuation element is scrolled into view, opens a
 * ⋮ menu with sl/en labels, removes rows, and can inject the faults the executor must handle.
 */

export type FakeVideo = {
  id: string;
  title: string;
  channel?: string;
  /** "@handle" or "UC…" channel ID. */
  channelRef?: string;
  duration?: string;
  overlayStyle?: 'DEFAULT' | 'LIVE' | 'SHORTS' | 'UPCOMING';
  views?: string;
  age?: string;
  progress?: number;
  unavailable?: boolean;
};

export type FakeFaults = {
  /** After this many removals a CAPTCHA form appears. */
  captchaAfter?: number;
  /** After this many removals an "unusual traffic" toast appears. */
  unusualTrafficAfter?: number;
  /** The ⋮ button of these videos does nothing. */
  menuUnresponsive?: Set<string>;
  /** When the menu of this video opens, YouTube "recycles" the row to another video. */
  recycleRowOnOpen?: Map<string, string>;
  /** Removing these videos silently fails this many times. */
  failRemove?: Map<string, number>;
  /** Continuation stops responding after this many pages. */
  stallAfterPages?: number;
};

export type FakeOptions = {
  lang: 'sl' | 'en';
  videos: FakeVideo[];
  pageSize?: number;
  hiddenUnavailable?: number;
  /** Header count; defaults to the number of videos. */
  reportedTotal?: number;
  loadDelayMs?: number;
  removeDelayMs?: number;
  schedule(fn: () => void, ms: number): void;
  faults?: FakeFaults;
};

const LABELS = {
  sl: {
    title: 'Poznejši ogled',
    videos: 'videoposnetkov',
    menu: 'Meni z dejanji',
    queue: 'Dodaj v čakalno vrsto',
    save: 'Shrani na seznam predvajanja',
    remove: 'Odstrani iz seznama Poznejši ogled',
    hidden: (n: number) => `Skritih je ${n} nedosegljivih videoposnetkov`,
    traffic: 'Naši sistemi so zaznali nenavaden promet iz vašega omrežja.',
  },
  en: {
    title: 'Watch later',
    videos: 'videos',
    menu: 'Action menu',
    queue: 'Add to queue',
    save: 'Save to playlist',
    remove: 'Remove from Watch later',
    hidden: (n: number) => `${n} unavailable videos are hidden`,
    traffic: 'Our systems have detected unusual traffic from your computer network.',
  },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function rowHtml(v: FakeVideo, index: number, lang: 'sl' | 'en'): string {
  const href = `/watch?v=${v.id}&amp;list=WL&amp;index=${index + 1}`;
  const overlay = v.unavailable
    ? ''
    : `<div id="overlays"><ytd-thumbnail-overlay-time-status-renderer overlay-style="${v.overlayStyle ?? 'DEFAULT'}"><span id="text">${esc(v.duration ?? '')}</span></ytd-thumbnail-overlay-time-status-renderer>${
        v.progress != null ? `<ytd-thumbnail-overlay-resume-playback-renderer><div id="progress" style="width: ${v.progress}%;"></div></ytd-thumbnail-overlay-resume-playback-renderer>` : ''
      }</div>`;
  const img = v.unavailable ? '' : `<yt-image><img src="https://i.ytimg.com/vi/${v.id}/hqdefault.jpg" alt=""></yt-image>`;
  const channelHref = v.channelRef?.startsWith('UC') ? `/channel/${v.channelRef}` : `/${v.channelRef ?? '@kanal'}`;
  const channel = v.unavailable || !v.channel ? '' : `<ytd-channel-name><a href="${esc(channelHref)}">${esc(v.channel)}</a></ytd-channel-name>`;
  const meta = [v.views, v.age].filter(Boolean).map((t) => `<span>${esc(t!)}</span>`).join('');
  return `<div id="content">
  <ytd-thumbnail><a id="thumbnail" href="${href}">${img}${overlay}</a></ytd-thumbnail>
  <div id="meta">
    <h3><a id="video-title" href="${href}" title="${esc(v.title)}">${esc(v.title)}</a></h3>
    <ytd-video-meta-block>${channel}<div id="metadata-line">${meta}</div></ytd-video-meta-block>
  </div>
</div>
<div id="menu"><ytd-menu-renderer><yt-icon-button id="button"><button aria-label="${LABELS[lang].menu}">⋮</button></yt-icon-button></ytd-menu-renderer></div>`;
}

/** Deterministic invented videos (seeded), with a mix of lengths, LIVE/SHORTS, progress and unavailable rows. */
export function fakeVideos(n: number, seed = 1, lang: 'sl' | 'en' = 'sl'): FakeVideo[] {
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const ids = new Set<string>();
  const out: FakeVideo[] = [];
  const channels = ['Izmišljena delavnica', 'Namišljeni kanal', 'Testni studio', 'Lažna kuhinja', 'Ponarejena znanost'];
  for (let i = 0; i < n; i++) {
    let id: string;
    do id = Array.from({ length: 11 }, () => alphabet[Math.floor(rnd() * 64)]).join('');
    while (ids.has(id));
    ids.add(id);
    const r = rnd();
    const ch = Math.floor(rnd() * channels.length);
    if (r < 0.03) {
      out.push({ id, title: lang === 'sl' ? '[Zasebni videoposnetek]' : '[Private video]', unavailable: true });
      continue;
    }
    const secs = 30 + Math.floor(rnd() * 7200);
    const duration = secs >= 3600 ? `${Math.floor(secs / 3600)}:${String(Math.floor(secs / 60) % 60).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}` : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    const views = Math.floor(rnd() * 900) + 1;
    const years = 1 + Math.floor(rnd() * 9);
    out.push({
      id,
      title: `${lang === 'sl' ? 'Izmišljen video' : 'Made-up video'} ${i + 1}`,
      channel: channels[ch]!,
      channelRef: ch % 2 ? `UC${'x'.repeat(20)}${String(ch).padStart(2, '0')}` : `@kanal-${ch}`,
      duration: r < 0.06 ? (lang === 'sl' ? 'V ŽIVO' : 'LIVE') : r < 0.09 ? 'SHORTS' : duration,
      overlayStyle: r < 0.06 ? 'LIVE' : r < 0.09 ? 'SHORTS' : 'DEFAULT',
      views: lang === 'sl' ? `${views} tis. ogledov` : `${views}K views`,
      age: lang === 'sl' ? `pred ${years} leti` : `${years} years ago`,
      ...(rnd() < 0.2 ? { progress: Math.floor(rnd() * 101) } : {}),
    });
  }
  return out;
}

export type FakeYouTube = {
  /** IDs currently on the page (all pages, loaded or not). */
  ids(): string[];
  /** IDs removed through the menu, in order. */
  removed: string[];
  menuOpens: number;
  faults: FakeFaults;
  /** Removes any CAPTCHA/toast (simulates the user solving it). */
  clearBlock(): void;
  /** Re-renders the page from the current (remaining) list, as a reload would. */
  reload(): void;
  destroy(): void;
};

/** Renders the fake page into `root` (default: doc.body). */
export function mountFakeYouTube(doc: Document, opts: FakeOptions, root: Element = doc.body): FakeYouTube {
  const L = LABELS[opts.lang];
  const pageSize = opts.pageSize ?? 100;
  const loadDelay = opts.loadDelayMs ?? 400;
  const removeDelay = opts.removeDelayMs ?? 300;
  const faults: FakeFaults = opts.faults ?? {};
  const failCounts = new Map(faults.failRemove ?? []);
  let all = [...opts.videos];
  let rendered = 0;
  let pages = 0;
  let popup: Element | null = null;
  let menuRow: Element | null = null;
  const state: FakeYouTube = {
    ids: () => all.map((v) => v.id),
    removed: [],
    menuOpens: 0,
    faults,
    clearBlock() {
      doc.querySelectorAll('form#captcha-form, tp-yt-paper-toast#toast').forEach((el) => el.remove());
    },
    reload() {
      render();
    },
    destroy() {
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('keydown', onKey);
      container.remove();
      closeMenu();
    },
  };

  doc.documentElement.setAttribute('lang', opts.lang === 'sl' ? 'sl-SI' : 'en-GB');
  doc.title = `${L.title} - YouTube`;
  const container = doc.createElement('ytd-browse');
  root.append(container);

  const fmt = (n: number) => n.toLocaleString(opts.lang === 'sl' ? 'sl-SI' : 'en-GB');

  function makeRow(v: FakeVideo, index: number): Element {
    const row = doc.createElement('ytd-playlist-video-renderer');
    row.innerHTML = rowHtml(v, index, opts.lang);
    return row;
  }

  function list(): Element {
    return container.querySelector('ytd-playlist-video-list-renderer #contents')!;
  }

  function appendPage() {
    const contents = list();
    contents.querySelector('ytd-continuation-item-renderer')?.remove();
    const next = all.slice(rendered, rendered + pageSize);
    next.forEach((v, i) => contents.append(makeRow(v, rendered + i)));
    rendered += next.length;
    pages += 1;
    if (rendered < all.length) {
      const cont = doc.createElement('ytd-continuation-item-renderer');
      cont.innerHTML = '<tp-yt-paper-spinner active></tp-yt-paper-spinner>';
      let requested = false;
      // YouTube loads the next batch when the spinner comes into view.
      (cont as HTMLElement).scrollIntoView = () => {
        if (requested || (faults.stallAfterPages !== undefined && pages >= faults.stallAfterPages)) return;
        requested = true;
        opts.schedule(() => {
          if (cont.isConnected) appendPage();
        }, loadDelay);
      };
      contents.append(cont);
    }
  }

  function render() {
    closeMenu();
    rendered = 0;
    pages = 0;
    const total = opts.reportedTotal ?? all.length;
    container.innerHTML = `
<ytd-playlist-header-renderer>
  <yt-formatted-string id="title">${L.title}</yt-formatted-string>
  <div class="metadata-stats"><yt-formatted-string class="byline-item"><span>${fmt(total)}</span><span> ${L.videos}</span></yt-formatted-string></div>
</ytd-playlist-header-renderer>
${opts.hiddenUnavailable ? `<ytd-alert-with-button-renderer><div id="text">${L.hidden(opts.hiddenUnavailable)}</div></ytd-alert-with-button-renderer>` : ''}
<ytd-playlist-video-list-renderer><div id="contents"></div></ytd-playlist-video-list-renderer>`;
    appendPage();
  }

  function closeMenu() {
    popup?.closest('ytd-popup-container')?.remove();
    popup = null;
    menuRow = null;
  }

  function videoIdOf(row: Element): string | null {
    const href = row.querySelector('a#video-title')?.getAttribute('href') ?? '';
    return new URL(href, 'https://www.youtube.com').searchParams.get('v');
  }

  function openMenu(row: Element) {
    closeMenu();
    const id = videoIdOf(row);
    if (!id || faults.menuUnresponsive?.has(id)) return;
    state.menuOpens += 1;
    menuRow = row;
    const holder = doc.createElement('ytd-popup-container');
    holder.innerHTML = `<tp-yt-iron-dropdown><ytd-menu-popup-renderer>${[L.queue, L.save, L.remove]
      .map((label, i) => `<ytd-menu-service-item-renderer data-action="${i === 2 ? 'remove' : 'other'}"><yt-formatted-string>${label}</yt-formatted-string></ytd-menu-service-item-renderer>`)
      .join('')}</ytd-menu-popup-renderer></tp-yt-iron-dropdown>`;
    doc.body.append(holder);
    popup = holder.querySelector('ytd-menu-popup-renderer');
    const recycleTo = faults.recycleRowOnOpen?.get(id);
    if (recycleTo) {
      row.querySelectorAll('a#video-title, a#thumbnail').forEach((a) => a.setAttribute('href', `/watch?v=${recycleTo}&list=WL`));
    }
  }

  function remove(row: Element) {
    const id = videoIdOf(row);
    closeMenu();
    if (!id) return;
    const fails = failCounts.get(id) ?? 0;
    if (fails > 0) {
      failCounts.set(id, fails - 1);
      return;
    }
    opts.schedule(() => {
      row.remove();
      rendered = Math.max(0, rendered - 1);
      all = all.filter((v) => v.id !== id);
      state.removed.push(id);
      const n = state.removed.length;
      if (faults.captchaAfter !== undefined && n >= faults.captchaAfter && !doc.querySelector('form#captcha-form')) {
        const form = doc.createElement('form');
        form.id = 'captcha-form';
        doc.body.append(form);
      }
      if (faults.unusualTrafficAfter !== undefined && n >= faults.unusualTrafficAfter && !doc.querySelector('tp-yt-paper-toast#toast')) {
        const toast = doc.createElement('tp-yt-paper-toast');
        toast.id = 'toast';
        toast.textContent = L.traffic;
        doc.body.append(toast);
      }
    }, removeDelay);
  }

  function onClick(e: Event) {
    const target = e.target as Element | null;
    if (!target?.closest) return;
    const button = target.closest('#menu button');
    if (button && container.contains(button)) {
      openMenu(button.closest('ytd-playlist-video-renderer')!);
      return;
    }
    const item = target.closest('ytd-menu-service-item-renderer');
    if (item && popup?.contains(item)) {
      if (item.getAttribute('data-action') === 'remove' && menuRow) remove(menuRow);
      else closeMenu();
    }
  }

  function onKey(e: Event) {
    if ((e as KeyboardEvent).key === 'Escape') closeMenu();
  }

  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKey);
  render();
  return state;
}

/** A virtual clock for tests: wait() advances time and runs whatever the fake page scheduled. */
export class VirtualClock {
  time = 0;
  private tasks: { at: number; fn: () => void }[] = [];

  now = (): number => this.time;

  schedule = (fn: () => void, ms: number): void => {
    this.tasks.push({ at: this.time + ms, fn });
  };

  wait = async (ms: number): Promise<void> => {
    const end = this.time + Math.max(0, ms);
    for (;;) {
      this.tasks.sort((a, b) => a.at - b.at);
      const next = this.tasks[0];
      if (!next || next.at > end) break;
      this.tasks.shift();
      this.time = Math.max(this.time, next.at);
      next.fn();
    }
    this.time = end;
    await Promise.resolve();
  };
}
