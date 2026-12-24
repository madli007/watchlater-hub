/**
 * Invented test data (never personal exports). Deterministic for a given seed.
 */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function fakeVideoId(n: number): string {
  let out = '';
  let x = n + 1;
  for (let i = 0; i < 11; i++) {
    out = ID_CHARS[x % 64]! + out;
    x = Math.floor(x / 64) + i * 7;
  }
  return out;
}

export function fakeChannelId(n: number): string {
  return 'UC' + fakeVideoId(n * 31 + 7) + fakeVideoId(n * 17 + 3);
}

const WORDS = ['Kako', 'zgraditi', 'leseno', 'mizo', 'Recenzija', 'potovanje', 'Slovenija', 'kuhanje', 'Črni', 'čaj', 'Python', 'tutorial', 'Live', 'koncert', 'Dokumentarec', 'o', 'morju', 'Reaction', 'S01E02', 'pregled', 'vrtnarjenje', 'šah', 'Žiga', 'matematika'];
const AGES_SL = ['pred 2 dnevoma', 'pred 5 dnevi', 'pred 2 tednoma', 'pred 3 meseci', 'pred 1 letom', 'pred 4 leti', 'pred 11 leti', 'Pretočno predvajano pred 6 meseci'];
const AGES_EN = ['3 days ago', '2 weeks ago', '1 month ago', '8 months ago', 'a year ago', '5 years ago'];

/** Every 12th video belongs to an invented episode of a known franchise (topics, prompt 05). */
const THEMED: Record<number, string> = { 3: 'Loki', 7: 'The Mandalorian' };

export type FakeExportOptions = { count: number; seed?: number; exportedAt?: string; channels?: number; startIndex?: number };

/**
 * Builds an export in the userscript 0.9.0 format (schemaVersion 1).
 * Each video depends only on (seed, index), so a later export with another `startIndex`
 * shows the same metadata for videos that stayed (no false "changed").
 */
export function fakeExportV1({ count, seed = 1, exportedAt = '2026-12-01T10:00:00.000Z', channels = 150, startIndex = 0 }: FakeExportOptions) {
  const videos = [];
  for (let i = 0; i < count; i++) {
    const n = startIndex + i;
    const r = rng(Math.imul(seed, 0x9e3779b1) ^ Math.imul(n + 1, 0x85ebca6b));
    for (let k = 0; k < 4; k++) r();
    const ch = Math.floor(r() * channels);
    const title = Array.from({ length: 3 + Math.floor(r() * 6) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ') + ` #${n}`;
    const themed = THEMED[n % 12];
    const views = Math.floor(r() ** 3 * 5_000_000);
    const dur = 30 + Math.floor(r() ** 2 * 10_000);
    const uploaded = r() < 0.7 ? AGES_SL[Math.floor(r() * AGES_SL.length)]! : AGES_EN[Math.floor(r() * AGES_EN.length)]!;
    videos.push({
      index: i + 1,
      playlistIndex: i + 1,
      videoId: fakeVideoId(n),
      title: themed ? `${themed} S01E${String((Math.floor(n / 12) % 24) + 1).padStart(2, '0')} reaction` : title,
      channel: `Kanal ${ch}`,
      channelUrl: ch % 3 === 0 ? `https://www.youtube.com/channel/${fakeChannelId(ch)}` : `https://www.youtube.com/@kanal${ch}`,
      url: `https://www.youtube.com/watch?v=${fakeVideoId(n)}&list=WL&index=${i + 1}`,
      duration: `${Math.floor(dur / 60)}:${String(dur % 60).padStart(2, '0')}`,
      durationSeconds: dur,
      thumbnailUrl: '',
      views: `${views.toLocaleString('sl-SI')} ogledov`,
      viewCountApprox: views,
      uploaded,
      metadata: [`${views} ogledov`, uploaded],
      badges: r() < 0.05 ? ['Novo'] : [],
      isUnavailable: r() < 0.01,
    });
  }
  return { schemaVersion: 1 as const, exportedAt, videos };
}

/** A complete `videos` row for tests (invented data). */
export function fakeRow(p: Partial<import('./video').VideoRow> & { video_id: string }): import('./video').VideoRow {
  return {
    position: 0,
    title: 'T',
    channel_id: null,
    channel_name: 'Kanal A',
    channel_handle: '@kanala',
    duration_s: 600,
    published_at_approx: null,
    published_text: null,
    view_count: null,
    views_text: null,
    thumbnail_url: null,
    is_unavailable: false,
    watch_progress_pct: null,
    badges: [],
    decision: 'undecided',
    decision_source: null,
    protected: false,
    tags: [],
    rule_tags: [],
    note: '',
    present: true,
    archived_at: null,
    first_seen_import: 'imp-1',
    last_seen_import: 'imp-1',
    version: 1,
    updated_at: '2026-12-01T10:00:00.000Z',
    ...p,
  };
}
