import type { PGliteWorker } from '@electric-sql/pglite/worker';
import { BackendError, type AuthEvent, type Backend, type SessionInfo } from './backend';

/**
 * Stand-in for Supabase, only bundled in `vite --mode mock`. The data side runs the real migrations
 * in PGlite (shared between tabs through a worker), so RPCs, RLS and conflicts behave like the real thing.
 * Test account: username `test`, password `pravilno-geslo-123`.
 *
 * window.__wlhMock:
 *   expireSession()          simulate an expired session
 *   setOffline(bool)         every request fails like a lost connection
 *   setLatency(ms)           delay per request
 *   fakeExport(n, opts)      invented export (userscript 0.9.0 format) as a JSON string
 *   resetData()              delete everything of the test user
 *   sql(query)               run SQL as superuser (debugging)
 *
 * mockEdge() stands in for the Edge Functions (ingest, cleanup-plan): the same handlers as in
 * supabase/functions, calling the RPCs as service_role. The lab page (lab/youtube.html) routes the
 * userscript's GM_xmlhttpRequest here.
 */
const STORAGE_KEY = 'wlh-mock-session';
const USERS: Record<string, { id: string; password: string }> = {
  'test@watchlater.invalid': { id: '11111111-1111-4111-8111-111111111111', password: 'pravilno-geslo-123' },
};

type MockControls = {
  expireSession(): void;
  signOutEverywhereCalls: number;
  setOffline(offline: boolean): void;
  setLatency(ms: number): void;
  fakeExport(count: number, opts?: { seed?: number; exportedAt?: string; startIndex?: number }): Promise<string>;
  resetData(): Promise<void>;
  sql(query: string, params?: unknown[]): Promise<unknown[]>;
};

declare global {
  interface Window {
    __wlhMock?: MockControls;
  }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dbPromise: Promise<PGliteWorker> | null = null;
function getDb(): Promise<PGliteWorker> {
  dbPromise ??= (async () => {
    const { PGliteWorker } = await import('@electric-sql/pglite/worker');
    const worker = new Worker(new URL('./mock/pglite-worker.ts', import.meta.url), { type: 'module' });
    const db = new PGliteWorker(worker);
    await db.waitReady;
    return db;
  })();
  return dbPromise;
}

/** Parameter types of public functions, so values can be cast like PostgREST does. */
const signatures = new Map<string, Promise<Map<string, string>>>();
function signature(db: PGliteWorker, fn: string): Promise<Map<string, string>> {
  let s = signatures.get(fn);
  if (!s) {
    s = db
      .query<{ names: string[] | null; types: string[] }>(
        `select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) as t) as types
         from pg_proc p where p.proname = $1 and p.pronamespace = 'public'::regnamespace`,
        [fn],
      )
      .then((res) => {
        const row = res.rows[0];
        if (!row) throw new BackendError('bad_request', `function public.${fn} does not exist`);
        return new Map((row.names ?? []).map((n, i) => [n, row.types[i]!]));
      });
    signatures.set(fn, s);
  }
  return s;
}

function pgArray(values: unknown[]): string {
  return '{' + values.map((v) => (v === null ? 'NULL' : '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"')).join(',') + '}';
}

function toParam(value: unknown, type: string): unknown {
  if (value === null || value === undefined) return null;
  if (type === 'jsonb' || type === 'json') return JSON.stringify(value);
  if (type.endsWith('[]') && Array.isArray(value)) return pgArray(value);
  return value;
}

function toBackendError(e: unknown): BackendError {
  if (e instanceof BackendError) return e;
  const err = e as { message?: string; code?: string };
  const code = err.code;
  const kind = code === '22023' || code === '42501' || code?.startsWith('22') || code?.startsWith('23') || code === '42883' ? 'bad_request' : 'server';
  return new BackendError(kind, err.message ?? String(e), code);
}

export function createMockBackend(): Backend {
  const listeners = new Set<(event: AuthEvent, session: SessionInfo | null) => void>();
  const read = (): SessionInfo | null => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as SessionInfo;
      if (s.expiresAt && s.expiresAt * 1000 < Date.now()) return null;
      return s;
    } catch {
      return null;
    }
  };
  const emit = (event: AuthEvent, session: SessionInfo | null) => listeners.forEach((l) => l(event, session));
  const state = { signOutEverywhereCalls: 0, offline: false, latency: 60 };

  /** Runs `fn` as the signed-in user (role authenticated + JWT claims), like PostgREST does. */
  async function asUser<T>(fn: (tx: Parameters<Parameters<PGliteWorker['transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    await delay(state.latency);
    if (state.offline) throw new BackendError('network', 'Failed to fetch (mock offline)');
    const session = read();
    if (!session) throw new BackendError('auth', 'JWT expired');
    const db = await getDb();
    try {
      return await db.transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: session.userId, role: 'authenticated' })]);
        await tx.exec('set local role authenticated');
        return fn(tx);
      });
    } catch (e) {
      throw toBackendError(e);
    }
  }

  window.__wlhMock = {
    expireSession() {
      localStorage.removeItem(STORAGE_KEY);
      emit('SIGNED_OUT', null);
    },
    get signOutEverywhereCalls() {
      return state.signOutEverywhereCalls;
    },
    setOffline(offline) {
      state.offline = offline;
      window.dispatchEvent(new Event(offline ? 'offline' : 'online'));
    },
    setLatency(ms) {
      state.latency = ms;
    },
    async fakeExport(count, opts = {}) {
      const { fakeExportV1 } = await import('@wlh/domain');
      return JSON.stringify(fakeExportV1({ count, ...opts }));
    },
    async resetData() {
      const db = await getDb();
      await db.exec(`
        begin;
        set local wlh.allow_video_delete = 'on';
        delete from public.ingest_items; delete from public.ingest_tokens;
        delete from public.reconciliations; delete from public.cleanup_runs; delete from public.action_log;
        delete from public.topics; delete from public.rules; delete from public.group_overrides; delete from public.watch_plans;
        delete from public.saved_views; delete from public.import_changes; delete from public.import_items;
        delete from public.videos; delete from public.imports;
        commit;`);
    },
    async sql(query, params = []) {
      const db = await getDb();
      return (await db.query(query, params)).rows;
    },
  };

  return {
    kind: 'mock',
    async getSession() {
      await delay(50);
      return read();
    },
    onAuthChange(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    async signIn(email, password) {
      await delay(300);
      const user = USERS[email];
      if (!user || user.password !== password) {
        return { error: { code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 } };
      }
      const session: SessionInfo = { userId: user.id, email, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      emit('SIGNED_IN', session);
      return { error: null };
    },
    async signOut(scope) {
      await delay(100);
      if (scope === 'global') state.signOutEverywhereCalls += 1;
      localStorage.removeItem(STORAGE_KEY);
      emit('SIGNED_OUT', null);
      return { error: null };
    },
    async rpc<T>(fn: string, args: Record<string, unknown> = {}) {
      if (!/^[a-z_]+$/.test(fn)) throw new BackendError('bad_request', 'invalid function name');
      const types = await signature(await getDb(), fn);
      const names = Object.keys(args);
      for (const n of names) if (!types.has(n)) throw new BackendError('bad_request', `unknown argument ${n} for ${fn}`);
      const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}::${types.get(n)}`).join(', ')}) as r`;
      const params = names.map((n) => toParam(args[n], types.get(n)!));
      const rows = await asUser((tx) => tx.query<{ r: T }>(sql, params));
      return rows.rows[0]!.r;
    },
    async select<T>(table: string, options: Parameters<Backend['select']>[1] = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      for (const [k, v] of Object.entries(options.eq ?? {})) {
        params.push(v);
        where.push(`t.${k} = $${params.length}`);
      }
      if (options.in) {
        params.push(pgArray(options.in[1]));
        where.push(`t.${options.in[0]}::text = any($${params.length}::text[])`);
      }
      const order = options.order ? ` order by t.${options.order.column} ${options.order.ascending === false ? 'desc' : 'asc'}` : '';
      const limit = options.limit ? ` limit ${Math.floor(options.limit)}` : '';
      const sql = `select to_jsonb(t) - 'owner_id' as r from public.${table} t${where.length ? ' where ' + where.join(' and ') : ''}${order}${limit}`;
      const rows = await asUser((tx) => tx.query<{ r: T }>(sql, params));
      return rows.rows.map((r) => r.r);
    },
    async insertSavedView(view) {
      await asUser((tx) =>
        tx.query('insert into public.saved_views (name, filters, is_default) values ($1, $2::jsonb, $3)', [view.name, JSON.stringify(view.filters ?? {}), view.is_default ?? false]),
      );
    },
    async updateSavedView(id, patch) {
      const sets: string[] = [];
      const params: unknown[] = [id];
      if (patch.name !== undefined) {
        params.push(patch.name);
        sets.push(`name = $${params.length}`);
      }
      if (patch.filters !== undefined) {
        params.push(JSON.stringify(patch.filters));
        sets.push(`filters = $${params.length}::jsonb`);
      }
      if (patch.is_default !== undefined) {
        params.push(patch.is_default);
        sets.push(`is_default = $${params.length}`);
      }
      if (!sets.length) return;
      await asUser((tx) => tx.query(`update public.saved_views set ${sets.join(', ')} where id = $1`, params));
    },
    async deleteSavedView(id) {
      await asUser((tx) => tx.query('delete from public.saved_views where id = $1', [id]));
    },
  };
}

const MOCK_ERRCODES: Record<string, string> = {
  'invalid token': '28000',
  'token scope does not allow this': '42501',
  'too many requests': 'WLH29',
};

/** Response of a fake Edge Function call: same handlers and RPCs as production, without HTTP. */
export async function mockEdge(req: { method: string; url: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; text: string }> {
  const { handleIngest, handleCleanupPlan, sha256Hex } = await import('../../../../supabase/functions/_shared/handlers');
  const name = new URL(req.url, location.origin).pathname.match(/\/functions\/v1\/([a-z-]+)$/)?.[1];
  const handler = name === 'ingest' ? handleIngest : name === 'cleanup-plan' ? handleCleanupPlan : null;
  if (!handler) return { status: 404, text: JSON.stringify({ error: 'not found' }) };
  await delay(80);
  const db = await getDb();
  const headers = new Map(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const types = await signature(db, fn);
    const names = Object.keys(args);
    const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}::${types.get(n)}`).join(', ')}) as r`;
    try {
      const data = await db.transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
        await tx.exec('set local role service_role');
        return (await tx.query<{ r: unknown }>(sql, names.map((n) => toParam(args[n], types.get(n)!)))).rows[0]!.r;
      });
      return { ok: true as const, data };
    } catch (e) {
      // PGliteWorker passes only the message across the worker boundary, not the SQLSTATE that
      // PostgREST returns; restore it from the messages the ingest RPCs raise.
      const message = (e as { message?: string }).message ?? String(e);
      const code = (e as { code?: string }).code ?? MOCK_ERRCODES[message] ?? '22023';
      return { ok: false as const, status: 400, code, message };
    }
  };
  const res = await handler(
    { method: req.method, header: (n: string) => headers.get(n.toLowerCase()) ?? null, text: async () => req.body ?? '' },
    { rpc, sha256Hex, log: (m: string, d?: unknown) => console.warn('[mock edge]', m, d) },
  );
  return { status: res.status, text: JSON.stringify(res.body) };
}
