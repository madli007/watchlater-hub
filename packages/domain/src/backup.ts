import { z } from 'zod';

export const BACKUP_FORMAT = 'watchlater-hub-backup';
export const BACKUP_VERSION = 1;

/**
 * Tables in a backup, in restore order (parents first). `import_items` is staging/membership only
 * and is not part of the backup (it would multiply the size by the number of imports).
 */
export const BACKUP_TABLES = ['imports', 'videos', 'import_changes', 'saved_views', 'action_log', 'cleanup_runs', 'reconciliations', 'rules', 'group_overrides', 'watch_plans', 'watch_plan_items', 'topics', 'topic_overrides'] as const;
export type BackupTable = (typeof BACKUP_TABLES)[number];

export const BACKUP_TABLE_LABELS: Record<BackupTable, string> = {
  imports: 'Uvozi',
  videos: 'Videi',
  import_changes: 'Spremembe uvozov',
  saved_views: 'Shranjeni pogledi',
  action_log: 'Zgodovina dejanj',
  cleanup_runs: 'Načrti brisanja',
  reconciliations: 'Poročila o brisanju',
  rules: 'Pravila',
  group_overrides: 'Popravki skupin',
  watch_plans: 'Plani ogleda',
  watch_plan_items: 'Videi v planih',
  topics: 'Tematike',
  topic_overrides: 'Popravki tematik',
};

const row = (required: string[]) =>
  z.record(z.string(), z.unknown()).refine((r) => required.every((k) => k in r), { message: `manjka ${required.join(', ')}` });

export const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  exportedAt: z.string(),
  tables: z.object({
    imports: z.array(row(['id', 'source', 'status'])),
    videos: z.array(row(['video_id', 'decision'])),
    import_changes: z.array(row(['import_id', 'video_id', 'change_type'])),
    saved_views: z.array(row(['id', 'name'])),
    action_log: z.array(row(['id', 'action'])),
    cleanup_runs: z.array(row(['id', 'status'])),
    reconciliations: z.array(row(['id', 'cleanup_run_id'])),
    // Added with prompt 04; older backups do not have them.
    rules: z.array(row(['id', 'name', 'kind'])).default([]),
    group_overrides: z.array(row(['id', 'kind'])).default([]),
    watch_plans: z.array(row(['id', 'name'])).default([]),
    watch_plan_items: z.array(row(['plan_id', 'video_id'])).default([]),
    // Added with prompt 05.
    topics: z.array(row(['id', 'name'])).default([]),
    topic_overrides: z.array(row(['topic_id', 'video_id', 'kind'])).default([]),
  }),
});

export type Backup = z.infer<typeof backupSchema>;
export type BackupTables = Backup['tables'];

export function makeBackup(tables: BackupTables, exportedAt: string): Backup {
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt, tables };
}

export function parseBackup(input: unknown): { ok: true; data: Backup } | { ok: false; error: string } {
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : null;
  if (!obj || obj.format !== BACKUP_FORMAT) return { ok: false, error: 'Datoteka ni varnostna kopija Watch Later Hub.' };
  if (obj.version !== BACKUP_VERSION) return { ok: false, error: `Nepodprta različica kopije: ${String(obj.version)}.` };
  const res = backupSchema.safeParse(obj);
  if (!res.success) {
    const issue = res.error.issues[0];
    return { ok: false, error: `Kopija je poškodovana (${issue?.path.join('.') ?? ''}: ${issue?.message ?? ''}).` };
  }
  return { ok: true, data: res.data };
}

export function backupCounts(tables: BackupTables): Record<BackupTable, number> {
  return Object.fromEntries(BACKUP_TABLES.map((t) => [t, tables[t].length])) as Record<BackupTable, number>;
}

export function backupFileName(exportedAt: string): string {
  return `watchlater-hub-backup-${exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;
}
