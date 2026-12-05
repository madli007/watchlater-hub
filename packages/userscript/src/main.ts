// Watch Later Hub userscript: export → hub, approved plan ← hub, slow deletion on YouTube, report → hub.
// No unofficial YouTube or Google APIs: only the page's DOM and its menus.
import { gmStore, gmTransport } from './gm';
import { mountPanel } from './ui';

declare const __HUB_URL__: string;
declare const __SCRIPT_VERSION__: string;

function isWatchLaterPage(): boolean {
  return location.pathname === '/playlist' && new URLSearchParams(location.search).get('list') === 'WL';
}

function visible(el: Element): boolean {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
}

function localDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let panel: { destroy(): void } | null = null;

function sync() {
  if (isWatchLaterPage() && !panel) {
    panel = mountPanel({
      doc: document,
      version: __SCRIPT_VERSION__,
      store: gmStore(__HUB_URL__),
      transport: gmTransport,
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      random: () => Math.random(),
      visible,
      isWatchLaterPage,
      today: localDate,
      newId: () => crypto.randomUUID(),
    });
  } else if (!isWatchLaterPage() && panel) {
    panel.destroy();
    panel = null;
  }
}

sync();
// YouTube is a single-page app: follow its navigation.
document.addEventListener('yt-navigate-finish', sync);
window.addEventListener('popstate', sync);
