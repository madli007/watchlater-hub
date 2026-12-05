// Edge Functions `ingest` and `cleanup-plan` end to end: handler → PostgREST-like RPC as service_role → PGlite
// with the real migrations. Plus the hub side (owner session) that reviews what the script sent.
import type { PGlite } from '@electric-sql/pglite';
import {
  buildImportPreview,
  buildReconciliationPreview,
  chunk,
  fakeVideoId,
  parseExport,
  parseReconciliationReport,
  type ExportV2Video,
  type VideoRow,
} from '@wlh/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleCleanupPlan, handleIngest, sha256Hex, type Deps, type HandlerResponse } from '../functions/_shared/handlers';
import { OWNER, STRANGER, createDb, pgliteServiceRpc, rpc } from './harness';

let db: PGlite;
let deps: Deps;
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const j = (x: unknown) => JSON.stringify(x);
const vid = (n: number) => fakeVideoId(n);
const EXPORTED_AT = '2026-12-05T10:00:00.000Z';

beforeEach(async () => {
  db = await createDb();
  deps = { rpc: pgliteServiceRpc(db), sha256Hex };
});
afterEach(async () => {
  await db.close();
});

type Call = { method?: string; token?: string | null; body?: unknown };
async function call(handler: typeof handleIngest, { method = 'POST', token = null, body }: Call): Promise<HandlerResponse> {
  return handler(
    {
      method,
      header: (name) => (name.toLowerCase() === 'x-wlh-token' ? token : null),
      text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
    },
    deps,
  );
}
const ingest = (token: string | null, body: unknown) => call(handleIngest, { token, body });
const getPlan = (token: string | null) => call(handleCleanupPlan, { method: 'GET', token });
const postReport = (token: string | null, body: unknown) => call(handleCleanupPlan, { token, body });

async function createToken(scopes: string[], sub = OWNER): Promise<{ id: string; token: string; prefix: string }> {
  return rpc(db, sub, 'create_ingest_token', ['Skripta', `{${scopes.join(',')}}`]);
}

const v2 = (n: number, extra: Partial<ExportV2Video> = {}): ExportV2Video => ({
  videoId: vid(n),
  title: `Video ${n}`,
  channelName: 'Kanal',
  channelHandle: '@kanal',
  durationSeconds: 60 + n,
  publishedText: 'pred 2 leti',
  viewsText: '1,2 tis. ogledov',
  ...extra,
});

/** What the userscript does: begin → chunks → finish. */
async function send(token: string, videos: ExportV2Video[], opts: { size?: number; requestId?: string; reportedTotal?: number } = {}) {
  const begin = await ingest(token, {
    action: 'begin',
    requestId: opts.requestId ?? uuid(),
    meta: { schemaVersion: 2, exportedAt: EXPORTED_AT, itemCount: videos.length, reportedTotal: opts.reportedTotal ?? videos.length, scriptVersion: '1.0.0', locale: 'sl' },
  });
  expect(begin.status, j(begin.body)).toBe(200);
  const importId = (begin.body as { import_id: string }).import_id;
  const parts = chunk(videos, opts.size ?? 2000);
  for (let i = 0; i < parts.length; i++) {
    const res = await ingest(token, { action: 'chunk', importId, chunk: i, exportedAt: EXPORTED_AT, videos: parts[i] });
    expect(res.status, j(res.body)).toBe(200);
  }
  const finish = await ingest(token, { action: 'finish', importId });
  expect(finish.status, j(finish.body)).toBe(200);
  return importId;
}

const overview = (sub = OWNER) =>
  rpc<{ script_import: { id: string; item_count: number } | null; script_reports: number; active_tokens: number; latest_import_id: string | null; latest_import_exported_at: string | null; latest_import_fingerprint: string | null }>(db, sub, 'get_overview');
const videos = (sub = OWNER) => rpc<VideoRow[]>(db, sub, 'get_videos');

/** What the hub does with a waiting script import: the same parse/preview as a file, then adopt → stage → commit. */
async function reviewAndCommit(importId: string, sub = OWNER) {
  const payload = await rpc<{ import: { exported_at: string; reported_total: number | null; script_version: string | null }; videos: unknown[] }>(db, sub, 'get_ingest_payload', [importId]);
  const parsed = parseExport({ schemaVersion: 2, exportedAt: payload.import.exported_at, reportedTotal: payload.import.reported_total, source: { version: payload.import.script_version ?? undefined }, videos: payload.videos });
  if (!parsed.ok) throw new Error(parsed.error);
  const ov = await overview(sub);
  const preview = buildImportPreview(parsed.data, await videos(sub), ov.latest_import_id ? { id: ov.latest_import_id, exported_at: ov.latest_import_exported_at, fingerprint: ov.latest_import_fingerprint } : null);
  await rpc(db, sub, 'adopt_script_import', [importId, j({ item_count: preview.rows.length, fingerprint: preview.fingerprint, warnings: [] })]);
  for (const [i, part] of chunk(preview.rows, 2000).entries()) await rpc(db, sub, 'stage_import_items', [importId, i, j(part)]);
  return { preview, result: await rpc<Record<string, unknown>>(db, sub, 'commit_import', [importId, preview.baselineImportId]) };
}

describe('tokens', () => {
  it('the token is shown once; only the hash and a prefix are stored', async () => {
    const t = await createToken(['ingest', 'cleanup']);
    expect(t.token).toMatch(/^wlh_[0-9a-f]{64}$/);
    expect(t.prefix).toBe(t.token.slice(0, 12));
    const listed = await rpc<Record<string, unknown>[]>(db, OWNER, 'get_ingest_tokens');
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(t.token);
    expect(Object.keys(listed[0]!).sort()).toEqual(['created_at', 'id', 'last_used_at', 'name', 'prefix', 'revoked_at', 'scopes']);
    const stored = await db.query<{ token_hash: string }>('select token_hash from public.ingest_tokens');
    expect(stored.rows[0]!.token_hash).toBe(await sha256Hex(t.token));
    // The stranger does not see it.
    expect(await rpc(db, STRANGER, 'get_ingest_tokens')).toEqual([]);
  });

  it('validates name and scopes, at most 10 active tokens', async () => {
    await expect(rpc(db, OWNER, 'create_ingest_token', ['', '{ingest}'])).rejects.toThrow(/name/);
    await expect(rpc(db, OWNER, 'create_ingest_token', ['x', '{}'])).rejects.toThrow(/scopes/);
    await expect(rpc(db, OWNER, 'create_ingest_token', ['x', '{admin}'])).rejects.toThrow(/scopes/);
    for (let i = 0; i < 10; i++) await createToken(['ingest']);
    await expect(createToken(['ingest'])).rejects.toThrow(/at most 10/);
  });

  it('missing, malformed, unknown and revoked tokens are rejected before anything else', async () => {
    expect(await ingest(null, { action: 'finish', importId: uuid() })).toEqual({ status: 401, body: { error: 'missing token' } });
    expect((await ingest('abc', {})).status).toBe(401);
    expect(await ingest(`wlh_${'0'.repeat(64)}`, { action: 'finish', importId: uuid() })).toEqual({ status: 401, body: { error: 'invalid token' } });
    const t = await createToken(['ingest', 'cleanup']);
    await rpc(db, OWNER, 'revoke_ingest_token', [t.id]);
    expect((await ingest(t.token, { action: 'finish', importId: uuid() })).status).toBe(401);
    expect((await getPlan(t.token)).status).toBe(401);
    // The stranger cannot revoke the owner's token.
    const other = await createToken(['ingest']);
    await expect(rpc(db, STRANGER, 'revoke_ingest_token', [other.id])).rejects.toThrow(/not found/);
  });

  it('scopes: an ingest token cannot read the plan, a cleanup token cannot send an export', async () => {
    const ingestOnly = await createToken(['ingest']);
    const cleanupOnly = await createToken(['cleanup']);
    expect(await getPlan(ingestOnly.token)).toEqual({ status: 403, body: { error: 'token scope does not allow this' } });
    const res = await ingest(cleanupOnly.token, { action: 'begin', requestId: uuid(), meta: { schemaVersion: 2, exportedAt: EXPORTED_AT, itemCount: 1 } });
    expect(res.status).toBe(403);
  });

  it('rate limit per token; last_used_at is recorded', async () => {
    const t = await createToken(['cleanup']);
    for (let i = 0; i < 120; i++) expect((await getPlan(t.token)).status).toBe(200);
    expect(await getPlan(t.token)).toEqual({ status: 429, body: { error: 'too many requests' } });
    const row = await db.query<{ last_used_at: string | null }>('select last_used_at from public.ingest_tokens');
    expect(row.rows[0]!.last_used_at).not.toBeNull();
  });

  it('wrong methods and bodies', async () => {
    const t = await createToken(['ingest', 'cleanup']);
    expect((await call(handleIngest, { method: 'GET', token: t.token })).status).toBe(405);
    expect((await call(handleIngest, { method: 'OPTIONS', token: t.token })).status).toBe(405);
    expect((await call(handleCleanupPlan, { method: 'DELETE', token: t.token })).status).toBe(405);
    expect((await ingest(t.token, 'not json')).status).toBe(400);
    expect((await ingest(t.token, { action: 'drop' })).status).toBe(400);
  });
});

describe('ingest → review in the hub', () => {
  it('script export waits for review, nothing changes until the hub commits it like a file', async () => {
    const t = await createToken(['ingest']);
    const list = [v2(1), v2(2, { durationKind: 'LIVE', durationSeconds: null }), v2(3, { watchProgressPct: 85 }), v2(4), v2(5)];
    const importId = await send(t.token, list, { size: 2 });

    expect(await videos()).toEqual([]);
    const ov = await overview();
    expect(ov.script_import).toMatchObject({ id: importId, item_count: 5 });

    const { result, preview } = await reviewAndCommit(importId);
    expect(result).toMatchObject({ status: 'committed', added: 5 });
    expect(preview.counts).toMatchObject({ added: 5, invalid: 0, duplicates: 0 });
    const rows = new Map((await videos()).map((v) => [v.video_id, v]));
    expect(rows.get(vid(2))).toMatchObject({ duration_s: null, badges: ['LIVE'] });
    expect(rows.get(vid(3))).toMatchObject({ watch_progress_pct: 85, view_count: 1200 });
    expect((await overview()).script_import).toBeNull();
    // The raw payload is gone once the import is committed.
    expect((await db.query('select 1 from public.ingest_items')).rows).toHaveLength(0);
    const imp = await db.query<{ source: string; fingerprint: string | null }>('select source, fingerprint from public.imports');
    expect(imp.rows[0]).toEqual({ source: 'userscript', fingerprint: preview.fingerprint });
  });

  it('repeating a request does not create a second import or duplicate rows', async () => {
    const t = await createToken(['ingest']);
    const requestId = uuid();
    const begin = () => ingest(t.token, { action: 'begin', requestId, meta: { schemaVersion: 2, exportedAt: EXPORTED_AT, itemCount: 3 } });
    const first = (await begin()).body as { import_id: string };
    const again = (await begin()).body as { import_id: string; replayed: boolean };
    expect(again).toMatchObject({ import_id: first.import_id, replayed: true });
    const chunkBody = { action: 'chunk', importId: first.import_id, chunk: 0, exportedAt: EXPORTED_AT, videos: [v2(1), v2(2)] };
    expect((await ingest(t.token, chunkBody)).body).toEqual({ staged: 2 });
    expect((await ingest(t.token, chunkBody)).body).toEqual({ staged: 2 });
    // finish before everything arrived is refused
    expect(await ingest(t.token, { action: 'finish', importId: first.import_id })).toEqual({ status: 400, body: { error: 'staged 2 of 3 items' } });
    expect((await ingest(t.token, { action: 'chunk', importId: first.import_id, chunk: 1, exportedAt: EXPORTED_AT, videos: [v2(3)] })).status).toBe(200);
    expect((await ingest(t.token, { action: 'finish', importId: first.import_id })).body).toMatchObject({ ready: true, replayed: false });
    expect((await ingest(t.token, { action: 'finish', importId: first.import_id })).body).toMatchObject({ ready: true, replayed: true });
    // after finish, no more chunks
    expect((await ingest(t.token, chunkBody)).status).toBe(400);
    expect((await db.query('select 1 from public.imports')).rows).toHaveLength(1);
  });

  it('validates the chunk on the server (zod schema from packages/domain + SQL checks)', async () => {
    const t = await createToken(['ingest']);
    const begin = (await ingest(t.token, { action: 'begin', requestId: uuid(), meta: { schemaVersion: 2, exportedAt: EXPORTED_AT, itemCount: 4 } })).body as { import_id: string };
    const send = (c: number, videos: unknown[], exportedAt = EXPORTED_AT) => ingest(t.token, { action: 'chunk', importId: begin.import_id, chunk: c, exportedAt, videos });
    expect((await send(0, [{ videoId: 'too-short' }])).body).toEqual({ error: 'Export ne vsebuje nobenega veljavnega videa.' });
    expect((await send(0, [v2(1), { videoId: 'bad' }])).body).toEqual({ error: 'invalid video at index 1: neveljaven videoId' });
    expect((await send(0, [v2(1), v2(1)])).body).toEqual({ error: `duplicate videoId ${vid(1)}` });
    expect((await send(0, [v2(1)], '2026-12-04T10:00:00.000Z')).body).toEqual({ error: 'exported_at does not match the import' });
    expect((await send(0, [v2(1), v2(2)])).status).toBe(200);
    expect((await send(1, [v2(2)])).body).toEqual({ error: 'duplicate videoId across chunks' });
    expect((await send(1, [v2(3), v2(4), v2(5)])).body).toEqual({ error: 'more items than announced' });
    // Unknown fields are dropped before storing.
    expect((await send(1, [{ ...v2(3), secret: 'x' }])).status).toBe(200);
    const stored = await db.query<{ items: unknown[] }>('select items from public.ingest_items where chunk = 1');
    expect(JSON.stringify(stored.rows[0]!.items)).not.toContain('secret');
    // schema v1 is not accepted from the script
    expect((await ingest(t.token, { action: 'begin', requestId: uuid(), meta: { schemaVersion: 1, exportedAt: EXPORTED_AT, itemCount: 1 } })).status).toBe(400);
  });

  it('only one script import waits: a newer one replaces the older', async () => {
    const t = await createToken(['ingest']);
    const first = await send(t.token, [v2(1)]);
    const second = await send(t.token, [v2(1), v2(2)]);
    expect((await overview()).script_import).toMatchObject({ id: second, item_count: 2 });
    expect((await db.query('select 1 from public.imports where id = $1', [first])).rows).toHaveLength(0);
  });

  it("a token only ever acts for its owner (the stranger's token cannot touch the owner's import)", async () => {
    const mine = await createToken(['ingest']);
    const theirs = await createToken(['ingest'], STRANGER);
    const begin = (await ingest(mine.token, { action: 'begin', requestId: uuid(), meta: { schemaVersion: 2, exportedAt: EXPORTED_AT, itemCount: 1 } })).body as { import_id: string };
    expect((await ingest(theirs.token, { action: 'chunk', importId: begin.import_id, chunk: 0, exportedAt: EXPORTED_AT, videos: [v2(1)] })).body).toEqual({ error: 'import not found' });
    expect((await ingest(theirs.token, { action: 'finish', importId: begin.import_id })).body).toEqual({ error: 'import not found' });
    // and the stranger's hub session cannot read or adopt it
    expect(await rpc(db, STRANGER, 'get_ingest_payload', [begin.import_id])).toBeNull();
    await expect(rpc(db, STRANGER, 'adopt_script_import', [begin.import_id, j({ item_count: 1 })])).rejects.toThrow(/not found/);
  });

  it('an unfinished script import cannot be adopted; a rejected one is discarded with its payload', async () => {
    const t = await createToken(['ingest']);
    const begin = (await ingest(t.token, { action: 'begin', requestId: uuid(), meta: { schemaVersion: 2, exportedAt: EXPORTED_AT, itemCount: 2 } })).body as { import_id: string };
    await ingest(t.token, { action: 'chunk', importId: begin.import_id, chunk: 0, exportedAt: EXPORTED_AT, videos: [v2(1)] });
    await expect(rpc(db, OWNER, 'adopt_script_import', [begin.import_id, j({ item_count: 1 })])).rejects.toThrow(/not waiting/);
    const ready = await send(t.token, [v2(1)]);
    await rpc(db, OWNER, 'discard_import', [ready]);
    expect((await db.query('select 1 from public.ingest_items')).rows).toHaveLength(0);
    expect((await overview()).script_import).toBeNull();
  });

  it('a file upload in the hub does not clean up a finished script import that waits for review', async () => {
    const t = await createToken(['ingest']);
    const id = await send(t.token, [v2(1)]);
    await db.exec(`update public.imports set created_at = now() - interval '3 hours' where id = '${id}'`);
    await rpc(db, OWNER, 'begin_import', [uuid(), j({ item_count: 1, schema_version: 2, exported_at: EXPORTED_AT })]);
    expect((await overview()).script_import).toMatchObject({ id });
  });
});

describe('cleanup plan for the script', () => {
  type Plan = { id: string; delete_ids: string[]; protected_ids: string[]; withdrawn: number; planned: number };

  async function setup() {
    const t = await createToken(['ingest', 'cleanup']);
    const id = await send(t.token, [1, 2, 3, 4, 5, 6].map((n) => v2(n)));
    await reviewAndCommit(id);
    const rows = new Map((await videos()).map((v) => [v.video_id, v]));
    const set = (n: number, patch: Record<string, unknown>) => ({ video_id: vid(n), expected_version: rows.get(vid(n))!.version, patch });
    await rpc(db, OWNER, 'apply_decisions', [uuid(), 'test', j([set(1, { decision: 'delete' }), set(2, { decision: 'delete' }), set(3, { decision: 'delete' }), set(4, { decision: 'keep' }), set(5, { protected: true })])]);
    const draft = await rpc<{ id: string }>(db, OWNER, 'create_cleanup_draft', [uuid()]);
    await rpc(db, OWNER, 'approve_cleanup_run', [draft.id, 3]);
    return { token: t.token, runId: draft.id };
  }

  it('no approved plan → plan: null', async () => {
    const t = await createToken(['cleanup']);
    expect(await getPlan(t.token)).toEqual({ status: 200, body: { plan: null } });
  });

  it('the script gets only the approved plan: IDs to delete and protected IDs; taking it marks it executing', async () => {
    const { token, runId } = await setup();
    // After approval the owner changes their mind about video 3: it is never sent for deletion.
    const v3 = (await videos()).find((v) => v.video_id === vid(3))!;
    await rpc(db, OWNER, 'apply_decisions', [uuid(), 'test', j([{ video_id: vid(3), expected_version: v3.version, patch: { decision: 'keep' } }])]);

    const res = await getPlan(token);
    expect(res.status).toBe(200);
    const plan = (res.body as { plan: Plan }).plan;
    expect(plan).toMatchObject({ id: runId, planned: 3, withdrawn: 1, delete_ids: [vid(1), vid(2)] });
    expect(plan.protected_ids.sort()).toEqual([vid(3), vid(4), vid(5)].sort());
    expect(JSON.stringify(res.body)).not.toMatch(/Video \d/); // no titles, notes, tags
    const run = await db.query<{ status: string; script_claimed_at: string | null }>('select status, script_claimed_at from public.cleanup_runs where id = $1', [runId]);
    expect(run.rows[0]).toMatchObject({ status: 'executing' });
    expect(run.rows[0]!.script_claimed_at).not.toBeNull();
  });

  it('the report waits for review; the hub confirms it with commit_reconciliation', async () => {
    const { token, runId } = await setup();
    await getPlan(token);
    const report = {
      schemaVersion: 1,
      mode: 'delete-reconciliation-report',
      runId,
      reconciledAt: '2026-12-05T12:00:00.000Z',
      executionStatus: 'completed',
      confirmedRemoved: [vid(1)],
      remainingCandidates: [{ videoId: vid(2) }],
      protectedPresent: [vid(4)],
      missingProtected: [vid(5)],
      failures: [{ videoId: vid(2), error: 'Meni se ni odprl' }],
      currentPlaylist: { videos: [{ videoId: vid(2), title: 'osebno' }] },
    };
    const requestId = uuid();
    expect(await postReport(token, { requestId, planId: runId, report })).toEqual({ status: 200, body: { received: true, replayed: false } });
    expect((await postReport(token, { requestId, planId: runId, report })).body).toEqual({ received: true, replayed: true });

    // Nothing applied yet.
    expect((await videos()).find((v) => v.video_id === vid(1))!.present).toBe(true);
    expect((await overview()).script_reports).toBe(1);
    const stored = await db.query<{ script_report: Record<string, unknown> }>('select script_report from public.cleanup_runs where id = $1', [runId]);
    expect(stored.rows[0]!.script_report).not.toHaveProperty('currentPlaylist');
    expect(stored.rows[0]!.script_report).toMatchObject({ executionStatus: 'completed', failures: [{ videoId: vid(2), error: 'Meni se ni odprl' }] });

    // The hub: same parser and preview as an uploaded report file.
    const parsed = parseReconciliationReport(stored.rows[0]!.script_report);
    if (!parsed.ok) throw new Error(parsed.error);
    const preview = buildReconciliationPreview(parsed.data, [vid(1), vid(2), vid(3)]);
    expect(preview).toMatchObject({ confirmedRemoved: [vid(1)], stillPresent: [vid(2)], protectedMissing: [vid(5)] });
    await rpc(db, OWNER, 'commit_reconciliation', [uuid(), runId, `{${preview.confirmedRemoved}}`, `{${preview.stillPresent}}`, `{${preview.protectedMissing}}`, j({ runId })]);
    expect((await videos()).find((v) => v.video_id === vid(1))!.present).toBe(false);
    expect((await overview()).script_reports).toBe(0);

    // Next day (daily limit): another report for the same plan shows up again.
    await new Promise((r) => setTimeout(r, 5));
    expect((await postReport(token, { requestId: uuid(), planId: runId, report: { ...report, confirmedRemoved: [vid(1), vid(2)], remainingCandidates: [] } })).status).toBe(200);
    expect((await overview()).script_reports).toBe(1);
    await rpc(db, OWNER, 'discard_script_report', [runId]);
    expect((await overview()).script_reports).toBe(0);
  });

  it('rejects reports for other plans, foreign IDs, other modes; an ingest-only token cannot report', async () => {
    const { token, runId } = await setup();
    const base = { mode: 'delete-reconciliation-report', confirmedRemoved: [vid(1)] };
    expect((await postReport(token, { requestId: uuid(), planId: runId, report: { ...base, confirmedRemoved: [vid(6)] } })).body).toEqual({ error: 'the report contains videos that are not in this plan' });
    expect((await postReport(token, { requestId: uuid(), planId: uuid(), report: base })).body).toEqual({ error: 'plan not found' });
    expect((await postReport(token, { requestId: uuid(), planId: runId, report: { mode: 'delete-execution-report' } })).status).toBe(400);
    const ingestOnly = await createToken(['ingest']);
    expect((await postReport(ingestOnly.token, { requestId: uuid(), planId: runId, report: base })).status).toBe(403);
    const theirs = await createToken(['cleanup'], STRANGER);
    expect((await postReport(theirs.token, { requestId: uuid(), planId: runId, report: base })).body).toEqual({ error: 'plan not found' });
    expect(await getPlan(theirs.token)).toEqual({ status: 200, body: { plan: null } });
    // A cancelled plan is not handed out and takes no reports.
    await rpc(db, OWNER, 'cancel_cleanup_run', [runId]);
    expect((await getPlan(token)).body).toEqual({ plan: null });
    expect((await postReport(token, { requestId: uuid(), planId: runId, report: base })).body).toEqual({ error: 'the plan is not approved' });
  });
});
