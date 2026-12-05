import type { AuthEvent, Backend, SessionInfo } from './backend';

/**
 * In-memory stand-in for Supabase, only bundled in `vite --mode mock`.
 * Test account: username `test`, password `pravilno-geslo-123`.
 * `window.__wlhMock.expireSession()` simulates an expired session.
 */
const STORAGE_KEY = 'wlh-mock-session';
const USERS: Record<string, { id: string; password: string }> = {
  'test@watchlater.invalid': { id: '11111111-1111-4111-8111-111111111111', password: 'pravilno-geslo-123' },
};

declare global {
  interface Window {
    __wlhMock?: { expireSession(): void; signOutEverywhereCalls: number };
  }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  const state = { signOutEverywhereCalls: 0 };

  window.__wlhMock = {
    expireSession() {
      localStorage.removeItem(STORAGE_KEY);
      emit('SIGNED_OUT', null);
    },
    get signOutEverywhereCalls() {
      return state.signOutEverywhereCalls;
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
    async getOverview() {
      await delay(150);
      if (!read()) throw Object.assign(new Error('JWT expired'), { status: 401 });
      return { videos_present: 0, undecided: 0, marked_delete: 0, pending_imports: 0, last_import_at: null };
    },
  };
}
