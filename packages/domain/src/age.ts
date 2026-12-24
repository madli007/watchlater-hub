import { cleanText } from './text';

export const MONTH_DAYS = 365.25 / 12;
export const YEAR_DAYS = 365.25;
const DAY_MS = 86_400_000;

/**
 * Units YouTube uses in "5 years ago" / "pred 5 leti". Whole words only: the old hub matched
 * prefixes, so "1.2M views" was read as 1.2 minutes. Playlist rows use abbreviations: "pred 3 ted.",
 * "pred 5 mes.", "pred 2 l." (but "pred 3 leti"). "m" is left out: minutes, months or millions.
 */
const UNITS: { re: RegExp; days: number }[] = [
  { re: /^(?:seconds?|secs?|sekund\p{L}*)$/u, days: 1 / 86_400 },
  { re: /^(?:minutes?|mins?|minut\p{L}*)$/u, days: 1 / 1_440 },
  { re: /^(?:hours?|hrs?|h|ur[aeio]?|urama|urami)$/u, days: 1 / 24 },
  { re: /^(?:days?|d|dan|dni|dne|dnev\p{L}*)$/u, days: 1 },
  { re: /^(?:weeks?|wks?|w|ted|teden|tedn\p{L}*)$/u, days: 7 },
  { re: /^(?:months?|mos?|mes|mesec\p{L}*)$/u, days: MONTH_DAYS },
  { re: /^(?:years?|yrs?|y|l|leto|let\p{L}*)$/u, days: YEAR_DAYS },
];

function unitDays(word: string): number | undefined {
  const w = word.toLowerCase().replace(/[.,;:)]+$/u, '');
  return UNITS.find((u) => u.re.test(w))?.days;
}

export type RelativeAge = {
  /** Best estimate of the age in days. */
  days: number;
  /** The true age lies in [minDays, maxDays] (YouTube floors to whole units). */
  minDays: number;
  maxDays: number;
};

function fromAmount(amount: number, unit: number): RelativeAge {
  // Sub-day units are precise enough; for days and above take the middle of the floored unit.
  const coarse = unit >= 1;
  return {
    days: coarse ? (amount + 0.5) * unit : amount * unit,
    minDays: amount * unit,
    maxDays: (amount + 1) * unit,
  };
}

/**
 * Parses YouTube's relative upload age in Slovenian or English ("pred 3 meseci", "5 years ago",
 * "Pretočno predvajano pred 2 tednoma", "a year ago", "pred enim letom", "včeraj").
 * Returns null for anything it does not understand. Never looks at the current time.
 */
export function parseRelativeAge(value: unknown): RelativeAge | null {
  const text = cleanText(value).toLowerCase();
  if (!text) return null;
  if (/(?:^|\s)(?:today|danes|just now|pravkar)(?:$|\s)/u.test(text)) return { days: 0, minDays: 0, maxDays: 1 };
  if (/(?:^|\s)(?:yesterday|včeraj|vceraj)(?:$|\s)/u.test(text)) return { days: 1, minDays: 1, maxDays: 2 };

  for (const m of text.matchAll(/(\d+(?:[.,]\d+)?)\s*([\p{L}.]+)/gu)) {
    const unit = unitDays(m[2]!);
    if (unit !== undefined) return fromAmount(Number(m[1]!.replace(',', '.')), unit);
  }

  const single = text.match(/(?:\b(?:a|an|one)\s+(\p{L}+)\s+ago\b|\bpred\s+(?:enim|eno|en|eden|ena)\s+(\p{L}+))/u);
  if (single) {
    const unit = unitDays(single[1] ?? single[2]!);
    if (unit !== undefined) return fromAmount(1, unit);
  }
  return null;
}

export function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export type ApproxDate = { date: string; min: string; max: string };

/**
 * Approximate publish date = exportedAt − age. `exportedAt` comes from the export file, never `Date.now()`
 * (the old hub kept the text and compared it to "now", so ages froze between imports).
 */
export function approxPublishedDate(exportedAt: string, publishedText: unknown): ApproxDate | null {
  const base = Date.parse(exportedAt);
  if (!Number.isFinite(base)) return null;
  const text = cleanText(publishedText);
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (iso) return { date: iso[1]!, min: iso[1]!, max: iso[1]! };
  const age = parseRelativeAge(text);
  if (!age) return null;
  return {
    date: isoDate(base - age.days * DAY_MS),
    min: isoDate(base - age.maxDays * DAY_MS),
    max: isoDate(base - age.minDays * DAY_MS),
  };
}

/**
 * Keeps the previous estimate while the new one still agrees with it, so the date does not drift a
 * month every time "5 years ago" is imported again; replaces it once it falls outside the new range.
 */
export function mergePublishedDate(previous: string | null | undefined, estimate: ApproxDate | null): string | null {
  if (!estimate) return previous ?? null;
  if (previous && previous >= estimate.min && previous <= estimate.max) return previous;
  return estimate.date;
}

/** Whole days between an ISO date and `today` (YYYY-MM-DD); null when unknown. */
export function ageInDays(publishedAtApprox: string | null | undefined, today: string): number | null {
  if (!publishedAtApprox) return null;
  const a = Date.parse(publishedAtApprox + 'T00:00:00Z');
  const b = Date.parse(today + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / DAY_MS));
}

export const AGE_BUCKETS = [
  { key: '0-7d', label: 'do 7 dni', min: 0, max: 7 },
  { key: '8-30d', label: '8–30 dni', min: 8, max: 30 },
  { key: '1-3m', label: '1–3 mesece', min: 31, max: Math.round(MONTH_DAYS * 3) },
  { key: '3-6m', label: '3–6 mesecev', min: Math.round(MONTH_DAYS * 3) + 1, max: Math.round(MONTH_DAYS * 6) },
  { key: '6-12m', label: '6–12 mesecev', min: Math.round(MONTH_DAYS * 6) + 1, max: 365 },
  { key: '1-2y', label: '1–2 leti', min: 366, max: 730 },
  { key: '2-5y', label: '2–5 let', min: 731, max: 1826 },
  { key: '5y+', label: 'več kot 5 let', min: 1827, max: Number.POSITIVE_INFINITY },
] as const;

export type AgeBucketKey = (typeof AGE_BUCKETS)[number]['key'] | 'unknown';

export function ageBucket(days: number | null): AgeBucketKey {
  if (days === null || !Number.isFinite(days)) return 'unknown';
  return AGE_BUCKETS.find((b) => days >= b.min && days <= b.max)?.key ?? 'unknown';
}

/** "pred 3 leti" style label for the UI, computed from the stored date and today. */
export function formatAge(days: number | null): string {
  if (days === null) return 'neznano';
  if (days < 1) return 'danes';
  if (days < 2) return 'včeraj';
  if (days < 14) return `pred ${days} dnevi`;
  if (days < 60) return `pred ${Math.round(days / 7)} tedni`;
  if (days < 365) return `pred ${Math.round(days / MONTH_DAYS)} meseci`;
  const years = Math.floor(days / YEAR_DAYS);
  return years === 1 ? 'pred 1 letom' : years === 2 ? 'pred 2 letoma' : `pred ${years} leti`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

/** "12:34" / "1:02:03" → seconds. */
export function parseDurationText(value: unknown): number | null {
  const text = cleanText(value);
  if (!/^\d{1,3}(?::\d{1,2}){1,2}$/.test(text)) return null;
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}
