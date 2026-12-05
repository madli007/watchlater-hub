/**
 * Mock lab (dev only, `npm run dev:mock`, never in the build): renders the fake Watch Later page,
 * stubs Tampermonkey's GM_* APIs and runs the BUILT userscript (packages/userscript/dist, built with
 * `npm run build:mock -w @wlh/userscript`). GM_xmlhttpRequest goes to mockEdge, i.e. the same Edge
 * Function handlers and RPCs as production, on the PGlite database the hub tabs share.
 *
 * URL parameters: ?n=60&lang=sl&page=100&captchaAfter=5&trafficAfter=5&menuDead=<videoId>&reset=1
 * window.__lab: { yt, clearGm(), clearBlock() }
 */
import { mockEdge } from '../src/lib/mock-backend';
import { fakeVideos, mountFakeYouTube, type FakeFaults } from '../../../packages/userscript/src/testing/fake-youtube';
import userscript from '../../../packages/userscript/dist/watchlater-hub.user.js?raw';

const params = new URLSearchParams(location.search);
const GM_PREFIX = 'wlh-lab-gm:';

if (import.meta.env.MODE !== 'mock') {
  document.body.textContent = 'Laboratorij deluje samo v načinu mock (npm run dev:mock).';
  throw new Error('lab requires --mode mock');
}
if (!userscript.includes('/__mock_supabase')) {
  document.body.textContent = 'Skripta ni zgrajena za mock: npm run build:mock -w @wlh/userscript';
  throw new Error('userscript not built for mock');
}

const lang = params.get('lang') === 'en' ? 'en' : 'sl';
const num = (k: string) => (params.has(k) ? Number(params.get(k)) : undefined);
const faults: FakeFaults = {
  captchaAfter: num('captchaAfter'),
  unusualTrafficAfter: num('trafficAfter'),
  menuUnresponsive: new Set(params.getAll('menuDead')),
};

// The list survives reloads (like the real Watch Later): removed IDs are remembered in localStorage.
const LIST_KEY = 'wlh-lab-removed';
if (params.get('reset')) localStorage.removeItem(LIST_KEY);
const removedBefore = new Set<string>(JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]'));
const videos = fakeVideos(num('n') ?? 60, num('seed') ?? 42, lang).filter((v) => !removedBefore.has(v.id));

const yt = mountFakeYouTube(document, {
  lang,
  videos,
  pageSize: num('page') ?? 25,
  hiddenUnavailable: num('hidden'),
  loadDelayMs: 300,
  removeDelayMs: 250,
  schedule: (fn, ms) => void setTimeout(fn, ms),
  faults,
});
const persist = setInterval(() => localStorage.setItem(LIST_KEY, JSON.stringify([...removedBefore, ...yt.removed])), 500);

type GmDetails = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  data?: string;
  onload(res: { status: number; responseText: string }): void;
  onerror(res: unknown): void;
  ontimeout(): void;
};

const w = window as unknown as Record<string, unknown>;
w.GM_getValue = (key: string, def: unknown) => {
  const raw = localStorage.getItem(GM_PREFIX + key);
  return raw === null ? def : JSON.parse(raw);
};
w.GM_setValue = (key: string, value: unknown) => localStorage.setItem(GM_PREFIX + key, JSON.stringify(value));
w.GM_xmlhttpRequest = (d: GmDetails) => {
  // Like @connect: only the (mock) Supabase host is reachable.
  if (!d.url.startsWith(`${location.origin}/__mock_supabase/functions/v1/`)) {
    setTimeout(() => d.onerror({ error: 'blocked by @connect' }), 0);
    return;
  }
  mockEdge({ method: d.method, url: d.url, headers: d.headers ?? {}, body: d.data })
    .then((res) => d.onload({ status: res.status, responseText: res.text }))
    .catch(() => d.onerror({ error: 'network' }));
};
w.__lab = {
  yt,
  clearGm() {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(GM_PREFIX))
      .forEach((k) => localStorage.removeItem(k));
  },
  clearBlock: () => yt.clearBlock(),
  stop: () => clearInterval(persist),
};

// The userscript only runs on youtube.com/playlist?list=WL.
history.replaceState(null, '', `/playlist?list=WL&lab=${encodeURIComponent(location.search)}`);
const script = document.createElement('script');
script.textContent = userscript;
document.body.append(script);
