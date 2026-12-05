import { describe, expect, it } from 'vitest';
import { createHub, HubError, type Transport } from '../src/hub';

type Req = Parameters<Transport>[0];

function hubWith(responses: ((req: Req) => { status: number; text: string } | Error)[]) {
  const calls: Req[] = [];
  const waits: number[] = [];
  let i = 0;
  const transport: Transport = async (req) => {
    calls.push(req);
    const r = responses[Math.min(i++, responses.length - 1)]!(req);
    if (r instanceof Error) throw r;
    return r;
  };
  let n = 0;
  const hub = createHub({ baseUrl: 'https://example.supabase.co/', token: 'wlh_test', transport, wait: async (ms) => void waits.push(ms), newId: () => `id-${++n}` });
  return { hub, calls, waits };
}

const ok = (body: unknown) => () => ({ status: 200, text: JSON.stringify(body) });

describe('odjemalec huba', () => {
  it('pošlje izvoz v kosih: begin → chunk × n → finish, z žetonom v glavi', async () => {
    const { hub, calls } = hubWith([ok({ import_id: 'imp-1' }), ok({ staged: 2000 }), ok({ staged: 500 }), ok({ ready: true })]);
    const videos = Array.from({ length: 2500 }, (_, i) => ({ videoId: `v${String(i).padStart(10, '0')}`, position: i, title: 't' }));
    const progress: number[] = [];
    const id = await hub.sendExport({ schemaVersion: 2, exportedAt: '2026-12-05T10:00:00.000Z', videos } as never, [], (s) => progress.push(s));
    expect(id).toBe('imp-1');
    expect(calls.map((c) => JSON.parse(c.body!).action)).toEqual(['begin', 'chunk', 'chunk', 'finish']);
    expect(calls[0]!.url).toBe('https://example.supabase.co/functions/v1/ingest');
    expect(calls[0]!.headers['x-wlh-token']).toBe('wlh_test');
    expect(JSON.parse(calls[0]!.body!).meta.itemCount).toBe(2500);
    expect(JSON.parse(calls[2]!.body!).chunk).toBe(1);
    expect(progress).toEqual([0, 2000, 2500]);
  });

  it('omrežna napaka in 503 se ponovita, 401 ne', async () => {
    const { hub, calls, waits } = hubWith([() => new Error('offline'), () => ({ status: 503, text: '' }), ok({ plan: null })]);
    expect(await hub.getPlan()).toBeNull();
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);

    const denied = hubWith([() => ({ status: 401, text: '{"error":"invalid token"}' })]);
    const err = await denied.hub.getPlan().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).status).toBe(401);
    expect((err as HubError).message).toMatch(/preklican/);
    expect(denied.calls).toHaveLength(1);
  });

  it('429 počaka dlje; po petih poskusih odneha', async () => {
    const { hub, calls, waits } = hubWith([() => ({ status: 429, text: '' })]);
    await expect(hub.getPlan()).rejects.toThrow(/Preveč zahtev/);
    expect(calls).toHaveLength(5);
    expect(waits).toEqual([20_000, 20_000, 20_000, 20_000]);
  });

  it('poročilo gre z requestId in planId', async () => {
    const { hub, calls } = hubWith([ok({ received: true, replayed: false })]);
    await hub.sendReport('plan-1', { mode: 'delete-reconciliation-report' }, 'req-1');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toMatch(/\/cleanup-plan$/);
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ requestId: 'req-1', planId: 'plan-1' });
  });
});
