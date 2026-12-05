/**
 * The small surface of Supabase the app uses. A real implementation wraps supabase-js,
 * the mock (vite --mode mock) is used for browser tests without a project.
 */
export type SessionInfo = {
  userId: string;
  email: string | null;
  expiresAt: number | null;
};

export type AuthEvent = 'INITIAL' | 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED';

export type AuthErrorLike = { message?: string; code?: string; status?: number };

export type Overview = {
  videos_present: number;
  undecided: number;
  marked_delete: number;
  pending_imports: number;
  last_import_at: string | null;
};

export interface Backend {
  readonly kind: 'supabase' | 'mock';
  getSession(): Promise<SessionInfo | null>;
  onAuthChange(callback: (event: AuthEvent, session: SessionInfo | null) => void): () => void;
  signIn(email: string, password: string): Promise<{ error: AuthErrorLike | null }>;
  signOut(scope: 'local' | 'global'): Promise<{ error: AuthErrorLike | null }>;
  getOverview(): Promise<Overview>;
}
