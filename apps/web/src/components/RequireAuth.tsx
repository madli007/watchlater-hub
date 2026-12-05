import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { Spinner } from './ui';

/** Nothing below this renders (and no data query runs) without a session. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') {
    return (
      <div className="flex min-h-full items-center justify-center">
        <Spinner label="Preverjanje seje …" />
      </div>
    );
  }
  if (status === 'signedOut') {
    const next = location.pathname + location.search;
    return <Navigate to={`/prijava?next=${encodeURIComponent(next)}`} replace />;
  }
  return children;
}
