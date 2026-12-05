import { describe, expect, it } from 'vitest';
import { parseExport, validateIngestChunk } from './export-format';

const exportedAt = '2026-12-05T10:00:00.000Z';
const base = { videoId: 'AAAAAAAAAA1', position: 0, title: 'Izmišljen video', channelName: 'Kanal', durationSeconds: 61 };

describe('format v2: durationKind', () => {
  it('LIVE/SHORTS: trajanje ostane prazno, vrsta gre med značke', () => {
    const res = parseExport({
      schemaVersion: 2,
      exportedAt,
      videos: [
        { ...base, durationSeconds: null, durationKind: 'LIVE', badges: ['Samo za člane'] },
        { ...base, videoId: 'BBBBBBBBBB2', position: 1, durationSeconds: 99, durationKind: 'SHORTS' },
        { ...base, videoId: 'CCCCCCCCCC3', position: 2 },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [live, short, plain] = res.data.videos;
    expect(live).toMatchObject({ duration_s: null, badges: ['LIVE', 'Samo za člane'] });
    expect(short).toMatchObject({ duration_s: null, badges: ['SHORTS'] });
    expect(plain).toMatchObject({ duration_s: 61, badges: [] });
  });

  it('neznana vrsta (novejša skripta) se prezre, trajanje ostane', () => {
    const res = parseExport({ schemaVersion: 2, exportedAt, videos: [{ ...base, durationKind: 'VR' }] });
    expect(res.ok && res.data.invalid).toEqual([]);
    expect(res.ok && res.data.videos[0]).toMatchObject({ duration_s: 61, badges: [] });
  });

  it('v1 brez durationKind še vedno deluje', () => {
    const res = parseExport({ schemaVersion: 1, exportedAt, videos: [{ videoId: 'AAAAAAAAAA1', title: 'x', position: 0 }] });
    expect(res.ok).toBe(true);
  });
});

describe('validateIngestChunk', () => {
  it('sprejme veljaven kos in odstrani neznana polja', () => {
    const res = validateIngestChunk(exportedAt, [{ ...base, extra: 'x' }]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.videos[0]).not.toHaveProperty('extra');
  });

  it.each([
    ['prazen kos', []],
    ['ni seznam', { videoId: 'x' }],
    ['neveljaven ID', [{ ...base, videoId: 'kratek' }]],
    ['podvojen ID', [base, { ...base, position: 1 }]],
  ])('zavrne: %s', (_label, videos) => {
    expect(validateIngestChunk(exportedAt, videos).ok).toBe(false);
  });

  it('zavrne prevelik kos', () => {
    const many = Array.from({ length: 5001 }, (_, i) => ({ ...base, videoId: `v${String(i).padStart(10, '0')}`, position: i }));
    expect(validateIngestChunk(exportedAt, many).ok).toBe(false);
  });
});
