import { useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { describeAuthError, usernameToEmail } from '@wlh/domain';
import type { Backend, SessionInfo } from '@/lib/backend';

type Status = 'loading' | 'signedOut' | 'signedIn';

type AuthContextValue = {
  status: Status;
  session: SessionInfo | null;
  /** true when the last sign-out happened without the user asking (expired / revoked session). */
  expired: boolean;
  backend: Backend;
  signIn(username: string, password: string): Promise<string | null>;
  signOut(scope?: 'local' | 'global'): Promise<string | null>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ backend, children }: { backend: Backend; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [expired, setExpired] = useState(false);
  const signingOut = useRef(false);

  useEffect(() => {
    let active = true;
    backend.getSession().then((s) => {
      if (!active) return;
      setSession(s);
      setStatus(s ? 'signedIn' : 'signedOut');
    });
    const unsubscribe = backend.onAuthChange((event, s) => {
      if (event === 'SIGNED_OUT') {
        queryClient.clear();
        setSession(null);
        setStatus('signedOut');
        setExpired(!signingOut.current);
        signingOut.current = false;
        return;
      }
      if (s) {
        setSession(s);
        setStatus('signedIn');
        setExpired(false);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [backend, queryClient]);

  const signIn = useCallback(
    async (username: string, password: string) => {
      const mapped = usernameToEmail(username);
      if (!mapped.ok) return mapped.error;
      if (!password) return 'Vpiši geslo.';
      const { error } = await backend.signIn(mapped.email, password);
      return error ? describeAuthError(error) : null;
    },
    [backend],
  );

  const signOut = useCallback(
    async (scope: 'local' | 'global' = 'local') => {
      signingOut.current = true;
      const { error } = await backend.signOut(scope);
      if (error) {
        signingOut.current = false;
        return 'Odjava ni uspela. Poskusi znova.';
      }
      return null;
    },
    [backend],
  );

  const value = useMemo(
    () => ({ status, session, expired, backend, signIn, signOut }),
    [status, session, expired, backend, signIn, signOut],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const ctx = use(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
