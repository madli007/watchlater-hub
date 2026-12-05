import { useQueryClient } from '@tanstack/react-query';
import { DatabaseBackup, Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { BACKUP_TABLE_LABELS, BACKUP_TABLES, backupCounts, backupFileName, makeBackup, parseBackup, type Backup, type BackupTables } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { describeError } from '@/lib/api';
import { Alert, Button, Card, Dialog, downloadJson, formatDateTime } from './ui';

export function BackupCard() {
  const { backend } = useAuth();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [restore, setRestore] = useState<{ backup: Backup; current: BackupTables } | null>(null);
  const [savedCurrent, setSavedCurrent] = useState(false);
  const [understood, setUnderstood] = useState(false);

  async function fetchState(): Promise<BackupTables> {
    return backend.rpc<BackupTables>('get_backup_tables');
  }

  async function download() {
    setBusy('download');
    try {
      const exportedAt = new Date().toISOString();
      downloadJson(backupFileName(exportedAt), makeBackup(await fetchState(), exportedAt));
      return true;
    } catch (e) {
      toast.error(describeError(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      toast.error('Datoteka ni veljaven JSON.');
      return;
    }
    const parsed = parseBackup(json);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    setBusy('read');
    try {
      setRestore({ backup: parsed.data, current: await fetchState() });
      setSavedCurrent(false);
      setUnderstood(false);
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  const empty = restore ? BACKUP_TABLES.every((t) => restore.current[t].length === 0) : false;

  async function doRestore() {
    if (!restore) return;
    setBusy('restore');
    try {
      await backend.rpc('restore_backup', { p_backup: restore.backup, p_mode: empty ? 'empty' : 'replace' });
      toast.success('Kopija obnovljena.');
      setRestore(null);
      await queryClient.invalidateQueries();
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  const newCounts = restore ? backupCounts(restore.backup.tables) : null;
  const oldCounts = restore ? backupCounts(restore.current) : null;

  return (
    <Card className="p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <DatabaseBackup className="size-4" aria-hidden /> Varnostna kopija
      </h2>
      <p className="mt-1 text-sm text-muted">Celotno stanje (videi, odločitve, uvozi, pogledi, zgodovina, načrti) kot JSON. Dnevno kopijo baze dela tudi GitHub Actions.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void download()} disabled={busy !== null}>
          <Download className="size-4" aria-hidden /> {busy === 'download' ? 'Pripravljam …' : 'Prenesi kopijo'}
        </Button>
        <input ref={inputRef} type="file" accept=".json,application/json" className="sr-only" id="backup-file" onChange={(e) => void onFile(e.target.files?.[0])} />
        <Button variant="secondary" onClick={() => inputRef.current?.click()} disabled={busy !== null}>
          <Upload className="size-4" aria-hidden /> Obnovi iz kopije …
        </Button>
      </div>

      <Dialog
        open={!!restore}
        onOpenChange={(o) => !o && setRestore(null)}
        title="Obnovitev iz kopije"
        description={restore ? `Kopija z dne ${formatDateTime(restore.backup.exportedAt)}` : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRestore(null)}>
              Prekliči
            </Button>
            <Button variant={empty ? 'primary' : 'dangerSolid'} onClick={() => void doRestore()} disabled={busy !== null || (!empty && (!savedCurrent || !understood))}>
              {busy === 'restore' ? 'Obnavljam …' : empty ? 'Obnovi' : 'Zamenjaj trenutne podatke'}
            </Button>
          </>
        }
      >
        {restore && newCounts && oldCounts ? (
          <div className="space-y-4 text-sm">
            <table className="w-full text-left">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="py-1 font-medium">Tabela</th>
                  <th className="py-1 text-right font-medium">Zdaj</th>
                  <th className="py-1 text-right font-medium">Iz kopije</th>
                </tr>
              </thead>
              <tbody>
                {BACKUP_TABLES.map((t) => (
                  <tr key={t} className="border-t border-border">
                    <td className="py-1">{BACKUP_TABLE_LABELS[t]}</td>
                    <td className="py-1 text-right tabular-nums">{oldCounts[t]}</td>
                    <td className="py-1 text-right tabular-nums">{newCounts[t]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {empty ? (
              <Alert tone="info" title="Račun je prazen — kopija se obnovi v celoti." />
            ) : (
              <>
                <Alert tone="danger" title="Račun ni prazen. Obnovitev izbriše vse trenutne podatke in jih zamenja s kopijo.">
                  Najprej prenesi kopijo trenutnega stanja.
                </Alert>
                <Button
                  variant="secondary"
                  onClick={async () => {
                    if (await download()) setSavedCurrent(true);
                  }}
                  disabled={busy !== null}
                >
                  <Download className="size-4" aria-hidden /> {savedCurrent ? 'Trenutno stanje preneseno ✓' : '1. Prenesi trenutno stanje'}
                </Button>
                <label className="flex min-h-11 items-center gap-3">
                  <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} disabled={!savedCurrent} />
                  2. Razumem, da se trenutni podatki zamenjajo.
                </label>
              </>
            )}
          </div>
        ) : null}
      </Dialog>
    </Card>
  );
}
