import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/auth/AuthProvider';

export function useOverview() {
  const { backend, session, status } = useAuth();
  return useQuery({
    queryKey: ['overview', session?.userId],
    queryFn: () => backend.getOverview(),
    enabled: status === 'signedIn',
  });
}
