// Logic of the Edge Functions `ingest` and `cleanup-plan`, without Deno: the entry points
// (ingest/index.ts, cleanup-plan/index.ts, bundled by scripts/build-functions.mjs) only adapt
// Request/Response. Tested in supabase/tests/functions.test.ts (fake RPC and PGlite as service_role).
//
// Security model:
// * The token (header x-wlh-token) is checked before anything else; only its SHA-256 goes to the database.
// * The database functions (private.ingest_*) check the token again (revoked? scope? rate limit?) and use
//   its owner. EXECUTE on them is granted only to service_role, which these functions use.
// * No CORS headers: the userscript uses GM_xmlhttpRequest; pages in a browser cannot read responses,
//   and the custom header forces a preflight that is never answered.
// * Errors do not leak internals: only our own bad-request messages (SQLSTATE 22023) are passed on.
import { IMPORT_CHUNK_SIZE, parseReconciliationReport, validateIngestChunk } from '@wlh/domain';
import { z } from 'zod';

export type RpcResult = { ok: true; data: unknown } | { ok: false; status: number; code: string | null; message: string };
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<RpcResult>;

export type Deps = {
  rpc: Rpc;
  sha256Hex(text: string): Promise<string>;
  /** Server-side logging (never returned to the client). */
  log?(message: string, detail?: unknown): void;
};

export type HandlerRequest = { method: string; header(name: string): string | null; text(): Promise<string> };
export type HandlerResponse = { status: number; body: unknown };

export const TOKEN_HEADER = 'x-wlh-token';
export const TOKEN_RE = /^wlh_[0-9a-f]{64}$/;
/** 2.000 v2 videos are ~1 MB; leave room, but refuse anything absurd before parsing. */
export const MAX_BODY_BYTES = 6 * 1024 * 1024;

const json = (status: number, body: unknown): HandlerResponse => ({ status, body });
const fail = (status: number, error: string) => json(status, { error });

/** Maps database errors to HTTP without internal details. */
function fromRpcError(res: Extract<RpcResult, { ok: false }>, deps: Deps): HandlerResponse {
  switch (res.code) {
    case '28000':
      return fail(401, 'invalid token');
    case '42501':
      return fail(403, 'token scope does not allow this');
    case 'WLH29':
      return fail(429, 'too many requests');
    case '22023':
      return fail(400, res.message);
    default:
      if (res.code?.startsWith('22') || res.code?.startsWith('23')) return fail(400, 'invalid request');
      deps.log?.('rpc failed', { status: res.status, code: res.code, message: res.message });
      return fail(500, 'server error');
  }
}

type Auth = { ok: true; hash: string } | { ok: false; response: HandlerResponse };

async function authenticate(req: HandlerRequest, deps: Deps): Promise<Auth> {
  const token = req.header(TOKEN_HEADER)?.trim() ?? '';
  if (!token) return { ok: false, response: fail(401, 'missing token') };
  if (!TOKEN_RE.test(token)) return { ok: false, response: fail(401, 'invalid token') };
  return { ok: true, hash: await deps.sha256Hex(token) };
}

async function readJson(req: HandlerRequest): Promise<{ ok: true; value: unknown } | { ok: false; response: HandlerResponse }> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return { ok: false, response: fail(413, 'request too large') };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, response: fail(400, 'body is not JSON') };
  }
}

function describe(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'invalid body';
}

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: true });
const warnings = z.array(z.object({ code: z.string().max(50), message: z.string().max(500) })).max(20);

const ingestBody = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('begin'),
    requestId: uuid,
    meta: z.object({
      schemaVersion: z.literal(2),
      exportedAt: isoDate,
      itemCount: z.number().int().min(1).max(50_000),
      reportedTotal: z.number().int().nonnegative().nullable().optional(),
      hiddenUnavailable: z.number().int().nonnegative().nullable().optional(),
      scriptVersion: z.string().max(50).optional(),
      locale: z.string().max(20).optional(),
      warnings: warnings.optional(),
    }),
  }),
  z.object({
    action: z.literal('chunk'),
    importId: uuid,
    chunk: z.number().int().min(0).max(1000),
    exportedAt: isoDate,
    videos: z.array(z.unknown()).min(1).max(IMPORT_CHUNK_SIZE),
  }),
  z.object({ action: z.literal('finish'), importId: uuid }),
]);

/** POST /functions/v1/ingest — begin → chunk … → finish (the same chunking as stage_import_items). */
export async function handleIngest(req: HandlerRequest, deps: Deps): Promise<HandlerResponse> {
  if (req.method !== 'POST') return fail(405, 'method not allowed');
  const auth = await authenticate(req, deps);
  if (!auth.ok) return auth.response;
  const body = await readJson(req);
  if (!body.ok) return body.response;
  const parsed = ingestBody.safeParse(body.value);
  if (!parsed.success) return fail(400, describe(parsed.error));
  const b = parsed.data;

  let res: RpcResult;
  if (b.action === 'begin') {
    const m = b.meta;
    res = await deps.rpc('ingest_begin', {
      p_token_hash: auth.hash,
      p_request_id: b.requestId,
      p_meta: {
        item_count: m.itemCount,
        schema_version: 2,
        exported_at: new Date(m.exportedAt).toISOString(),
        reported_total: m.reportedTotal ?? null,
        hidden_unavailable: m.hiddenUnavailable ?? null,
        script_version: m.scriptVersion ?? null,
        locale: m.locale ?? null,
        warnings: m.warnings ?? [],
      },
    });
  } else if (b.action === 'chunk') {
    const exportedAt = new Date(b.exportedAt).toISOString();
    const checked = validateIngestChunk(exportedAt, b.videos);
    if (!checked.ok) return fail(400, checked.error);
    res = await deps.rpc('ingest_stage', {
      p_token_hash: auth.hash,
      p_import_id: b.importId,
      p_exported_at: exportedAt,
      p_chunk: b.chunk,
      p_items: checked.videos,
    });
  } else {
    res = await deps.rpc('ingest_finish', { p_token_hash: auth.hash, p_import_id: b.importId });
  }
  return res.ok ? json(200, res.data) : fromRpcError(res, deps);
}

const reportBody = z.object({
  requestId: uuid,
  planId: uuid,
  report: z.unknown(),
});

/** Extra fields the new userscript adds to the reconciliation report (shown in the hub). */
const reportExtras = z.object({
  executionStatus: z.string().max(50).optional().catch(undefined),
  stopReason: z.string().max(500).optional().catch(undefined),
  scriptVersion: z.string().max(50).optional().catch(undefined),
  failures: z
    .array(z.object({ videoId: z.string().max(20), error: z.string().max(300).catch('') }))
    .max(5000)
    .optional()
    .catch(undefined),
  notFound: z.array(z.string().max(20)).max(50_000).optional().catch(undefined),
});

/**
 * GET  /functions/v1/cleanup-plan — the approved plan (IDs to delete + protected IDs), or { plan: null }.
 * POST /functions/v1/cleanup-plan — the script's reconciliation report; it waits for review in the hub.
 */
export async function handleCleanupPlan(req: HandlerRequest, deps: Deps): Promise<HandlerResponse> {
  if (req.method !== 'GET' && req.method !== 'POST') return fail(405, 'method not allowed');
  const auth = await authenticate(req, deps);
  if (!auth.ok) return auth.response;

  if (req.method === 'GET') {
    const res = await deps.rpc('ingest_get_plan', { p_token_hash: auth.hash });
    return res.ok ? json(200, res.data) : fromRpcError(res, deps);
  }

  const body = await readJson(req);
  if (!body.ok) return body.response;
  const parsed = reportBody.safeParse(body.value);
  if (!parsed.success) return fail(400, describe(parsed.error));
  const report = parseReconciliationReport(parsed.data.report);
  if (!report.ok) return fail(400, report.error);
  const extras = reportExtras.parse(parsed.data.report ?? {});
  const r = report.data;
  // Normalized: only IDs and a few known fields are stored, never the script's copy of the playlist.
  const normalized = {
    mode: 'delete-reconciliation-report',
    source: 'watchlater-hub-userscript',
    runId: r.runId,
    reconciledAt: r.reconciledAt,
    confirmedRemoved: r.confirmedRemoved,
    remainingCandidates: r.stillPresent,
    protectedPresent: r.protectedPresent,
    missingProtected: r.protectedMissing,
    ...extras,
  };
  const res = await deps.rpc('ingest_submit_report', {
    p_token_hash: auth.hash,
    p_request_id: parsed.data.requestId,
    p_plan_id: parsed.data.planId,
    p_report: normalized,
  });
  return res.ok ? json(200, res.data) : fromRpcError(res, deps);
}

/** PostgREST call with the service_role key (legacy JWT or new sb_secret_ key). */
export function postgrestRpc(supabaseUrl: string, serviceKey: string, fetchImpl: typeof fetch = fetch): Rpc {
  const base = supabaseUrl.replace(/\/+$/, '');
  return async (fn, args) => {
    const headers: Record<string, string> = { apikey: serviceKey, 'content-type': 'application/json' };
    if (serviceKey.startsWith('eyJ')) headers.authorization = `Bearer ${serviceKey}`;
    const res = await fetchImpl(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (res.ok) return { ok: true, data };
    const err = (data && typeof data === 'object' ? data : {}) as { code?: string; message?: string };
    return { ok: false, status: res.status, code: err.code ?? null, message: err.message ?? `HTTP ${res.status}` };
  };
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Turns a handler into a fetch-style server function (used by the Deno entry points). */
export function serve(handler: (req: HandlerRequest, deps: Deps) => Promise<HandlerResponse>, deps: Deps) {
  return async (request: Request): Promise<Response> => {
    let result: HandlerResponse;
    try {
      result = await handler({ method: request.method, header: (n) => request.headers.get(n), text: () => request.text() }, deps);
    } catch (e) {
      deps.log?.('unhandled', e instanceof Error ? e.message : String(e));
      result = { status: 500, body: { error: 'server error' } };
    }
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  };
}
