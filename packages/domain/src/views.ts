import { cleanText } from './text';

const MULTIPLIERS: { re: RegExp; factor: number }[] = [
  { re: /^(?:k|tis\.?|thousand)$/u, factor: 1e3 },
  { re: /^(?:m|mio\.?|mil\.?|million|millions)$/u, factor: 1e6 },
  { re: /^(?:b|mrd\.?|billion|billions)$/u, factor: 1e9 },
];

/**
 * "1,2 tis. ogledov" → 1200, "1.2M views" → 1200000, "12.345 ogledov" → 12345, "No views" → 0.
 * Without a suffix every separator is a thousands separator (the old hub read "12.345" as 12).
 */
export function parseViewCount(value: unknown): number | null {
  const text = cleanText(value).toLowerCase();
  if (!text) return null;
  if (/^(?:no views|ni ogledov|brez ogledov)/u.test(text)) return 0;
  const m = text.match(/(\d(?:[\d., \u00a0\u202f]*\d)?)\s*([\p{L}.]*)/u);
  if (!m) return null;
  const raw = m[1]!.replace(/[ \u00a0\u202f]/g, '');
  const suffix = m[2]!;
  const multiplier = MULTIPLIERS.find((x) => x.re.test(suffix))?.factor;
  if (multiplier) {
    const n = Number(raw.replace(',', '.'));
    return Number.isFinite(n) ? Math.round(n * multiplier) : null;
  }
  const digits = raw.replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
}

/** A count with no noun: "19 tis.", "1,1 mio.", "113", "1.2M" (Slovenian playlist rows omit "ogledov"). */
export function isBareCount(value: unknown): boolean {
  return /^\d[\d., ]*(?:k|tis\.?|m|mio\.?|mil\.?|b|mrd\.?)?$/iu.test(cleanText(value));
}

export function formatViews(count: number | null | undefined): string {
  if (count === null || count === undefined) return '–';
  if (count >= 1e9) return `${(count / 1e9).toLocaleString('sl-SI', { maximumFractionDigits: 1 })} mrd.`;
  if (count >= 1e6) return `${(count / 1e6).toLocaleString('sl-SI', { maximumFractionDigits: 1 })} mio.`;
  if (count >= 1e3) return `${(count / 1e3).toLocaleString('sl-SI', { maximumFractionDigits: 1 })} tis.`;
  return String(count);
}
