/** Trims and collapses whitespace; non-strings become ''. */
export function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
}

/** Lowercase and strip diacritics so "crni" finds "Črni". */
export function foldText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID_RE.test(value);
}

/** Deterministic 64-bit FNV-1a style hash as 16 hex chars (two 32-bit lanes). */
export function hash64(parts: Iterable<string>): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const text of parts) {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b ^ (code + i), 0x85ebca6b);
    }
    a = Math.imul(a ^ 0x1f, 0x01000193);
    b = Math.imul(b ^ 0x1f, 0x85ebca6b);
  }
  return [a, b].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

/** Slovenian count + noun: 1 video, 2 videa, 3 videi, 5 videov (101 video, 102 videa …). */
export function videoCount(n: number): string {
  return countOf(n, ['video', 'videa', 'videi', 'videov']);
}

/** Slovenian count + noun with the forms [1, 2, 3–4, 5+]: countOf(3, ['skupina', 'skupini', 'skupine', 'skupin']). */
export function countOf(n: number, forms: readonly [string, string, string, string]): string {
  const m = Math.abs(n) % 100;
  const noun = m === 1 ? forms[0] : m === 2 ? forms[1] : m === 3 || m === 4 ? forms[2] : forms[3];
  return `${n.toLocaleString('sl-SI')} ${noun}`;
}
