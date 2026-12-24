import { describe, expect, it } from 'vitest';
import { ageBucket, ageInDays, approxPublishedDate, formatDuration, mergePublishedDate, parseDurationText, parseRelativeAge } from './age';
import { channelKey, parseChannelUrl, sameChannel } from './channel';
import { isBareCount, parseViewCount } from './views';

const days = (text: string) => parseRelativeAge(text)?.minDays;

describe('parseRelativeAge (Slovenian and English, from the old ui-domain tests)', () => {
  it.each([
    ['pred 22 urami', 22 / 24],
    ['pred 2 tednoma', 14],
    ['pred 1 mesecem', 365.25 / 12],
    ['pred 2 mesecema', (2 * 365.25) / 12],
    ['pred 3 meseci', (3 * 365.25) / 12],
    ['pred 1 letom', 365.25],
    ['pred 11 leti', 11 * 365.25],
    ['pred 5 dnevi', 5],
    ['pred 2 dnevoma', 2],
    ['pred 1 dnevom', 1],
    ['pred 3 minutami', 3 / 1440],
    ['5 years ago', 5 * 365.25],
    ['2 weeks ago', 14],
    ['Streamed 3 days ago', 3],
    ['a year ago', 365.25],
    ['an hour ago', 1 / 24],
    ['pred enim mesecem', 365.25 / 12],
    ['pred eno uro', 1 / 24],
    ['42 tis. ogledov · Pretočno predvajano pred 5 meseci', (5 * 365.25) / 12],
    ['1.2M views · 3 years ago', 3 * 365.25],
    ['pred 3 ted.', 21],
    ['pred 1 mes.', 365.25 / 12],
    ['Pretočno predvajano pred 2 mes.', (2 * 365.25) / 12],
    ['pred 1 l.', 365.25],
    ['pred 2 l.', 2 * 365.25],
    ['pred 1 uro', 1 / 24],
    ['3mo ago', (3 * 365.25) / 12],
    ['2y ago', 2 * 365.25],
    ['danes', 0],
    ['včeraj', 1],
  ])('%s', (text, expected) => {
    expect(days(text)).toBeCloseTo(expected, 6);
  });

  it.each(['', 'neznano', '1.2M views', '19 tis.', '1,1 mio.', '113', '1.2M', '12:34', 'Novo'])('returns null for %j', (text) => {
    expect(parseRelativeAge(text)).toBeNull();
  });

  it('uses the middle of the floored unit for coarse units, exact value for hours', () => {
    expect(parseRelativeAge('5 years ago')).toEqual({ days: 5.5 * 365.25, minDays: 5 * 365.25, maxDays: 6 * 365.25 });
    expect(parseRelativeAge('pred 3 urami')!.days).toBeCloseTo(3 / 24);
  });
});

describe('isBareCount', () => {
  it.each(['19 tis.', '1,1 mio.', '113', '12.345', '1.2M'])('%s is a count', (t) => expect(isBareCount(t)).toBe(true));
  it.each(['', 'pred 3 ted.', '815 gledalcev', '3 years ago', '12:34'])('%j is not', (t) => expect(isBareCount(t)).toBe(false));
});

describe('approxPublishedDate: always relative to exportedAt, never to now', () => {
  it('subtracts the age from the export time', () => {
    expect(approxPublishedDate('2026-12-01T10:00:00Z', 'pred 2 tednoma')).toEqual({ date: '2026-11-13', min: '2026-11-10', max: '2026-11-17' });
    expect(approxPublishedDate('2026-12-01T10:00:00Z', 'včeraj')!.date).toBe('2026-11-30');
  });

  it('is independent of the current date', () => {
    const a = approxPublishedDate('2020-01-01T00:00:00Z', '1 year ago');
    expect(a!.date).toBe('2018-07-02');
  });

  it('accepts an ISO date as-is and rejects unknown text', () => {
    expect(approxPublishedDate('2026-12-01T10:00:00Z', '2021-11-22')!.date).toBe('2021-11-22');
    expect(approxPublishedDate('2026-12-01T10:00:00Z', 'kdaj')).toBeNull();
    expect(approxPublishedDate('not a date', 'pred 1 letom')).toBeNull();
  });

  it('keeps the previous estimate while it still fits the new range', () => {
    const first = approxPublishedDate('2026-01-01T00:00:00Z', '5 years ago')!;
    const later = approxPublishedDate('2026-02-01T00:00:00Z', '5 years ago')!;
    expect(mergePublishedDate(first.date, later)).toBe(first.date);
    // A more precise later export moves it.
    const precise = approxPublishedDate('2026-02-01T00:00:00Z', 'pred 2 dnevoma')!;
    expect(mergePublishedDate(first.date, precise)).toBe(precise.date);
    expect(mergePublishedDate('2020-01-01', null)).toBe('2020-01-01');
    expect(mergePublishedDate(null, null)).toBeNull();
  });
});

describe('age buckets and formatting', () => {
  it('computes days from the stored date and a given today', () => {
    expect(ageInDays('2026-11-01', '2026-12-01')).toBe(30);
    expect(ageInDays(null, '2026-12-01')).toBeNull();
  });
  it.each([
    [0, '0-7d'],
    [20, '8-30d'],
    [45, '1-3m'],
    [120, '3-6m'],
    [300, '6-12m'],
    [500, '1-2y'],
    [1500, '2-5y'],
    [4000, '5y+'],
    [null, 'unknown'],
  ] as const)('%s days → %s', (d, bucket) => {
    expect(ageBucket(d)).toBe(bucket);
  });
  it('formats and parses durations', () => {
    expect(formatDuration(754)).toBe('12:34');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(parseDurationText('1:02:03')).toBe(3723);
    expect(parseDurationText('Live')).toBeNull();
  });
});

describe('parseViewCount', () => {
  it.each([
    ['1,2 tis. ogledov', 1200],
    ['1.2K views', 1200],
    ['1,2 mio. ogledov', 1_200_000],
    ['3.4M views', 3_400_000],
    ['2 mrd. ogledov', 2_000_000_000],
    ['12.345 ogledov', 12345],
    ['1,234,567 views', 1_234_567],
    ['1 234 ogledov', 1234],
    ['100 views', 100],
    ['No views', 0],
    ['Ni ogledov', 0],
  ])('%s → %d', (text, expected) => {
    expect(parseViewCount(text)).toBe(expected);
  });
  it('returns null without a number', () => {
    expect(parseViewCount('')).toBeNull();
    expect(parseViewCount('ogledi')).toBeNull();
  });
});

describe('channels', () => {
  const UC = 'UCabcdefghijklmnopqrstuv';
  it('parses UC ids and handles from URLs', () => {
    expect(parseChannelUrl(`https://www.youtube.com/channel/${UC}`)).toEqual({ channelId: UC, handle: null });
    expect(parseChannelUrl('https://www.youtube.com/@Blind%C5%BDWave/videos')).toEqual({ channelId: null, handle: '@BlindŽWave' });
    expect(parseChannelUrl('')).toEqual({ channelId: null, handle: null });
  });
  it('prefers UC… as the key, then handle, then name', () => {
    expect(channelKey({ channel_id: UC, channel_handle: '@x', channel_name: 'X' })).toBe(UC);
    expect(channelKey({ channel_id: null, channel_handle: '@BlindWave', channel_name: 'X' })).toBe('@blindwave');
    expect(channelKey({ channel_id: null, channel_handle: null, channel_name: 'Črni Kanal' })).toBe('name:crni kanal');
  });
  it('a changed handle with the same UC… is not a channel change', () => {
    expect(sameChannel({ channel_id: UC, channel_handle: '@old', channel_name: 'A' }, { channel_id: UC, channel_handle: '@new', channel_name: 'B' })).toBe(true);
    expect(sameChannel({ channel_id: UC, channel_handle: '@a', channel_name: 'A' }, { channel_id: 'UCzzzzzzzzzzzzzzzzzzzzzz', channel_handle: '@a', channel_name: 'A' })).toBe(false);
    expect(sameChannel({ channel_id: null, channel_handle: '@A', channel_name: null }, { channel_id: null, channel_handle: '@a', channel_name: null })).toBe(true);
    expect(sameChannel({ channel_id: null, channel_handle: '@a', channel_name: null }, { channel_id: null, channel_handle: '@b', channel_name: null })).toBe(false);
  });
});
