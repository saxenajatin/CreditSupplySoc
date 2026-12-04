import { randomUUID } from 'node:crypto';
import { MemoryQueueStore, SyncEngine, QueueInputError, backoffDelay, classify } from '../src';
import type { CollectionPayload, Transport, TransportResponse } from '../src';

const ACCOUNT = '5b0c3b1e-6f1a-4c1e-9a4e-2b9d6c1f0a11';
const display = { memberName: 'Ramesh Patel', accountNo: 'RD/0001' };
const payload = (over: Partial<CollectionPayload> = {}): CollectionPayload => ({
  clientTxnId: randomUUID(),
  accountType: 'RD',
  accountId: ACCOUNT,
  amount: '500',
  lateFee: '0',
  paymentMode: 'CASH',
  ...over,
});

/** A fake server: each call takes the next scripted answer ('offline' = no answer). */
function scripted(answers: (TransportResponse | 'offline' | ((p: CollectionPayload) => TransportResponse))[]) {
  const calls: { payload: CollectionPayload; key: string }[] = [];
  const transport: Transport = {
    async postCollection(p, key) {
      calls.push({ payload: p, key });
      const a = answers.shift();
      if (a === undefined) throw new Error('no scripted answer');
      if (a === 'offline') throw new TypeError('Network request failed');
      return typeof a === 'function' ? a(p) : a;
    },
  };
  return { transport, calls };
}
const posted = (p: CollectionPayload, extra: Record<string, unknown> = {}): TransportResponse => ({
  status: 201,
  body: { id: `col-${p.clientTxnId.slice(0, 8)}`, status: 'POSTED', receiptNo: 'HO/2026-27/AR0000001', duplicate: false, postedAt: '2026-12-03T10:00:00Z', ...extra },
});

function setup(answers: Parameters<typeof scripted>[0]) {
  let t = 1_000_000;
  const store = new MemoryQueueStore();
  const { transport, calls } = scripted(answers);
  const engine = new SyncEngine({ store, transport, now: () => t, random: () => 0.5, backoff: { baseMs: 1000, maxMs: 60_000 } });
  return { engine, store, calls, advance: (ms: number) => (t += ms), at: () => t };
}

describe('enqueue', () => {
  it('validates with the shared collection schema', async () => {
    const { engine } = setup([]);
    await expect(engine.enqueue(payload({ amount: '0' }), display)).rejects.toBeInstanceOf(QueueInputError);
    await expect(engine.enqueue(payload({ paymentMode: 'UPI' }), display)).rejects.toThrow(QueueInputError); // reference required
    await expect(engine.enqueue(payload({ signature: '<svg onload=x>' }), display)).rejects.toThrow(QueueInputError);
    const ok = await engine.enqueue(payload({ signature: 'M 10 10 L 20 20' }), display);
    expect(ok.status).toBe('PENDING');
  });

  it('refuses a client id already in the queue', async () => {
    const { engine } = setup([]);
    const p = payload();
    await engine.enqueue(p, display);
    await expect(engine.enqueue(p, display)).rejects.toThrow(QueueInputError);
  });
});

describe('sync', () => {
  it('offline: nothing is lost and nothing is shown as posted; back online, everything posts once, in order', async () => {
    const answers: Parameters<typeof scripted>[0] = ['offline'];
    const { engine, calls } = setup(answers);
    const a = await engine.enqueue(payload({ amount: '100' }), display);
    const b = await engine.enqueue(payload({ amount: '200' }), display);

    const off = await engine.sync();
    expect(off).toMatchObject({ offline: true, synced: 0, deferred: 2 });
    expect((await engine.counts()).pending).toBe(2);
    expect((await engine.list()).every((i) => i.result === null)).toBe(true);

    answers.push(posted, posted);
    const on = await engine.sync({ force: true });
    expect(on).toMatchObject({ offline: false, synced: 2 });
    expect(calls.map((c) => c.payload.amount)).toEqual(['100', '100', '200']);
    // The idempotency key is always the client id.
    expect(calls.every((c) => c.key === c.payload.clientTxnId)).toBe(true);
    expect((await engine.counts()).synced).toBe(2);
    expect(new Set(calls.map((c) => c.key))).toEqual(new Set([a.id, b.id]));
  });

  it('a lost answer is retried with the same id and body; the server answer (duplicate) acknowledges it once', async () => {
    const answers: Parameters<typeof scripted>[0] = ['offline'];
    const { engine, calls } = setup(answers);
    const a = await engine.enqueue(payload(), display);
    await engine.sync();
    answers.push((p) => posted(p, { duplicate: true }));
    await engine.sync({ force: true });
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[0].payload)).toBe(JSON.stringify(calls[1].payload));
    const [item] = await engine.list();
    expect(item).toMatchObject({ id: a.id, status: 'SYNCED', result: { duplicate: true, status: 'POSTED' } });
  });

  it('a digital payment is acknowledged as pending verification, never as posted', async () => {
    const { engine } = setup([() => ({ status: 201, body: { id: 'x', status: 'PENDING_VERIFICATION', receiptNo: null, duplicate: false } })]);
    await engine.enqueue(payload({ paymentMode: 'UPI', paymentRef: 'UTR123' }), display);
    await engine.sync();
    const [item] = await engine.list();
    expect(item.result).toMatchObject({ status: 'PENDING_VERIFICATION', receiptNo: null });
    expect(await engine.counts()).toMatchObject({ synced: 1, awaitingVerification: 1 });
  });

  it('a refusal marks only that item FAILED; later items still go', async () => {
    const { engine } = setup([
      { status: 422, body: { code: 'AGENT_CASH_LIMIT_EXCEEDED', params: { limit: '5000.00', held: '4900.00' } } },
      posted,
    ]);
    const a = await engine.enqueue(payload({ amount: '1000' }), display);
    await engine.enqueue(payload({ amount: '50' }), display);
    const s = await engine.sync();
    expect(s).toMatchObject({ failed: 1, synced: 1 });
    const failed = (await engine.list()).find((i) => i.id === a.id)!;
    expect(failed.status).toBe('FAILED');
    expect(failed.lastError).toEqual({ kind: 'REJECTED', httpStatus: 422, code: 'AGENT_CASH_LIMIT_EXCEEDED', params: { limit: '5000.00', held: '4900.00' }, details: undefined });
  });

  it('server trouble (5xx, 429, in-progress) defers with exponential backoff and stops the run', async () => {
    const { engine, advance, calls } = setup([{ status: 503, body: {} }, { status: 409, body: { code: 'IDEMPOTENCY_IN_PROGRESS' } }]);
    await engine.enqueue(payload(), display);
    await engine.enqueue(payload(), display);
    expect(await engine.sync()).toMatchObject({ deferred: 2, attempted: 1 });
    const [first] = (await engine.list()).reverse();
    expect(first.status).toBe('PENDING');
    // attempt 1 → base delay 1000 ms × jitter 0.75
    expect(first.nextAttemptAt - first.updatedAt).toBe(750);
    // Not yet due: nothing is sent.
    expect(await engine.sync()).toMatchObject({ attempted: 0 });
    advance(750);
    await engine.sync();
    const again = (await engine.list()).reverse()[0];
    expect(again.attempts).toBe(2);
    expect(again.nextAttemptAt - again.updatedAt).toBe(1500);
    expect(calls).toHaveLength(2);
  });

  it('401 stops the run without failing anything or spending an attempt', async () => {
    const answers: Parameters<typeof scripted>[0] = [{ status: 401, body: { code: 'UNAUTHENTICATED' } }];
    const { engine } = setup(answers);
    await engine.enqueue(payload(), display);
    expect(await engine.sync()).toMatchObject({ authRequired: true, failed: 0 });
    const [item] = await engine.list();
    expect(item).toMatchObject({ status: 'PENDING', attempts: 0 });
    answers.push(posted);
    expect(await engine.sync()).toMatchObject({ synced: 1 });
  });

  it('a 2xx that is not an acknowledgment (captive portal page) is not treated as posted', async () => {
    const { engine } = setup([{ status: 200, body: '<html>Login to Wi-Fi</html>' }]);
    await engine.enqueue(payload(), display);
    await engine.sync();
    const [item] = await engine.list();
    expect(item.status).toBe('PENDING');
    expect(item.lastError?.code).toBe('UNEXPECTED_RESPONSE');
  });

  it('concurrent sync calls share one run (no double sending)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls: string[] = [];
    const store = new MemoryQueueStore();
    const engine = new SyncEngine({
      store,
      transport: { async postCollection(p) { calls.push(p.clientTxnId); await gate; return posted(p); } },
    });
    await engine.enqueue(payload(), display);
    const r1 = engine.sync();
    const r2 = engine.sync({ force: true });
    expect(engine.isSyncing).toBe(true);
    release();
    expect(await r1).toBe(await r2);
    expect(calls).toHaveLength(1);
  });

  it('recover() returns items caught mid-request to PENDING', async () => {
    const { engine, store } = setup([]);
    const a = await engine.enqueue(payload(), display);
    await store.put({ ...(await store.get(a.id))!, status: 'SYNCING' });
    expect(await engine.recover()).toBe(1);
    expect((await store.get(a.id))!.status).toBe('PENDING');
  });
});

describe('agent actions on refused items', () => {
  async function refused() {
    const answers: Parameters<typeof scripted>[0] = [{ status: 422, body: { code: 'AGENT_ACCOUNT_NOT_ALLOCATED' } }];
    const ctx = setup(answers);
    const a = await ctx.engine.enqueue(payload(), display);
    await ctx.engine.sync();
    return { ...ctx, a, answers };
  }

  it('retry sends it again unchanged', async () => {
    const { engine, a, answers, calls } = await refused();
    await engine.retry(a.id);
    answers.push(posted);
    await engine.sync();
    expect(calls[1].key).toBe(a.id);
    expect((await engine.list())[0].status).toBe('SYNCED');
  });

  it('replace creates a corrected item with a new id and removes the refused one', async () => {
    const { engine, a } = await refused();
    await expect(engine.replace(a.id, { ...a.payload })).rejects.toThrow(QueueInputError); // same id refused
    const fixed = await engine.replace(a.id, { ...a.payload, clientTxnId: randomUUID(), amount: '450' });
    const items = await engine.list();
    expect(items.map((i) => i.id)).toEqual([fixed.id]);
    expect(items[0]).toMatchObject({ replaces: a.id, status: 'PENDING' });
  });

  it('only refused items can be discarded', async () => {
    const { engine, a } = await refused();
    await engine.discard(a.id);
    expect(await engine.list()).toEqual([]);
    const b = await engine.enqueue(payload(), display);
    await expect(engine.discard(b.id)).rejects.toThrow(QueueInputError);
  });

  it('prune removes old acknowledged items only', async () => {
    const { engine, advance } = setup([posted]);
    await engine.enqueue(payload(), display);
    const keep = await engine.enqueue(payload(), display);
    await engine.sync(); // first posted; then the scripted answers run out → second stays pending (offline)
    advance(8 * 86_400_000);
    expect(await engine.prune(7 * 86_400_000)).toBe(1);
    expect((await engine.list()).map((i) => i.id)).toEqual([keep.id]);
  });
});

describe('helpers', () => {
  it('backoff grows exponentially and is capped', () => {
    const o = { baseMs: 1000, maxMs: 8000 };
    expect([1, 2, 3, 4, 5, 9].map((n) => backoffDelay(n, () => 0.999999, o))).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
    expect(backoffDelay(1, () => 0, o)).toBe(500);
  });

  it('classifies answers', () => {
    expect(classify({ status: 400, body: { code: 'VALIDATION_FAILED', details: [{ field: 'amount', code: 'validation:amount' }] } })).toMatchObject({ ok: false, error: { kind: 'REJECTED', details: [{ field: 'amount' }] } });
    expect(classify({ status: 502, body: null })).toMatchObject({ ok: false, error: { kind: 'SERVER' } });
    expect(classify({ status: 429, body: {} })).toMatchObject({ ok: false, error: { kind: 'SERVER' } });
    expect(classify({ status: 422, body: { code: 'IDEMPOTENCY_KEY_MISMATCH' } })).toMatchObject({ ok: false, error: { kind: 'REJECTED' } });
  });
});
