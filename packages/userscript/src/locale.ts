import { cleanText } from '@wlh/domain';
import { SELECTORS } from './selectors';

/**
 * Language of YouTube's UI, from <html lang>. Only sl and en are understood; for any other language
 * the script keeps the raw texts (the hub parses them later) and warns before sending.
 */
export type Locale = 'sl' | 'en' | 'unknown';

export function detectLocale(doc: Document): { locale: Locale; lang: string } {
  const lang = (doc.documentElement.getAttribute('lang') ?? '').trim().toLowerCase();
  if (lang === 'sl' || lang.startsWith('sl-')) return { locale: 'sl', lang };
  if (lang === 'en' || lang.startsWith('en-')) return { locale: 'en', lang };
  return { locale: 'unknown', lang };
}

export const VIEWS_WORD = /\b(?:views?|ogled(?:ov|a|i)?)\b|^(?:no views|ni ogledov|brez ogledov)$/iu;

/** "4.821", "4,821", "4 821" → 4821. */
export function parseCount(text: string): number | null {
  const m = text.match(/\d[\d.,\s]*/u);
  if (!m) return null;
  const digits = m[0].replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
}

const TOTAL_RE: Record<Exclude<Locale, 'unknown'>, RegExp> = {
  en: /(\d[\d.,\s]*)\s*videos?\b/iu,
  sl: /(\d[\d.,\s]*)\s*videoposnet/iu,
};

/** "4.821 videoposnetkov" / "4,821 videos" in the playlist header. */
export function readReportedTotal(doc: Document, locale: Locale): number | null {
  const header = doc.querySelector(SELECTORS.header);
  if (!header) return null;
  const text = cleanText(header.textContent);
  const patterns = locale === 'unknown' ? Object.values(TOTAL_RE) : [TOTAL_RE[locale]];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return parseCount(m[1]!);
  }
  return null;
}

/** "12 unavailable videos are hidden" / "Skritih je 12 nedosegljivih videoposnetkov". */
export function readHiddenUnavailable(doc: Document): number | null {
  for (const el of doc.querySelectorAll(SELECTORS.alerts)) {
    const text = cleanText(el.textContent);
    if (/unavailable videos? (?:is|are) hidden|skrit\p{L}*\s.*(?:nedosegljiv|nerazpoložljiv|nedostopn)|(?:nedosegljiv|nerazpoložljiv|nedostopn)\p{L}*.*skrit/iu.test(text)) {
      return parseCount(text);
    }
  }
  return null;
}

/** Labels of the "Remove from Watch later" menu item (0.9.0 patterns, all compared lowercased). */
const REMOVE_LABELS = [
  /^remove from watch later$/u,
  /^remove from playlist$/u,
  /^odstrani iz (?:[»„"]?poznejši ogled[«“"]?|[»„"]?poznejšega ogleda[«“"]?)$/u,
  /^odstrani (?:iz|s) seznama (?:za )?[»„"]?poznejš(?:i ogled|ega ogleda)[«“"]?$/u,
  /^odstrani (?:iz|s) seznama predvajanja$/u,
];

export function isRemoveLabel(label: string): boolean {
  const l = cleanText(label).toLowerCase();
  return REMOVE_LABELS.some((re) => re.test(l));
}

/** Duration overlays that are not a length. */
export const SPECIAL_DURATION: { kind: 'LIVE' | 'PREMIERE' | 'SHORTS' | 'UPCOMING'; re: RegExp }[] = [
  { kind: 'LIVE', re: /^(?:live|v živo|v zivo|neposredno)$/iu },
  { kind: 'PREMIERE', re: /^(?:premiere|premiera)$/iu },
  { kind: 'UPCOMING', re: /^(?:upcoming|kmalu|prihaja)$/iu },
  { kind: 'SHORTS', re: /^(?:shorts|short)$/iu },
];

/** "[Private video]", "[Deleted video]", "[Zasebni videoposnetek]", "[Izbrisani videoposnetek]" … */
export const UNAVAILABLE_TITLE = /^\[.+\]$/u;

/** Signs that YouTube is blocking automation: stop at once, no retries. */
export const BLOCK_TEXT = /unusual traffic|our systems have detected|are you a robot|neobičajen promet|nenavaden promet|nenavadno dejavnost|niste robot/iu;
/** Generic YouTube error toast: also stop (something is off). */
export const ERROR_TEXT = /something went wrong|try again later|prišlo je do napake|poskusite znova pozneje/iu;
