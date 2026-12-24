import { parseExport, parseRelativeAge, type ExportV2 } from '@wlh/domain';
import type { LoadResult } from './load';
import type { Locale } from './locale';

export type ScriptWarning = { code: string; message: string };

export const SCRIPT_NAME = 'watchlater-hub-userscript';

export function buildExport(load: LoadResult, meta: { exportedAt: string; locale: Locale; lang: string; version: string }): ExportV2 {
  return {
    schemaVersion: 2,
    exportedAt: meta.exportedAt,
    source: { script: SCRIPT_NAME, version: meta.version, method: 'dom', locale: meta.locale === 'unknown' ? meta.lang || 'unknown' : meta.locale },
    reportedTotal: load.reportedTotal,
    hiddenUnavailable: load.hiddenUnavailable,
    videos: load.videos,
  };
}

const fmt = (n: number) => n.toLocaleString('sl-SI');

/** Warnings shown before sending (and sent along, the hub shows them in the preview). */
export function exportWarnings(load: LoadResult, locale: Locale): ScriptWarning[] {
  const out: ScriptWarning[] = [];
  if (!load.complete) {
    const why = load.incompleteReason === 'stopped' ? 'ustavljeno ročno' : load.incompleteReason === 'too-long' ? 'predolgo nalaganje' : 'YouTube ni naložil naslednjega dela';
    out.push({ code: 'script_incomplete_load', message: `Seznam ni bil naložen do konca (${why}).` });
  }
  if (load.reportedTotal) {
    const expected = load.reportedTotal;
    const missing = expected - load.videos.length;
    if (missing / expected > 0.01) {
      out.push({ code: 'script_missing', message: `YouTube navaja ${fmt(expected)} videov, izvoženih je ${fmt(load.videos.length)} (manjka ${fmt(missing)}, več kot 1 %).` });
    }
  }
  if (load.hiddenUnavailable) {
    out.push({
      code: 'script_hidden_unavailable',
      message: `YouTube skriva ${fmt(load.hiddenUnavailable)} nedostopnih videov. Če jih želiš v izvozu, jih v meniju seznama prikaži in ponovi izvoz.`,
    });
  }
  if (locale !== 'unknown') {
    // Streams and premieres have no upload age; for the rest a missing one means YouTube changed the text.
    const dated = load.videos.filter((v) => !v.isUnavailable && !v.durationKind);
    const unread = dated.filter((v) => !parseRelativeAge(v.publishedText));
    if (unread.length / dated.length > 0.05) {
      const sample = unread.find((v) => v.publishedText)?.publishedText;
      out.push({
        code: 'script_age',
        message: `Starost ni prepoznana pri ${fmt(unread.length)} od ${fmt(dated.length)} videov${sample ? ` (npr. »${sample.slice(0, 60)}«)` : ''}. YouTube je verjetno spremenil zapis; posodobi skripto.`,
      });
    }
  }
  if (locale === 'unknown') {
    out.push({ code: 'script_locale', message: 'Jezik YouTuba ni slovenščina ali angleščina: ogledi in starost so shranjeni kot surovo besedilo, številke se ne preberejo.' });
  }
  return out;
}

/** The same parser the hub uses must accept the export without invalid entries. */
export function checkExport(exp: ExportV2): { ok: true } | { ok: false; error: string } {
  const res = parseExport(exp);
  if (!res.ok) return res;
  if (res.data.invalid.length || res.data.duplicates.length) {
    return { ok: false, error: `Izvoz ima ${res.data.invalid.length} neveljavnih in ${res.data.duplicates.length} podvojenih vnosov.` };
  }
  return { ok: true };
}

export function exportFileName(exportedAt: string): string {
  return `watchlater_export_${exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;
}

/** Triggers a download of a JSON file from the YouTube page. */
export function downloadJson(doc: Document, fileName: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = fileName;
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
