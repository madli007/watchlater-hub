import { chunk, IMPORT_CHUNK_SIZE, type ExportV2 } from '@wlh/domain';
import type { ScriptWarning } from './export';

/** One HTTP request; in Tampermonkey it is GM_xmlhttpRequest (no CORS, @connect limits the hosts). */
export type Transport = (req: { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text: string }>;

export class HubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HubError';
    this.status = status;
  }
}

export type HubPlan = { id: string; approved_at: string | null; planned: number; withdrawn: number; delete_ids: string[]; protected_ids: string[] };

export type HubOptions = {
  /** Supabase project URL, e.g. https://<ref>.supabase.co */
  baseUrl: string;
  token: string;
  transport: Transport;
  wait(ms: number): Promise<void>;
  newId?(): string;
};

function explain(status: number, serverMessage: string): string {
  if (status === 401) return 'Žeton ni veljaven ali je preklican. Ustvari novega v hubu (Nastavitve → Skripta) in ga vpiši v nastavitvah skripte.';
  if (status === 403) return 'Žeton tega ne dovoli (obseg). Za izvoz potrebuje »pošiljanje izvoza«, za brisanje »načrt čiščenja«.';
  if (status === 429) return 'Preveč zahtev s tem žetonom. Poskusi čez minuto.';
  if (status === 0) return 'Ni povezave s hubom.';
  return `Hub je zavrnil zahtevo (${status}): ${serverMessage}`;
}

export function createHub(opts: HubOptions) {
  const base = opts.baseUrl.replace(/\/+$/, '') + '/functions/v1';
  const newId = opts.newId ?? (() => crypto.randomUUID());

  /** Network errors, 5xx and 429 are retried with back-off; the server side is idempotent. */
  async function request<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    let delay = 1000;
    for (let attempt = 1; ; attempt++) {
      let status: number;
      let text = '';
      try {
        const res = await opts.transport({
          method,
          url: `${base}/${path}`,
          headers: { 'x-wlh-token': opts.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        status = res.status;
        text = res.text;
      } catch {
        status = 0;
      }
      if (status >= 200 && status < 300) return (text ? JSON.parse(text) : null) as T;
      const retryable = status === 0 || status === 429 || status >= 500;
      if (!retryable || attempt >= 5) {
        let message = text;
        try {
          message = (JSON.parse(text) as { error?: string }).error ?? text;
        } catch {
          /* not JSON */
        }
        throw new HubError(status, explain(status, message));
      }
      await opts.wait(status === 429 ? 20_000 : delay);
      delay = Math.min(delay * 2, 15_000);
    }
  }

  return {
    /** begin → chunks of 2.000 → finish. Returns the import ID; the hub shows it for review. */
    async sendExport(exp: ExportV2, warnings: ScriptWarning[], onProgress?: (sent: number, total: number) => void): Promise<string> {
      const begin = await request<{ import_id: string }>('ingest', 'POST', {
        action: 'begin',
        requestId: newId(),
        meta: {
          schemaVersion: 2,
          exportedAt: exp.exportedAt,
          itemCount: exp.videos.length,
          reportedTotal: exp.reportedTotal ?? null,
          hiddenUnavailable: exp.hiddenUnavailable ?? null,
          scriptVersion: exp.source?.version,
          locale: exp.source?.locale,
          warnings,
        },
      });
      const parts = chunk(exp.videos, IMPORT_CHUNK_SIZE);
      let sent = 0;
      onProgress?.(0, exp.videos.length);
      for (let i = 0; i < parts.length; i++) {
        await request('ingest', 'POST', { action: 'chunk', importId: begin.import_id, chunk: i, exportedAt: exp.exportedAt, videos: parts[i] });
        sent += parts[i]!.length;
        onProgress?.(sent, exp.videos.length);
      }
      await request('ingest', 'POST', { action: 'finish', importId: begin.import_id });
      return begin.import_id;
    },
    async getPlan(): Promise<HubPlan | null> {
      return (await request<{ plan: HubPlan | null }>('cleanup-plan', 'GET')).plan;
    },
    async sendReport(planId: string, report: unknown, requestId: string): Promise<{ received: boolean; replayed: boolean }> {
      return request('cleanup-plan', 'POST', { requestId, planId, report });
    },
  };
}

export type Hub = ReturnType<typeof createHub>;
