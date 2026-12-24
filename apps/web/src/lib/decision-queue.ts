import { applyPatch, type DecisionPatch, type UserState, type VideoRow } from '@wlh/domain';
import { applyDecisions, undoAction, type ApplyResult, type ServerUserState, type UndoResult } from './api';
import { BackendError, type Backend } from './backend';

/**
 * In-memory queue of decisions that are shown immediately (optimistic) and saved in the background.
 * - Every command has a request id: a retry after a lost response is not applied twice (server checks).
 * - A lost connection keeps commands queued and retries with backoff; nothing is dropped silently.
 * - Version conflicts (another device changed the video) are not overwritten: they become `conflicts`
 *   and the user chooses.
 */
export type Change = { video_id: string; expected_version: number; patch: DecisionPatch };

type ApplyCommand = {
  kind: 'apply';
  id: string;
  label: string;
  changes: Change[];
  /** State before this command, for undo of a command that is still local. */
  before: Map<string, UserState>;
};
type UndoCommand = {
  kind: 'undo';
  id: string;
  label: string;
  target: string;
  /** State to show until the server answers. */
  restore: Map<string, UserState>;
};
export type Command = ApplyCommand | UndoCommand;

export type Conflict = {
  id: string;
  label: string;
  video_id: string;
  mine: DecisionPatch;
  server: ServerUserState | null;
};

/** Finished actions of this session (for `z` and the toast). */
export type DoneAction = { id: string; label: string; count: number; undone: boolean; before: Map<string, UserState> };

export type QueueSnapshot = {
  pending: readonly Command[];
  conflicts: readonly Conflict[];
  /** Number of videos with unsaved changes. */
  unsavedVideos: number;
  status: 'idle' | 'saving' | 'offline' | 'auth';
  version: number;
};

export type QueueEvents = {
  applied(cmd: ApplyCommand, result: ApplyResult): void;
  undone(cmd: UndoCommand, result: UndoResult): void;
  failed(cmd: Command, error: unknown): void;
};

type RowsAccess = {
  getRow(videoId: string): VideoRow | undefined;
  updateRows(update: Map<string, Partial<VideoRow>>): void;
  invalidate(): void;
};

const userState = (v: UserState): UserState => ({ decision: v.decision, protected: v.protected, tags: v.tags, note: v.note, decision_source: v.decision_source ?? null });

export class DecisionQueue {
  private pending: Command[] = [];
  private conflicts: Conflict[] = [];
  private done: DoneAction[] = [];
  private status: QueueSnapshot['status'] = 'idle';
  private version = 0;
  private snapshot: QueueSnapshot;
  private listeners = new Set<() => void>();
  private running = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private backoff = 1000;
  private backend: Backend;
  private rows: RowsAccess;
  private events: Partial<QueueEvents>;

  constructor(backend: Backend, rows: RowsAccess, events: Partial<QueueEvents> = {}) {
    this.backend = backend;
    this.rows = rows;
    this.events = events;
    this.snapshot = this.makeSnapshot();
  }

  /** Takes over the backend, cache access and events of a fresh queue (after the provider remounts). */
  adopt(other: DecisionQueue) {
    this.backend = other.backend;
    this.rows = other.rows;
    this.events = other.events;
  }

  // -- store protocol -------------------------------------------------------
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getSnapshot = () => this.snapshot;

  private makeSnapshot(): QueueSnapshot {
    const ids = new Set<string>();
    for (const c of this.pending) {
      if (c.kind === 'apply') c.changes.forEach((ch) => ids.add(ch.video_id));
      else c.restore.forEach((_, id) => ids.add(id));
    }
    for (const c of this.conflicts) ids.add(c.video_id);
    return { pending: [...this.pending], conflicts: [...this.conflicts], unsavedVideos: ids.size, status: this.status, version: this.version };
  }

  private emit() {
    this.version++;
    this.snapshot = this.makeSnapshot();
    this.listeners.forEach((l) => l());
  }

  // -- overlay --------------------------------------------------------------
  /** Server rows with every unsaved change applied on top, in order. */
  overlay(rows: readonly VideoRow[]): VideoRow[] {
    if (!this.pending.length && !this.conflicts.length) return rows as VideoRow[];
    const patches = new Map<string, ((v: VideoRow) => VideoRow)[]>();
    const add = (id: string, fn: (v: VideoRow) => VideoRow) => {
      const list = patches.get(id);
      if (list) list.push(fn);
      else patches.set(id, [fn]);
    };
    for (const c of this.conflicts) add(c.video_id, (v) => applyPatch(v, c.mine));
    for (const c of this.pending) {
      if (c.kind === 'apply') for (const ch of c.changes) add(ch.video_id, (v) => applyPatch(v, ch.patch));
      else c.restore.forEach((s, id) => add(id, (v) => ({ ...v, ...s })));
    }
    return rows.map((v) => {
      const list = patches.get(v.video_id);
      return list ? list.reduce((acc, fn) => fn(acc), v) : v;
    });
  }

  /** Current (overlaid) state of one video. */
  private currentState(videoId: string): UserState | null {
    const row = this.rows.getRow(videoId);
    if (!row) return null;
    return userState(this.overlay([row])[0]!);
  }

  // -- commands -------------------------------------------------------------
  /** Queues a decision for the given videos and returns the command id (for undo). */
  apply(label: string, videoIds: readonly string[], patch: DecisionPatch | ((v: VideoRow) => DecisionPatch)): string | null {
    const changes: Change[] = [];
    const before = new Map<string, UserState>();
    for (const id of videoIds) {
      const row = this.rows.getRow(id);
      if (!row) continue;
      const current = this.overlay([row])[0]!;
      before.set(id, userState(current));
      changes.push({ video_id: id, expected_version: row.version, patch: typeof patch === 'function' ? patch(current) : patch });
    }
    if (!changes.length) return null;
    const cmd: ApplyCommand = { kind: 'apply', id: crypto.randomUUID(), label, changes, before };
    this.pending.push(cmd);
    this.done.push({ id: cmd.id, label, count: changes.length, undone: false, before });
    this.emit();
    this.kick();
    return cmd.id;
  }

  /** Undoes a command of this session (or any action id from the history page). */
  undo(actionId: string, labelHint?: string): 'local' | 'queued' | 'unknown' {
    const idx = this.pending.findIndex((c) => c.id === actionId && c.kind === 'apply');
    const doneEntry = this.done.find((d) => d.id === actionId);
    // Not sent yet: just drop it.
    if (idx >= 0 && !(idx === 0 && this.running)) {
      this.pending.splice(idx, 1);
      if (doneEntry) doneEntry.undone = true;
      this.emit();
      return 'local';
    }
    const restore = new Map<string, UserState>();
    doneEntry?.before.forEach((s, id) => restore.set(id, s));
    const cmd: UndoCommand = {
      kind: 'undo',
      id: crypto.randomUUID(),
      label: `Razveljavljeno: ${labelHint ?? doneEntry?.label ?? 'dejanje'}`,
      target: actionId,
      restore,
    };
    if (doneEntry) doneEntry.undone = true;
    this.pending.push(cmd);
    this.emit();
    this.kick();
    return doneEntry ? 'queued' : 'unknown';
  }

  /** Last action of this session that can still be undone (key `z`). */
  lastUndoable(): DoneAction | null {
    for (let i = this.done.length - 1; i >= 0; i--) if (!this.done[i]!.undone) return this.done[i]!;
    return null;
  }

  /** Conflicts: re-send my change on top of the server version. */
  resolveWithMine(conflictIds?: readonly string[]) {
    const chosen = this.conflicts.filter((c) => !conflictIds || conflictIds.includes(c.video_id));
    this.conflicts = this.conflicts.filter((c) => !chosen.includes(c));
    const changes = chosen.filter((c) => c.server).map((c) => ({ video_id: c.video_id, expected_version: c.server!.version, patch: c.mine }));
    if (changes.length) {
      const before = new Map(chosen.filter((c) => c.server).map((c) => [c.video_id, userState(c.server!)]));
      const cmd: ApplyCommand = { kind: 'apply', id: crypto.randomUUID(), label: `Spor rešen (moje): ${changes.length}`, changes, before };
      this.pending.push(cmd);
      this.done.push({ id: cmd.id, label: cmd.label, count: changes.length, undone: false, before });
    }
    this.emit();
    this.kick();
  }

  /** Conflicts: keep what the other device saved (the cache already holds the server state). */
  resolveWithServer(conflictIds?: readonly string[]) {
    this.conflicts = this.conflicts.filter((c) => conflictIds && !conflictIds.includes(c.video_id));
    this.emit();
  }

  /** Called when the connection or the session comes back. */
  resume() {
    if (this.status === 'offline' || this.status === 'auth') this.status = 'idle';
    this.backoff = 1000;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.emit();
    this.kick();
  }

  // -- sending --------------------------------------------------------------
  private kick() {
    if (this.running || this.retryTimer || this.status === 'auth') return;
    void this.run();
  }

  private async run() {
    this.running = true;
    try {
      while (this.pending.length) {
        const cmd = this.pending[0]!;
        this.status = 'saving';
        this.emit();
        try {
          if (cmd.kind === 'apply') await this.sendApply(cmd);
          else await this.sendUndo(cmd);
          this.pending.shift();
          this.backoff = 1000;
          this.status = 'idle';
          this.emit();
        } catch (e) {
          if (e instanceof BackendError && e.kind === 'network') {
            this.status = 'offline';
            this.emit();
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null;
              this.kick();
            }, this.backoff);
            this.backoff = Math.min(this.backoff * 2, 30_000);
            return;
          }
          if (e instanceof BackendError && e.kind === 'auth') {
            this.status = 'auth';
            this.emit();
            return;
          }
          // Rejected by the server: drop the command (its optimistic state disappears) and report.
          this.pending.shift();
          const d = this.done.find((x) => x.id === cmd.id);
          if (d) d.undone = true;
          this.status = 'idle';
          this.emit();
          this.events.failed?.(cmd, e);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async sendApply(cmd: ApplyCommand) {
    const result = await applyDecisions(this.backend, cmd.id, cmd.label, cmd.changes);
    const byId = new Map(cmd.changes.map((c) => [c.video_id, c]));
    const updates = new Map<string, Partial<VideoRow>>();
    for (const a of result.applied) {
      const row = this.rows.getRow(a.video_id);
      const change = byId.get(a.video_id);
      if (!row || !change) continue;
      updates.set(a.video_id, { ...userState(applyPatch(row, change.patch)), version: a.version });
      this.rebase(a.video_id, change.expected_version, a.version, cmd);
    }
    for (const c of result.conflicts) {
      const change = byId.get(c.video_id)!;
      if (c.server) updates.set(c.video_id, { ...userState(c.server), version: c.server.version });
      this.conflicts.push({ id: cmd.id, label: cmd.label, video_id: c.video_id, mine: change.patch, server: c.server });
    }
    // Patches are idempotent, so the overlay may still apply this command until run() removes it.
    this.rows.updateRows(updates);
    this.events.applied?.(cmd, result);
  }

  private async sendUndo(cmd: UndoCommand) {
    const result = await undoAction(this.backend, cmd.id, cmd.target);
    const updates = new Map<string, Partial<VideoRow>>();
    let unknown = false;
    for (const r of result.restored) {
      const state = cmd.restore.get(r.video_id);
      const row = this.rows.getRow(r.video_id);
      if (row) this.rebase(r.video_id, row.version, r.version, cmd);
      if (state) updates.set(r.video_id, { ...state, version: r.version });
      else unknown = true;
    }
    for (const s of result.skipped) {
      if (s.server) updates.set(s.video_id, { ...userState(s.server), version: s.server.version });
    }
    this.rows.updateRows(updates);
    // Once per command: every call refetches the whole list.
    if (unknown) this.rows.invalidate();
    this.events.undone?.(cmd, result);
  }

  /** Later queued commands for the same video were based on the version this command replaced. */
  private rebase(videoId: string, oldVersion: number, newVersion: number, except: Command) {
    for (const c of this.pending) {
      if (c === except || c.kind !== 'apply') continue;
      for (const ch of c.changes) if (ch.video_id === videoId && ch.expected_version === oldVersion) ch.expected_version = newVersion;
    }
  }

  /** For tests / debugging. */
  get currentStateOf() {
    return (id: string) => this.currentState(id);
  }
}
