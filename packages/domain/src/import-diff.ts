import { mergePublishedDate } from './age';
import { channelKey, sameChannel } from './channel';
import type { ImportVideo, ParsedExport } from './export-format';
import { hash64 } from './text';
import type { VideoMeta, VideoRow } from './video';

/** Fields whose change is shown in the preview and stored in `import_changes`. */
export const TRACKED_FIELDS = ['title', 'channel', 'channel_name', 'duration_s', 'is_unavailable'] as const;
export type TrackedField = (typeof TRACKED_FIELDS)[number];
export type FieldChange = { before: unknown; after: unknown };

export type LastImport = { id: string; exported_at: string | null; fingerprint: string | null } | null;

export type ImportWarningCode =
  | 'mass_removal'
  | 'incomplete'
  | 'same_import'
  | 'older_than_last'
  | 'invalid'
  | 'duplicates'
  | 'channel_changed'
  | 'small_import';

export type ImportWarning = {
  code: ImportWarningCode;
  message: string;
  /** Needs an explicit "I understand" before committing. */
  serious: boolean;
};

export type ChangedVideo = { row: ImportVideo; before: VideoRow; fields: Partial<Record<TrackedField, FieldChange>> };

export type ImportPreview = {
  baselineImportId: string | null;
  fingerprint: string;
  exportedAt: string;
  /** Final rows to stage (metadata only, publish date already merged). */
  rows: VideoMeta[];
  added: ImportVideo[];
  removed: VideoRow[];
  returned: ImportVideo[];
  changed: ChangedVideo[];
  unchangedCount: number;
  preserved: { decisions: number; tags: number; notes: number; protected: number };
  counts: {
    total: number;
    valid: number;
    invalid: number;
    duplicates: number;
    added: number;
    removed: number;
    returned: number;
    changed: number;
    unchanged: number;
    channelChanged: number;
    presentBefore: number;
    presentAfter: number;
  };
  warnings: ImportWarning[];
};

/** Fingerprint of the content (order-independent); the same file imported twice gives the same value. */
export function importFingerprint(videos: Pick<VideoMeta, 'video_id' | 'title' | 'channel_id' | 'channel_handle' | 'channel_name' | 'duration_s' | 'published_text'>[]): string {
  const rows = videos
    .map((v) => [v.video_id, v.title, channelKey(v), v.duration_s ?? '', v.published_text ?? ''].join('\u001f'))
    .sort();
  return hash64(rows);
}

/** Which tracked fields differ. The server computes the same in `private.import_field_changes`. */
export function diffTracked(before: VideoMeta, after: VideoMeta): Partial<Record<TrackedField, FieldChange>> {
  const fields: Partial<Record<TrackedField, FieldChange>> = {};
  if (before.title !== after.title) fields.title = { before: before.title, after: after.title };
  if (!sameChannel(before, after)) fields.channel = { before: channelKey(before), after: channelKey(after) };
  else if ((before.channel_name ?? null) !== (after.channel_name ?? null)) {
    fields.channel_name = { before: before.channel_name, after: after.channel_name };
  }
  if ((before.duration_s ?? null) !== (after.duration_s ?? null)) fields.duration_s = { before: before.duration_s, after: after.duration_s };
  if (before.is_unavailable !== after.is_unavailable) fields.is_unavailable = { before: before.is_unavailable, after: after.is_unavailable };
  return fields;
}

function toMeta(v: ImportVideo, previous: VideoRow | undefined): VideoMeta {
  return {
    video_id: v.video_id,
    position: v.position,
    title: v.title,
    channel_id: v.channel_id ?? (previous && v.channel_handle === previous.channel_handle ? previous.channel_id : null),
    channel_name: v.channel_name,
    channel_handle: v.channel_handle,
    duration_s: v.duration_s ?? previous?.duration_s ?? null,
    published_at_approx: mergePublishedDate(previous?.published_at_approx, v.published_range),
    published_text: v.published_text ?? previous?.published_text ?? null,
    view_count: v.view_count ?? previous?.view_count ?? null,
    views_text: v.views_text ?? previous?.views_text ?? null,
    thumbnail_url: v.thumbnail_url,
    is_unavailable: v.is_unavailable,
    watch_progress_pct: v.watch_progress_pct ?? previous?.watch_progress_pct ?? null,
    badges: v.badges,
  };
}

const pct = (n: number) => `${Math.round(n * 100)} %`;

/**
 * Compares an export with the current state. Pure: does not mutate `current`.
 * Imports never touch decisions, tags, notes or protection; this only counts what is preserved.
 */
export function buildImportPreview(parsed: ParsedExport, current: VideoRow[], lastImport: LastImport): ImportPreview {
  const byId = new Map(current.map((v) => [v.video_id, v]));
  const incoming = new Set(parsed.videos.map((v) => v.video_id));

  const rows: VideoMeta[] = [];
  const added: ImportVideo[] = [];
  const returned: ImportVideo[] = [];
  const changed: ChangedVideo[] = [];
  let unchangedCount = 0;
  let channelChanged = 0;
  const preserved = { decisions: 0, tags: 0, notes: 0, protected: 0 };
  const countPreserved = (v: VideoRow) => {
    if (v.decision !== 'undecided') preserved.decisions++;
    if (v.tags.length) preserved.tags++;
    if (v.note.trim()) preserved.notes++;
    if (v.protected) preserved.protected++;
  };

  for (const v of parsed.videos) {
    const previous = byId.get(v.video_id);
    const meta = toMeta(v, previous);
    rows.push(meta);
    if (!previous) {
      added.push(v);
      continue;
    }
    countPreserved(previous);
    if (!previous.present) {
      // Returned videos get everything back (decision, tags, note were never touched).
      returned.push(v);
      continue;
    }
    const fields = diffTracked(previous, meta);
    if (fields.channel) channelChanged++;
    if (Object.keys(fields).length) changed.push({ row: v, before: previous, fields });
    else unchangedCount++;
  }

  const removed = current.filter((v) => v.present && !incoming.has(v.video_id));
  removed.forEach(countPreserved);
  const presentBefore = current.filter((v) => v.present).length;

  const warnings: ImportWarning[] = [];
  if (presentBefore > 0 && removed.length / presentBefore >= 0.35) {
    warnings.push({
      code: 'mass_removal',
      serious: true,
      message: `Iz seznama bi izginilo ${removed.length} od ${presentBefore} videov (${pct(removed.length / presentBefore)}). Je export morda nepopoln?`,
    });
  }
  if (parsed.reportedTotal !== null) {
    const expected = parsed.reportedTotal - (parsed.hiddenUnavailable ?? 0);
    const missing = expected - parsed.videos.length;
    if (missing > 0) {
      warnings.push({
        code: 'incomplete',
        serious: true,
        message: `YouTube je prikazal ${expected} videov, v exportu jih je ${parsed.videos.length} — manjka ${missing}.`,
      });
    }
  }
  const fingerprint = importFingerprint(parsed.videos);
  if (lastImport?.fingerprint && lastImport.fingerprint === fingerprint) {
    warnings.push({ code: 'same_import', serious: true, message: 'Enak export je bil že uvožen kot zadnji uvoz.' });
  }
  if (lastImport?.exported_at && Date.parse(parsed.exportedAt) < Date.parse(lastImport.exported_at)) {
    warnings.push({
      code: 'older_than_last',
      serious: true,
      message: 'Export je starejši od zadnjega uvoza. Uvoz bi vrnil stanje nazaj (izbrisani videi bi se vrnili).',
    });
  }
  if (presentBefore >= 100 && parsed.videos.length < presentBefore * 0.25) {
    warnings.push({ code: 'small_import', serious: true, message: 'Export je nenavadno majhen v primerjavi s trenutnim seznamom.' });
  }
  if (parsed.invalid.length) {
    warnings.push({ code: 'invalid', serious: false, message: `${parsed.invalid.length} neveljavnih vnosov bo izpuščenih.` });
  }
  if (parsed.duplicates.length) {
    warnings.push({ code: 'duplicates', serious: false, message: `${parsed.duplicates.length} podvojenih videov bo izpuščenih (ostane prvi).` });
  }
  if (channelChanged) {
    warnings.push({ code: 'channel_changed', serious: false, message: `${channelChanged} znanih videov ima drug kanal kot prej.` });
  }

  return {
    baselineImportId: lastImport?.id ?? null,
    fingerprint,
    exportedAt: parsed.exportedAt,
    rows,
    added,
    removed,
    returned,
    changed,
    unchangedCount,
    preserved,
    counts: {
      total: parsed.totalCount,
      valid: parsed.videos.length,
      invalid: parsed.invalid.length,
      duplicates: parsed.duplicates.length,
      added: added.length,
      removed: removed.length,
      returned: returned.length,
      changed: changed.length,
      unchanged: unchangedCount,
      channelChanged,
      presentBefore,
      presentAfter: parsed.videos.length,
    },
    warnings,
  };
}

/** Splits rows into chunks for staging (the server accepts at most `IMPORT_CHUNK_MAX` per call). */
export const IMPORT_CHUNK_SIZE = 2000;
export const IMPORT_CHUNK_MAX = 5000;

export function chunk<T>(items: T[], size = IMPORT_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
