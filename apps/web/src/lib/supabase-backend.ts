import { createClient, type Session } from '@supabase/supabase-js';
import type { AuthEvent, Backend, Overview, SessionInfo } from './backend';

function toSessionInfo(session: Session | null): SessionInfo | null {
  if (!session) return null;
  return {
    userId: session.user.id,
    email: session.user.email ?? null,
    expiresAt: session.expires_at ?? null,
  };
}

const KNOWN_EVENTS = new Set<AuthEvent>(['SIGNED_IN', 'SIGNED_OUT', 'TOKEN_REFRESHED', 'USER_UPDATED']);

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
    async getOverview() {
      const { data, error } = await client.rpc('get_overview');
      if (error) throw error;
      return data as Overview;
    },
  };
}
