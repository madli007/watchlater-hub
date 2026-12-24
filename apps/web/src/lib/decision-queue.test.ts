import { describe, expect, it, vi } from 'vitest';
import type { Backend } from './backend';
import { DecisionQueue } from './decision-queue';

describe('DecisionQueue', () => {
  it('refetches the list once when undoing an action it did not make', async () => {
    const restored = Array.from({ length: 500 }, (_, i) => ({ video_id: `v${i}`, version: 2 }));
    const rpc = vi.fn(async () => ({ status: 'undone', restored, skipped: [] }));
    const invalidate = vi.fn();
    const undone = vi.fn();
    const queue = new DecisionQueue(
      { rpc } as unknown as Backend,
      { getRow: () => undefined, updateRows: () => {}, invalidate },
      { applied: () => {}, undone, failed: (_cmd, e) => { throw e; } },
    );
    expect(queue.undo('a1')).toBe('unknown');
    await vi.waitFor(() => expect(undone).toHaveBeenCalledOnce());
    expect(rpc).toHaveBeenCalledOnce();
    expect(invalidate).toHaveBeenCalledOnce();
  });
});
