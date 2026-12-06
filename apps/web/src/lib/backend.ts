/**
 * The small surface of Supabase the app uses. A real implementation wraps supabase-js,
 * the mock (vite --mode mock) runs the same SQL migrations in PGlite in the browser.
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
  latest_import_id: string | null;
  latest_import_exported_at: string | null;
  latest_import_fingerprint: string | null;
  new_undecided: number;
  /** A finished userscript export waiting for review (at most one). */
  script_import: { id: string; exported_at: string | null; item_count: number; ready_at: string; script_version: string | null } | null;
  /** Cleanup runs with a script report that is not yet confirmed. */
  script_reports: number;
  active_tokens: number;
};

/** Tables the client may read (RLS limits rows to the owner). */
export type ReadableTable = 'imports' | 'import_changes' | 'saved_views' | 'action_log' | 'cleanup_runs' | 'reconciliations' | 'group_overrides';

export type SelectOptions = {
  columns?: string;
  eq?: Record<string, string | number | boolean>;
  in?: [column: string, values: string[]];
  order?: { column: string; ascending?: boolean };
  limit?: number;
};

export type SavedViewWrite = { name?: string; filters?: unknown; is_default?: boolean };

/**
 * Error kinds the UI reacts to differently:
 * network → keep in the queue and retry; auth → session expired; bad_request / server → show and drop.
 */
export type BackendErrorKind = 'network' | 'auth' | 'bad_request' | 'server';

export class BackendError extends Error {
  readonly kind: BackendErrorKind;
  readonly code: string | undefined;
  constructor(kind: BackendErrorKind, message: string, code?: string) {
    super(message);
    this.name = 'BackendError';
    this.kind = kind;
    this.code = code;
  }
}

export function isNetworkError(e: unknown): boolean {
  return e instanceof BackendError && e.kind === 'network';
}

export interface Backend {
  readonly kind: 'supabase' | 'mock';
  getSession(): Promise<SessionInfo | null>;
  onAuthChange(callback: (event: AuthEvent, session: SessionInfo | null) => void): () => void;
  signIn(email: string, password: string): Promise<{ error: AuthErrorLike | null }>;
  signOut(scope: 'local' | 'global'): Promise<{ error: AuthErrorLike | null }>;
  /** Calls `public.<fn>` with named arguments. Throws BackendError. */
  rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T>;
  select<T>(table: ReadableTable, options?: SelectOptions): Promise<T[]>;
  insertSavedView(view: Required<Pick<SavedViewWrite, 'name' | 'filters'>> & SavedViewWrite): Promise<void>;
  updateSavedView(id: string, patch: SavedViewWrite): Promise<void>;
  deleteSavedView(id: string): Promise<void>;
}
