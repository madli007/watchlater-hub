import { z } from 'zod';
import { approxPublishedDate, parseDurationText, type ApproxDate } from './age';
import { normalizeHandle, parseChannelUrl } from './channel';
import { CHANNEL_ID_RE, cleanText, isVideoId, truncate } from './text';
import { DB_LIMITS, type VideoMeta } from './video';
import { parseViewCount } from './views';

/** Hard limits, also enforced by the server. */
export const IMPORT_LIMITS = {
  maxVideos: 50_000,
  maxFileBytes: 64 * 1024 * 1024,
} as const;

/** A video ready to stage on the server, plus the uncertainty of its estimated publish date. */
export type ImportVideo = VideoMeta & { published_range: ApproxDate | null };

export type InvalidItem = { index: number; reason: string; videoId: string | null };

export type ParsedExport = {
  schemaVersion: 1 | 2;
  exportedAt: string;
  scriptVersion: string | null;
  reportedTotal: number | null;
  hiddenUnavailable: number | null;
  videos: ImportVideo[];
  /** Entries in the file, valid or not. */
  totalCount: number;
  invalid: InvalidItem[];
  /** IDs that appeared more than once (first occurrence kept). */
  duplicates: string[];
};

export type ParseResult = { ok: true; data: ParsedExport } | { ok: false; error: string };

const optStr = z.string().optional().catch(undefined);
const optNum = z.number().finite().nullable().optional().catch(undefined);
const optStrArr = z.array(z.string()).optional().catch(undefined);
const optBool = z.boolean().optional().catch(undefined);
const exportedAtSchema = z.iso.datetime({ offset: true });

/** One video as written by the userscript 0.9.0 (`buildWatchLaterExportPayload`). */
const v1Video = z.object({
  videoId: z.string(),
  title: optStr,
  channel: optStr,
  channelUrl: optStr,
  durationSeconds: optNum,
  duration: optStr,
  uploaded: optStr,
  metadata: optStrArr,
  metadataText: optStr,
  views: optStr,
  viewCountApprox: optNum,
  thumbnailUrl: optStr,
  badges: optStrArr,
  isUnavailable: optBool,
});

/** Special duration overlays (no length): stored as a badge, never as 0 s. */
export const DURATION_KINDS = ['LIVE', 'PREMIERE', 'SHORTS', 'UPCOMING'] as const;
export type DurationKind = (typeof DURATION_KINDS)[number];

/** Format v2 (docs/nacrt.md 6.3). */
const v2Video = z.object({
  videoId: z.string(),
  position: optNum,
  title: optStr,
  channelId: z.string().nullable().optional().catch(undefined),
  channelName: optStr,
  channelHandle: z.string().nullable().optional().catch(undefined),
  durationSeconds: optNum,
  durationKind: z.enum(DURATION_KINDS).nullable().optional().catch(undefined),
  publishedText: optStr,
  publishedAtApprox: optStr,
  viewsText: optStr,
  viewCount: optNum,
  watchProgressPct: optNum,
  isUnavailable: optBool,
  badges: optStrArr,
  thumbnailUrl: optStr,
});

const v1Envelope = z.object({
  schemaVersion: z.literal(1),
  exportedAt: exportedAtSchema,
  videos: z.array(z.unknown()),
});

const v2Envelope = z.object({
  schemaVersion: z.literal(2),
  exportedAt: exportedAtSchema,
  source: z
    .object({ script: optStr, version: optStr, method: optStr, locale: optStr })
    .optional()
    .catch(undefined),
  reportedTotal: z.number().int().nonnegative().nullable().optional().catch(undefined),
  hiddenUnavailable: z.number().int().nonnegative().nullable().optional().catch(undefined),
  videos: z.array(z.unknown()),
});

function nonEmpty(value: unknown, max: number): string | null {
  const text = cleanText(value);
  return text ? truncate(text, max) : null;
}

function cleanBadges(values: string[] | undefined): string[] {
  const out = new Set<string>();
  for (const b of values ?? []) {
    const t = cleanText(b);
    if (t) out.add(truncate(t, DB_LIMITS.badge));
    if (out.size >= DB_LIMITS.badges) break;
  }
  return [...out];
}

/** Only YouTube's image host is allowed by the CSP; anything else falls back to the derived URL. */
function safeThumbnail(value: unknown): string | null {
  const text = cleanText(value);
  if (!text || text.length > DB_LIMITS.thumbnailUrl) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname === 'i.ytimg.com' ? url.href : null;
  } catch {
    return null;
  }
}

function intOrNull(value: number | null | undefined, max = Number.MAX_SAFE_INTEGER): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.round(value), max);
}

/** The upload age in v1 lives in `uploaded`, or only inside `metadata` / `metadataText`. */
function findPublishedText(v: z.infer<typeof v1Video>): string | null {
  const candidates = [v.uploaded, ...(v.metadata ?? []), ...cleanText(v.metadataText).split(/[•·\n\r]+/u)];
  for (const c of candidates) {
    const text = cleanText(c);
    if (text && approxPublishedDate('2000-01-01T00:00:00Z', text)) return text;
  }
  return nonEmpty(v.uploaded, DB_LIMITS.publishedText);
}

function fromV1(v: z.infer<typeof v1Video>, position: number, exportedAt: string): ImportVideo {
  const { channelId, handle } = parseChannelUrl(v.channelUrl);
  const publishedText = findPublishedText(v);
  const range = approxPublishedDate(exportedAt, publishedText);
  const viewsText = nonEmpty(v.views, DB_LIMITS.viewsText);
  const title = truncate(cleanText(v.title), DB_LIMITS.title);
  return {
    video_id: v.videoId,
    position,
    title,
    channel_id: channelId,
    channel_name: nonEmpty(v.channel, DB_LIMITS.channelName),
    channel_handle: handle ? truncate(handle, DB_LIMITS.channelHandle) : null,
    duration_s: intOrNull(v.durationSeconds) ?? parseDurationText(v.duration),
    published_at_approx: range?.date ?? null,
    published_text: publishedText ? truncate(publishedText, DB_LIMITS.publishedText) : null,
    view_count: intOrNull(v.viewCountApprox) ?? parseViewCount(viewsText),
    views_text: viewsText,
    thumbnail_url: safeThumbnail(v.thumbnailUrl),
    is_unavailable: Boolean(v.isUnavailable) || !title,
    watch_progress_pct: null,
    badges: cleanBadges(v.badges),
    published_range: range,
  };
}

function fromV2(v: z.infer<typeof v2Video>, position: number, exportedAt: string): ImportVideo {
  const publishedText = nonEmpty(v.publishedText, DB_LIMITS.publishedText);
  let range = approxPublishedDate(exportedAt, publishedText);
  if (!range && v.publishedAtApprox && /^\d{4}-\d{2}-\d{2}$/.test(v.publishedAtApprox)) {
    range = { date: v.publishedAtApprox, min: v.publishedAtApprox, max: v.publishedAtApprox };
  }
  const viewsText = nonEmpty(v.viewsText, DB_LIMITS.viewsText);
  const title = truncate(cleanText(v.title), DB_LIMITS.title);
  const channelId = v.channelId && CHANNEL_ID_RE.test(v.channelId) ? v.channelId : null;
  const handle = normalizeHandle(v.channelHandle);
  const progress = intOrNull(v.watchProgressPct, 100);
  return {
    video_id: v.videoId,
    position,
    title,
    channel_id: channelId,
    channel_name: nonEmpty(v.channelName, DB_LIMITS.channelName),
    channel_handle: handle ? truncate(handle, DB_LIMITS.channelHandle) : null,
    duration_s: v.durationKind ? null : intOrNull(v.durationSeconds),
    published_at_approx: range?.date ?? null,
    published_text: publishedText,
    view_count: intOrNull(v.viewCount) ?? parseViewCount(viewsText),
    views_text: viewsText,
    thumbnail_url: safeThumbnail(v.thumbnailUrl),
    is_unavailable: Boolean(v.isUnavailable) || !title,
    watch_progress_pct: progress,
    badges: cleanBadges(v.durationKind ? [v.durationKind, ...(v.badges ?? [])] : v.badges),
    published_range: range,
  };
}

function describeZod(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'neveljavna oblika';
  const path = issue.path.join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Parses an export file (v1 from userscript 0.9.0, or v2) into one internal shape.
 * Invalid entries and duplicates are reported, not fatal; a broken envelope is.
 */
export function parseExport(input: unknown): ParseResult {
  if (Array.isArray(input)) {
    return { ok: false, error: 'Datoteka je star seznam brez glave (manjka exportedAt). Naredi nov export s skripto 0.9.0 ali novejšo.' };
  }
  if (!input || typeof input !== 'object') return { ok: false, error: 'Datoteka ni export Watch Later (pričakovan je objekt JSON).' };
  const obj = input as Record<string, unknown>;
  if (typeof obj.mode === 'string') {
    return { ok: false, error: `To ni export seznama, ampak datoteka vrste »${obj.mode}«. Poročilo skripte uvoziš pod Čiščenje.` };
  }
  const version = obj.schemaVersion;
  if (version !== 1 && version !== 2) {
    return { ok: false, error: `Nepodprta različica formata: ${String(version ?? 'manjka')}. Podprti sta 1 in 2.` };
  }

  const envelope = version === 1 ? v1Envelope.safeParse(obj) : v2Envelope.safeParse(obj);
  if (!envelope.success) return { ok: false, error: `Neveljavna glava exporta (${describeZod(envelope.error)}).` };
  const env = envelope.data;
  if (env.videos.length > IMPORT_LIMITS.maxVideos) {
    return { ok: false, error: `Export ima ${env.videos.length} videov; največ je ${IMPORT_LIMITS.maxVideos}.` };
  }
  const exportedAt = new Date(env.exportedAt).toISOString();

  const videos: ImportVideo[] = [];
  const invalid: InvalidItem[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();
  env.videos.forEach((raw, index) => {
    const parsed = version === 1 ? v1Video.safeParse(raw) : v2Video.safeParse(raw);
    if (!parsed.success) {
      const id = raw && typeof raw === 'object' ? (raw as { videoId?: unknown }).videoId : null;
      invalid.push({ index, reason: 'manjka videoId', videoId: typeof id === 'string' ? id : null });
      return;
    }
    const id = parsed.data.videoId.trim();
    if (!isVideoId(id)) {
      invalid.push({ index, reason: 'neveljaven videoId', videoId: id || null });
      return;
    }
    if (seen.has(id)) {
      duplicates.push(id);
      return;
    }
    seen.add(id);
    const data = { ...parsed.data, videoId: id };
    videos.push(
      version === 1
        ? fromV1(data as z.infer<typeof v1Video>, videos.length, exportedAt)
        : fromV2(data as z.infer<typeof v2Video>, videos.length, exportedAt),
    );
  });

  if (!videos.length) return { ok: false, error: 'Export ne vsebuje nobenega veljavnega videa.' };

  const v2 = version === 2 ? (env as z.infer<typeof v2Envelope>) : null;
  return {
    ok: true,
    data: {
      schemaVersion: version,
      exportedAt,
      scriptVersion: v2?.source?.version ?? null,
      reportedTotal: v2?.reportedTotal ?? null,
      hiddenUnavailable: v2?.hiddenUnavailable ?? null,
      videos,
      totalCount: env.videos.length,
      invalid,
      duplicates,
    },
  };
}

/** Parses JSON text first; a syntax error becomes a readable message. */
export function parseExportText(text: string): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Datoteka ni veljaven JSON.' };
  }
  return parseExport(json);
}

/** One video as the new userscript writes it (format v2). */
export type ExportV2Video = {
  videoId: string;
  position?: number | null;
  title?: string;
  channelId?: string | null;
  channelName?: string;
  channelHandle?: string | null;
  durationSeconds?: number | null;
  durationKind?: DurationKind | null;
  publishedText?: string;
  publishedAtApprox?: string;
  viewsText?: string;
  viewCount?: number | null;
  watchProgressPct?: number | null;
  isUnavailable?: boolean;
  badges?: string[];
  thumbnailUrl?: string;
};

export type ExportV2 = {
  schemaVersion: 2;
  exportedAt: string;
  source?: { script?: string; version?: string; method?: string; locale?: string };
  reportedTotal?: number | null;
  hiddenUnavailable?: number | null;
  videos: ExportV2Video[];
};

/**
 * Server-side check of one chunk sent by the userscript (Edge Function `ingest`): the same parser the hub
 * uses, but strict — any invalid or duplicate entry rejects the chunk. Returns the normalized videos
 * (unknown fields dropped) that the hub later parses again with parseExport().
 */
export function validateIngestChunk(exportedAt: string, videos: unknown): { ok: true; videos: ExportV2Video[] } | { ok: false; error: string } {
  if (!Array.isArray(videos) || videos.length < 1 || videos.length > IMPORT_CHUNK_LIMIT) {
    return { ok: false, error: `a chunk has 1 to ${IMPORT_CHUNK_LIMIT} videos` };
  }
  const parsed = parseExport({ schemaVersion: 2, exportedAt, videos });
  if (!parsed.ok) return parsed;
  if (parsed.data.invalid.length) {
    const first = parsed.data.invalid[0]!;
    return { ok: false, error: `invalid video at index ${first.index}: ${first.reason}` };
  }
  if (parsed.data.duplicates.length) return { ok: false, error: `duplicate videoId ${parsed.data.duplicates[0]}` };
  return { ok: true, videos: videos.map((v) => ({ ...v2Video.parse(v), videoId: (v as { videoId: string }).videoId.trim() }) as ExportV2Video) };
}

/** Upper bound for one ingest chunk (the userscript sends 2.000 = IMPORT_CHUNK_SIZE). */
export const IMPORT_CHUNK_LIMIT = 5000;
