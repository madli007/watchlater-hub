import { cleanText, isBareCount, isVideoId, parseChannelUrl, parseDurationText, parseRelativeAge, parseViewCount, type ExportV2Video } from '@wlh/domain';
import { SPECIAL_DURATION, UNAVAILABLE_TITLE, VIEWS_WORD, type Locale } from './locale';
import { SELECTORS } from './selectors';

/** The video ID of a playlist row (from the title or thumbnail link), or null. */
export function readVideoId(row: Element): string | null {
  const href = row.querySelector(SELECTORS.title)?.getAttribute('href') || row.querySelector(SELECTORS.thumbnailLink)?.getAttribute('href') || '';
  if (!href) return null;
  try {
    const id = new URL(href, 'https://www.youtube.com').searchParams.get('v');
    return isVideoId(id) ? id : null;
  } catch {
    return null;
  }
}

function readDuration(row: Element): Pick<ExportV2Video, 'durationSeconds' | 'durationKind'> {
  for (const overlay of row.querySelectorAll(SELECTORS.durationOverlay)) {
    const style = (overlay.getAttribute('overlay-style') ?? '').toUpperCase();
    const text = cleanText(overlay.querySelector(SELECTORS.durationText)?.textContent ?? overlay.textContent);
    const seconds = parseDurationText(text);
    if (seconds !== null) return { durationSeconds: seconds, durationKind: null };
    if (style === 'LIVE' || style === 'SHORTS' || style === 'UPCOMING') return { durationSeconds: null, durationKind: style };
    const special = SPECIAL_DURATION.find((s) => s.re.test(text));
    if (special) return { durationSeconds: null, durationKind: special.kind };
  }
  return { durationSeconds: null, durationKind: null };
}

function readProgress(row: Element): number | null {
  const el = row.querySelector<HTMLElement>(SELECTORS.progress);
  if (!el) return null;
  const width = el.style.width || el.getAttribute('style')?.match(/width:\s*([\d.]+)%/)?.[1] || '';
  const pct = Number.parseFloat(width);
  return Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : null;
}

function readMetadata(row: Element, channelName: string, locale: Locale): { viewsText: string; publishedText: string } {
  const parts = [...row.querySelectorAll(SELECTORS.metadataParts)]
    .map((s) => cleanText(s.textContent))
    .filter((t) => t && !/^[•·]$/u.test(t) && t !== channelName);
  if (locale === 'unknown') return { viewsText: parts[0] ?? '', publishedText: parts[1] ?? '' };
  const viewsText = parts.find((p) => VIEWS_WORD.test(p)) ?? parts.find(isBareCount) ?? '';
  const publishedText = parts.find((p) => p !== viewsText && parseRelativeAge(p)) ?? parts.find((p) => p !== viewsText) ?? '';
  return { viewsText, publishedText };
}

/**
 * Reads one playlist row into the v2 format. Raw texts (views, age) are kept so the hub can parse
 * them again later; numbers are only filled in for languages the script understands.
 */
export function extractRow(row: Element, position: number, locale: Locale): ExportV2Video | null {
  const videoId = readVideoId(row);
  if (!videoId) return null;
  const titleEl = row.querySelector(SELECTORS.title);
  const title = cleanText(titleEl?.getAttribute('title') || titleEl?.textContent);
  const channelEl = row.querySelector(SELECTORS.channel);
  const channelName = cleanText(channelEl?.textContent);
  const { channelId, handle } = parseChannelUrl(channelEl?.getAttribute('href') ?? '');
  const { viewsText, publishedText } = readMetadata(row, channelName, locale);
  const duration = readDuration(row);
  const img = row.querySelector<HTMLImageElement>(SELECTORS.thumbnailImg);
  const thumbnailUrl = img?.getAttribute('src') || '';
  const badges = [...row.querySelectorAll(SELECTORS.badge)].map((b) => cleanText(b.textContent)).filter(Boolean);
  const isUnavailable = !title || (!channelEl && UNAVAILABLE_TITLE.test(title));
  return {
    videoId,
    position,
    title,
    channelId,
    channelName: channelName || undefined,
    channelHandle: handle,
    ...duration,
    publishedText: publishedText || undefined,
    viewsText: viewsText || undefined,
    viewCount: locale === 'unknown' ? null : parseViewCount(viewsText),
    watchProgressPct: readProgress(row),
    isUnavailable,
    badges: [...new Set(badges)],
    thumbnailUrl: thumbnailUrl.startsWith('https://i.ytimg.com/') ? thumbnailUrl : undefined,
  };
}

export type HealthCheck = { ok: true; checked: number } | { ok: false; checked: number; message: string };

/**
 * Start-up check: the first 10 (available) rows must have a title, channel and duration. If not,
 * YouTube changed its markup — stop and say so instead of exporting empty fields.
 */
export function healthCheck(videos: readonly ExportV2Video[]): HealthCheck {
  const sample = videos.filter((v) => !v.isUnavailable).slice(0, 10);
  if (!sample.length) return { ok: false, checked: 0, message: 'Na strani ni najdenih videov (selektor vrstice ne deluje ali je seznam prazen).' };
  const missing: string[] = [];
  const count = (label: string, n: number) => {
    if (n) missing.push(`${label} (${n}/${sample.length})`);
  };
  count('naslov', sample.filter((v) => !v.title).length);
  count('kanal', sample.filter((v) => !v.channelName).length);
  count('trajanje', sample.filter((v) => v.durationSeconds == null && !v.durationKind).length);
  if (missing.length) {
    return {
      ok: false,
      checked: sample.length,
      message: `YouTube je verjetno spremenil stran: manjka ${missing.join(', ')}. Izvoz je ustavljen, da ne pošlje praznih polj. Posodobi skripto (selektorji v selectors.ts).`,
    };
  }
  return { ok: true, checked: sample.length };
}
