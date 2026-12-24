import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseExport } from '@wlh/domain';
import { describe, expect, it } from 'vitest';
import { extractRow, healthCheck } from '../src/extract';
import { buildExport, checkExport, exportWarnings } from '../src/export';
import { loadAll } from '../src/load';
import { detectLocale, isRemoveLabel, readHiddenUnavailable, readReportedTotal } from '../src/locale';
import { SELECTORS } from '../src/selectors';
import { VirtualClock } from '../src/testing/fake-youtube';

function fixture(name: string): Document {
  const html = readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
  return new DOMParser().parseFromString(html, 'text/html');
}

function rows(doc: Document) {
  const { locale } = detectLocale(doc);
  return [...doc.querySelectorAll(SELECTORS.row)].map((r, i) => extractRow(r, i, locale)!);
}

describe('branje strani (slovenski fixture)', () => {
  const doc = fixture('watch-later-sl.html');
  const videos = rows(doc);

  it('jezik, skupno število in skriti nedostopni', () => {
    expect(detectLocale(doc)).toEqual({ locale: 'sl', lang: 'sl-si' });
    expect(readReportedTotal(doc, 'sl')).toBe(4821);
    expect(readHiddenUnavailable(doc)).toBe(12);
  });

  it('navaden video z ročico, trajanjem, napredkom in ogledi', () => {
    expect(videos[0]).toMatchObject({
      videoId: 'AAAAAAAAAA1',
      position: 0,
      title: 'Kako deluje izmišljen motor',
      channelName: 'Izmišljena delavnica',
      channelHandle: '@izmisljena-delavnica',
      channelId: null,
      durationSeconds: 3723,
      durationKind: null,
      watchProgressPct: 85,
      viewsText: '1,2 tis. ogledov',
      viewCount: 1200,
      publishedText: 'pred 5 leti',
      isUnavailable: false,
      thumbnailUrl: 'https://i.ytimg.com/vi/AAAAAAAAAA1/hqdefault.jpg',
    });
  });

  it('kanal UC…, značka, brez napredka', () => {
    expect(videos[1]).toMatchObject({
      videoId: 'BBBBBBBBBB2',
      channelId: 'UCabcdefghijklmnopqrstuv',
      durationSeconds: 754,
      watchProgressPct: null,
      viewCount: 12345,
      badges: ['Samo za člane'],
    });
  });

  it('V ŽIVO in SHORTS nista trajanje', () => {
    expect(videos[2]).toMatchObject({ videoId: 'CCCCCCCCCC3', durationSeconds: null, durationKind: 'LIVE' });
    expect(videos[3]).toMatchObject({ videoId: 'DDDDDDDDDD4', durationSeconds: null, durationKind: 'SHORTS', viewsText: 'Ni ogledov' });
  });

  it('nedostopen video', () => {
    expect(videos[4]).toMatchObject({ videoId: 'EEEEEEEEEE5', title: '[Zasebni videoposnetek]', isUnavailable: true });
  });

  it('preverjanje ob zagonu je v redu', () => {
    expect(healthCheck(videos)).toEqual({ ok: true, checked: 4 });
  });
});

describe('skrajšan slovenski zapis (YouTube, december 2026)', () => {
  function shortDoc(views: string, age: string): Document {
    const doc = fixture('watch-later-sl.html');
    doc.querySelectorAll('#metadata-line').forEach((el) => {
      el.innerHTML = `<span>${views}</span><span>${age}</span>`;
    });
    return doc;
  }

  it.each([
    ['19 tis.', 'pred 3 ted.', 19_000],
    ['1,1 mio.', 'pred 5 mes.', 1_100_000],
    ['113', 'pred 1 l.', 113],
    ['1 tis.', 'pred 3 leti', 1000],
  ])('%s | %s', (views, age, count) => {
    expect(rows(shortDoc(views, age))[0]).toMatchObject({ viewsText: views, viewCount: count, publishedText: age });
  });

  it('neznan zapis starosti ohrani besedilo in sproži opozorilo', () => {
    const videos = rows(shortDoc('19 tis.', 'pred 3 xyz.'));
    expect(videos[0]).toMatchObject({ viewsText: '19 tis.', publishedText: 'pred 3 xyz.' });
    const load = { videos, complete: true, reportedTotal: null, hiddenUnavailable: null } as unknown as Parameters<typeof exportWarnings>[0];
    const warnings = exportWarnings(load, 'sl');
    expect(warnings.map((w) => w.code)).toEqual(['script_age']);
    expect(warnings[0]!.message).toContain('pred 3 xyz.');
  });
});

describe('branje strani (angleški fixture, novejša oznaka)', () => {
  const doc = fixture('watch-later-en.html');
  const videos = rows(doc);

  it('glava "view model" in opozorilo', () => {
    expect(readReportedTotal(doc, 'en')).toBe(1204);
    expect(readHiddenUnavailable(doc)).toBe(3);
  });

  it('#video-info, značka trajanja, 100 % napredka, UPCOMING', () => {
    expect(videos[0]).toMatchObject({ videoId: 'FFFFFFFFFF6', durationSeconds: 485, watchProgressPct: 100, viewCount: 1_200_000, publishedText: '5 years ago' });
    expect(videos[1]).toMatchObject({ videoId: 'GGGGGGGGGG7', durationKind: 'UPCOMING', durationSeconds: null });
    expect(videos[2]).toMatchObject({ videoId: 'HHHHHHHHHH8', isUnavailable: true });
  });
});

describe('preverjanje ob zagonu', () => {
  it('pokvarjen selektor kanala ustavi izvoz', () => {
    const doc = fixture('watch-later-sl.html');
    doc.querySelectorAll('ytd-channel-name').forEach((el) => el.remove());
    const res = healthCheck(rows(doc));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/manjka kanal \(4\/4\)/);
  });

  it('prazna stran', () => {
    expect(healthCheck([]).ok).toBe(false);
  });
});

describe('oznake menija (vzorci 0.9.0)', () => {
  it.each([
    ['Remove from Watch later', true],
    ['Odstrani iz seznama Poznejši ogled', true],
    ['Odstrani iz »Poznejši ogled«', true],
    ['Odstrani s seznama predvajanja', true],
    ['Shrani na seznam predvajanja', false],
    ['Remove from queue', false],
  ])('%s → %s', (label, expected) => {
    expect(isRemoveLabel(label)).toBe(expected);
  });
});

describe('izvoz iz fixtura', () => {
  it('hubov parser sprejme v2 brez neveljavnih vnosov; LIVE → značka', async () => {
    const doc = fixture('watch-later-sl.html');
    doc.querySelector(SELECTORS.continuation)?.remove();
    const clock = new VirtualClock();
    const load = await loadAll(doc, 'sl', clock);
    expect(load.complete).toBe(true);
    const exp = buildExport(load, { exportedAt: '2026-12-05T10:00:00.000Z', locale: 'sl', lang: 'sl-si', version: '1.0.0' });
    expect(checkExport(exp)).toEqual({ ok: true });
    const parsed = parseExport(JSON.parse(JSON.stringify(exp)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const live = parsed.data.videos.find((v) => v.video_id === 'CCCCCCCCCC3');
    expect(live?.duration_s).toBeNull();
    expect(live?.badges).toContain('LIVE');
    // 5 exported of a reported 4.821 → warnings for missing and hidden videos.
    expect(exportWarnings(load, 'sl').map((w) => w.code)).toEqual(['script_missing', 'script_hidden_unavailable']);
  });
});
