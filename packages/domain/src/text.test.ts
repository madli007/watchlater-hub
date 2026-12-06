import { describe, expect, it } from 'vitest';
import { countOf, videoCount } from './text';

describe('Slovenian counts', () => {
  it('uses the 1 / 2 / 3–4 / 5+ forms, also past 100', () => {
    const forms = ['skupina', 'skupini', 'skupine', 'skupin'] as const;
    expect([0, 1, 2, 3, 4, 5, 101, 102, 104, 111].map((n) => countOf(n, forms))).toEqual([
      '0 skupin',
      '1 skupina',
      '2 skupini',
      '3 skupine',
      '4 skupine',
      '5 skupin',
      '101 skupina',
      '102 skupini',
      '104 skupine',
      '111 skupin',
    ]);
    expect(videoCount(3)).toBe('3 videi');
  });
});
