import { createClient, type Session } from '@supabase/supabase-js';
import { BackendError, type AuthEvent, type Backend, type SessionInfo } from './backend';

function toSessionInfo(session: Session | null): SessionInfo | null {
  if (!session) return null;
  return {
    userId: session.user.id,
    email: session.user.email ?? null,
    expiresAt: session.expires_at ?? null,
  };
}

const KNOWN_EVENTS = new Set<AuthEvent>(['SIGNED_IN', 'SIGNED_OUT', 'TOKEN_REFRESHED', 'USER_UPDATED']);

type PgError = { message?: string; code?: string; details?: string; hint?: string; status?: number };

/** Maps PostgREST / fetch failures to the error kinds the app understands. */
export function toBackendError(error: PgError | Error, status?: number): BackendError {
  const message = error.message ?? 'Neznana napaka';
  const code = 'code' in error ? error.code : undefined;
  if (/Failed to fetch|NetworkError|Load failed|fetch failed|network/i.test(message) || status === 0) {
    return new BackendError('network', message, code);
  }
  if (status === 401 || code === 'PGRST301' || code === 'PGRST303' || /JWT/i.test(message)) return new BackendError('auth', message, code);
  if (code === '22023' || code === '42501' || code?.startsWith('22') || code?.startsWith('23') || status === 400) {
    return new BackendError('bad_request', message, code);
  }
  return new BackendError('server', message, code);
}

export function createSupabaseBackend(url: string, publishableKey: string): Backend {
  const client = createClient(url, publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'wlh-auth',
    },
  });

  return {
    kind: 'supabase',
    async getSession() {
      const { data } = await client.auth.getSession();
      return toSessionInfo(data.session);
    },
    onAuthChange(callback) {
      // Do not call other supabase methods synchronously inside this callback (supabase-js deadlock).
      const { data } = client.auth.onAuthStateChange((event, session) => {
        if (KNOWN_EVENTS.has(event as AuthEvent)) callback(event as AuthEvent, toSessionInfo(session));
      });
      return () => data.subscription.unsubscribe();
    },
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password });
      return { error: error ? { message: error.message, code: error.code, status: error.status } : null };
    },
    async signOut(scope) {
      const { error } = await client.auth.signOut({ scope });
      return { error: error ? { message: error.message, code: error.code, status: error.status } : null };
    },
    async rpc<T>(fn: string, args: Record<string, unknown> = {}) {
      try {
        const { data, error, status } = await client.rpc(fn, args);
        if (error) throw toBackendError(error, status);
        return data as T;
      } catch (e) {
        throw e instanceof BackendError ? e : toBackendError(e as Error);
      }
    },
    async select<T>(table: string, options: Parameters<Backend['select']>[1] = {}) {
      try {
        let q = client.from(table).select(options.columns ?? '*');
        for (const [k, v] of Object.entries(options.eq ?? {})) q = q.eq(k, v);
        if (options.in) q = q.in(options.in[0], options.in[1]);
        if (options.order) q = q.order(options.order.column, { ascending: options.order.ascending ?? true });
        if (options.limit) q = q.limit(options.limit);
        const { data, error, status } = await q;
        if (error) throw toBackendError(error, status);
        return (data ?? []) as T[];
      } catch (e) {
        throw e instanceof BackendError ? e : toBackendError(e as Error);
      }
    },
    async insertSavedView(view) {
      const { error, status } = await client.from('saved_views').insert(view);
      if (error) throw toBackendError(error, status);
    },
    async updateSavedView(id, patch) {
      const { error, status } = await client.from('saved_views').update(patch).eq('id', id);
      if (error) throw toBackendError(error, status);
    },
    async deleteSavedView(id) {
      const { error, status } = await client.from('saved_views').delete().eq('id', id);
      if (error) throw toBackendError(error, status);
    },
  };
}
