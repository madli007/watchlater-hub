// Checks our cleanup file and report parser against the real userscript 0.9.0
// (read-only checkout of the old toolbox repo). Skipped when the file is not there (CI).
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildReconciliationPreview, buildScriptCleanupFile, parseReconciliationReport } from './cleanup';
import { fakeVideoId } from './fake';
import type { VideoRow } from './video';

const SCRIPT = process.env.WLH_USERSCRIPT ?? 'D:/Git/youtube-watchlater-toolbox/youtube-watchlater-toolbox.user.js';

type ScriptApi = {
  parsePreviewPayload(payload: unknown): Record<string, unknown>;
  setPreview(state: Record<string, unknown>): void;
  isExplicitDeleteTarget(id: string): boolean;
  isProtectedVideoId(id: string): boolean;
  getExecutionMode(): string;
  buildReconciliationReport(run: unknown, current: unknown[]): unknown;
};

function loadScript(): ScriptApi {
  let source = readFileSync(SCRIPT, 'utf8');
  expect(source).toMatch(/^\/\/ @version\s+0\.9\.0$/m);
  const init = source.lastIndexOf('  if (document.readyState');
  expect(init).toBeGreaterThan(0);
  source =
    source.slice(0, init) +
    '  globalThis.testApi = { parsePreviewPayload, setPreview: (s) => Object.assign(previewState, s), isExplicitDeleteTarget, isProtectedVideoId, getExecutionMode, buildReconciliationReport };\n})();\n';
  const sandbox: { window: unknown; testApi?: ScriptApi } = { window: { localStorage: { getItem: () => null } } };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.testApi!;
}

const id = (n: number) => fakeVideoId(n);
const row = (n: number, p: Partial<VideoRow>): VideoRow =>
  ({
    video_id: id(n),
    title: `Video ${n}`,
    channel_name: 'Kanal',
    present: true,
    decision: 'undecided',
    protected: false,
    tags: [],
    note: '',
    version: 1,
    ...p,
  }) as VideoRow;

describe.skipIf(!existsSync(SCRIPT))('userscript 0.9.0 compatibility', () => {
  const videos = [
    row(1, { decision: 'delete' }),
    row(2, { decision: 'delete' }),
    row(3, { decision: 'keep' }),
    row(4, { decision: 'maybe' }),
    row(5, { decision: 'undecided', protected: true }),
    row(6, { decision: 'undecided' }),
    row(7, { decision: 'keep', present: false }),
  ];
  const run = { id: 'a1b2c3d4-0000-4000-8000-000000000000', video_ids: [id(1), id(2)] };
  const file = buildScriptCleanupFile(run, videos, '2026-12-05T10:00:00.000Z');

  it('accepts our cleanup file in scoped mode: only plan targets are deleted, keep/maybe/protected are protected', () => {
    const api = loadScript();
    const parsed = api.parsePreviewPayload(JSON.parse(JSON.stringify(file)));
    expect(parsed.mode).toBe('scoped');
    api.setPreview(parsed);
    expect(api.getExecutionMode()).toBe('delete-explicit');
    expect(api.isExplicitDeleteTarget(id(1))).toBe(true);
    expect(api.isExplicitDeleteTarget(id(2))).toBe(true);
    for (const n of [3, 4, 5, 6, 7]) expect(api.isExplicitDeleteTarget(id(n))).toBe(false);
    for (const n of [3, 4, 5]) expect(api.isProtectedVideoId(id(n))).toBe(true);
    // Undecided, unprotected videos are neither deleted nor listed.
    expect(api.isProtectedVideoId(id(6))).toBe(false);
  });

  it('reads the script reconciliation report back', () => {
    const api = loadScript();
    const scriptRun = {
      runId: 'run-1',
      mode: 'delete-explicit',
      status: 'completed',
      startedAt: '2026-12-05T10:05:00.000Z',
      finishedAt: '2026-12-05T10:06:00.000Z',
      planExportedAt: file.exportedAt,
      targetVideoIds: [id(1), id(2)],
      targets: [{ videoId: id(1) }, { videoId: id(2) }],
      protectedVideoIds: [id(3), id(4), id(5)],
      protectedVideos: [{ videoId: id(3) }, { videoId: id(4) }, { videoId: id(5) }],
      successes: [{ videoId: id(1) }, { videoId: id(2) }],
      failures: [],
      skipped: [],
    };
    // After reload: 2 is still there (YouTube did not remove it), protected 5 disappeared.
    const current = [{ videoId: id(2) }, { videoId: id(3) }, { videoId: id(4) }, { videoId: id(6) }];
    const report = JSON.parse(JSON.stringify(api.buildReconciliationReport(scriptRun, current)));
    const parsed = parseReconciliationReport(report);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const preview = buildReconciliationPreview(parsed.data, run.video_ids);
    expect(preview.confirmedRemoved).toEqual([id(1)]);
    expect(preview.stillPresent).toEqual([id(2)]);
    expect(preview.protectedMissing).toEqual([id(5)]);
    expect(preview.notInPlan).toEqual([]);
  });
});
