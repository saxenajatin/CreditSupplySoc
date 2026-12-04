import { agentCollectionSchema } from '@cssl/shared-validation';
import type {
  CollectionPayload,
  QueueCounts,
  QueueDisplay,
  QueueError,
  QueueItem,
  QueueStore,
  ServerResult,
  SyncSummary,
  Transport,
  TransportResponse,
} from './types';

export interface BackoffOptions {
  /** First retry delay in ms (default 5 s). */
  baseMs: number;
  /** Longest delay in ms (default 15 min). */
  maxMs: number;
}

export interface SyncEngineOptions {
  store: QueueStore;
  transport: Transport;
  now?: () => number;
  /** 0 ≤ x < 1; injected so tests are deterministic. */
  random?: () => number;
  backoff?: Partial<BackoffOptions>;
  /** Called after every change to the queue (refresh the UI). */
  onChange?: () => void;
}

export class QueueInputError extends Error {
  constructor(public readonly issues: { path: string; message: string }[]) {
    super('QUEUE_INPUT_INVALID');
  }
}

/** HTTP answers that mean "try again later" rather than "refused". */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
/** API codes that are temporary even though the status is 4xx. */
const RETRYABLE_CODES = new Set(['IDEMPOTENCY_IN_PROGRESS']);

/** Delay before attempt `attempts + 1`: exponential, capped, with jitter (50–100 %) so devices do not retry in step. */
export function backoffDelay(attempts: number, random: () => number, opts: BackoffOptions): number {
  const exp = Math.min(opts.maxMs, opts.baseMs * 2 ** Math.max(0, attempts - 1));
  return Math.round(exp * (0.5 + random() * 0.5));
}

/** How the engine treats one HTTP answer. */
export function classify(res: TransportResponse): { ok: true; result: ServerResult } | { ok: false; error: QueueError } {
  const body = (res.body ?? {}) as Record<string, unknown>;
  if (res.status >= 200 && res.status < 300) {
    const status = body.status as ServerResult['status'] | undefined;
    if (typeof body.id === 'string' && (status === 'POSTED' || status === 'PENDING_VERIFICATION' || status === 'REJECTED')) {
      return {
        ok: true,
        result: {
          collectionId: body.id,
          status,
          receiptNo: typeof body.receiptNo === 'string' ? body.receiptNo : null,
          duplicate: body.duplicate === true,
          postedAt: typeof body.postedAt === 'string' ? body.postedAt : null,
        },
      };
    }
    // A 2xx without the expected shape (proxy page, captive portal): not an acknowledgment.
    return { ok: false, error: { kind: 'SERVER', httpStatus: res.status, code: 'UNEXPECTED_RESPONSE' } };
  }
  const code = typeof body.code === 'string' ? body.code : undefined;
  const params = body.params && typeof body.params === 'object' ? (body.params as Record<string, unknown>) : undefined;
  const details = Array.isArray(body.details) ? (body.details as { field: string; code: string }[]) : undefined;
  if (res.status === 401) return { ok: false, error: { kind: 'AUTH', httpStatus: 401, code } };
  if (RETRYABLE_STATUS.has(res.status) || (code && RETRYABLE_CODES.has(code))) {
    return { ok: false, error: { kind: 'SERVER', httpStatus: res.status, code, params } };
  }
  return { ok: false, error: { kind: 'REJECTED', httpStatus: res.status, code, params, details } };
}

const byCreated = (a: QueueItem, b: QueueItem) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

/**
 * Offline-first queue for agent collections.
 *
 * - Every collection gets a client UUID on the device. It is the request's `clientTxnId` and its Idempotency-Key, so
 *   a request repeated after a lost answer never posts twice (the server returns the original collection).
 * - Items are sent one at a time, oldest first, so the server sees them in the order they were collected
 *   (the agent's cash limit depends on order).
 * - No answer (offline) or a temporary server error: the run stops and the item is retried with backoff.
 * - A refusal (business rule) marks the item FAILED for the agent to edit, retry or discard; later items still go.
 * - 401: the run stops until the agent signs in again; nothing is marked failed.
 * - An item is SYNCED only with the server's acknowledgment (collection id and status).
 */
export class SyncEngine {
  private readonly store: QueueStore;
  private readonly transport: Transport;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly backoff: BackoffOptions;
  private readonly onChange: () => void;
  private running: Promise<SyncSummary> | null = null;

  constructor(opts: SyncEngineOptions) {
    this.store = opts.store;
    this.transport = opts.transport;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.backoff = { baseMs: 5_000, maxMs: 15 * 60_000, ...opts.backoff };
    this.onChange = opts.onChange ?? (() => undefined);
  }

  /** Validate with the shared schema and queue. The caller generates `clientTxnId` (a v4 UUID). */
  async enqueue(payload: CollectionPayload, display: QueueDisplay, replaces?: string | null): Promise<QueueItem> {
    const parsed = agentCollectionSchema.safeParse(payload);
    if (!parsed.success) {
      throw new QueueInputError(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    const existing = await this.store.all();
    if (existing.some((i) => i.id === payload.clientTxnId)) throw new QueueInputError([{ path: 'clientTxnId', message: 'validation:duplicate' }]);
    // Strictly increasing creation time keeps the send order equal to the collection order, even within one ms.
    const t = Math.max(this.now(), ...existing.map((i) => i.createdAt + 1));
    const item: QueueItem = {
      id: payload.clientTxnId,
      payload: parsed.data as CollectionPayload,
      display,
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: this.now(),
      createdAt: t,
      updatedAt: this.now(),
      lastError: null,
      result: null,
      replaces: replaces ?? null,
    };
    await this.store.put(item);
    this.onChange();
    return item;
  }

  /** After an app restart: an item caught mid-request goes back to PENDING (safe, the server de-duplicates). */
  async recover(): Promise<number> {
    let n = 0;
    for (const item of await this.store.all()) {
      if (item.status === 'SYNCING') {
        await this.store.put({ ...item, status: 'PENDING', nextAttemptAt: this.now(), updatedAt: this.now() });
        n++;
      }
    }
    if (n) this.onChange();
    return n;
  }

  /**
   * Send due items. Concurrent calls share one run. `force` ignores the backoff schedule (the agent pressed
   * "Sync now" or the network just came back).
   */
  sync(opts: { force?: boolean } = {}): Promise<SyncSummary> {
    if (!this.running) {
      this.running = this.run(!!opts.force).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  get isSyncing(): boolean {
    return this.running !== null;
  }

  private async run(force: boolean): Promise<SyncSummary> {
    const summary: SyncSummary = { attempted: 0, synced: 0, failed: 0, deferred: 0, authRequired: false, offline: false };
    // Oldest first, and never past an older item that is still waiting for its retry time: order is preserved.
    const pending = (await this.store.all()).filter((i) => i.status === 'PENDING').sort(byCreated);
    const blockedAt = force ? -1 : pending.findIndex((i) => i.nextAttemptAt > this.now());
    const due = blockedAt < 0 ? pending : pending.slice(0, blockedAt);
    for (let k = 0; k < due.length; k++) {
      const item = due[k];
      const sending: QueueItem = { ...item, status: 'SYNCING', attempts: item.attempts + 1, updatedAt: this.now() };
      await this.store.put(sending);
      this.onChange();
      summary.attempted++;

      let res: TransportResponse;
      try {
        res = await this.transport.postCollection(item.payload, item.payload.clientTxnId);
      } catch {
        await this.defer(sending, { kind: 'NETWORK' });
        summary.offline = true;
        summary.deferred += due.length - k;
        break;
      }
      const c = classify(res);
      if (c.ok) {
        await this.store.put({ ...sending, status: 'SYNCED', result: c.result, lastError: null, updatedAt: this.now() });
        summary.synced++;
      } else if (c.error.kind === 'AUTH') {
        // Not the item's fault: give the attempt back and wait for a new sign-in.
        await this.store.put({ ...sending, status: 'PENDING', attempts: item.attempts, nextAttemptAt: this.now(), lastError: c.error, updatedAt: this.now() });
        summary.authRequired = true;
        summary.deferred += due.length - k;
        this.onChange();
        break;
      } else if (c.error.kind === 'SERVER') {
        await this.defer(sending, c.error);
        summary.deferred += due.length - k;
        break;
      } else {
        await this.store.put({ ...sending, status: 'FAILED', lastError: c.error, updatedAt: this.now() });
        summary.failed++;
      }
      this.onChange();
    }
    return summary;
  }

  private async defer(item: QueueItem, error: QueueError) {
    await this.store.put({
      ...item,
      status: 'PENDING',
      lastError: error,
      nextAttemptAt: this.now() + backoffDelay(item.attempts, this.random, this.backoff),
      updatedAt: this.now(),
    });
    this.onChange();
  }

  /** Send a refused item again unchanged (e.g. after the cash was handed in and the limit freed up). */
  async retry(id: string): Promise<QueueItem> {
    const item = await this.require(id, 'FAILED');
    const next: QueueItem = { ...item, status: 'PENDING', attempts: 0, nextAttemptAt: this.now(), updatedAt: this.now() };
    await this.store.put(next);
    this.onChange();
    return next;
  }

  /**
   * Correct a refused item. The corrected collection gets a new client id (the facts changed); the refused one is
   * removed. The server never stored the refused one, so nothing is lost.
   */
  async replace(id: string, payload: CollectionPayload, display?: QueueDisplay): Promise<QueueItem> {
    const old = await this.require(id, 'FAILED');
    if (payload.clientTxnId === old.id) throw new QueueInputError([{ path: 'clientTxnId', message: 'validation:newIdRequired' }]);
    const created = await this.enqueue(payload, display ?? old.display, old.id);
    await this.store.remove(old.id);
    this.onChange();
    return created;
  }

  /** Drop a refused item (the agent will not collect it this way). Only FAILED items can be discarded. */
  async discard(id: string): Promise<void> {
    await this.require(id, 'FAILED');
    await this.store.remove(id);
    this.onChange();
  }

  /** Remove acknowledged items older than `maxAgeMs` (the server keeps the history). */
  async prune(maxAgeMs: number): Promise<number> {
    const limit = this.now() - maxAgeMs;
    let n = 0;
    for (const item of await this.store.all()) {
      if (item.status === 'SYNCED' && item.updatedAt < limit) {
        await this.store.remove(item.id);
        n++;
      }
    }
    if (n) this.onChange();
    return n;
  }

  async list(): Promise<QueueItem[]> {
    return (await this.store.all()).sort((a, b) => b.createdAt - a.createdAt);
  }

  async counts(): Promise<QueueCounts> {
    const c: QueueCounts = { pending: 0, syncing: 0, synced: 0, failed: 0, awaitingVerification: 0 };
    for (const i of await this.store.all()) {
      if (i.status === 'PENDING') c.pending++;
      else if (i.status === 'SYNCING') c.syncing++;
      else if (i.status === 'FAILED') c.failed++;
      else {
        c.synced++;
        if (i.result?.status === 'PENDING_VERIFICATION') c.awaitingVerification++;
      }
    }
    return c;
  }

  /** When the next deferred item becomes due (to schedule a timer), or null. */
  async nextDueAt(): Promise<number | null> {
    const pending = (await this.store.all()).filter((i) => i.status === 'PENDING');
    return pending.length ? Math.min(...pending.map((i) => i.nextAttemptAt)) : null;
  }

  private async require(id: string, status: QueueItem['status']): Promise<QueueItem> {
    const item = await this.store.get(id);
    if (!item || item.status !== status) throw new QueueInputError([{ path: 'id', message: 'validation:queueItemState' }]);
    return item;
  }
}

/** In-memory store (tests and the web preview). */
export class MemoryQueueStore implements QueueStore {
  private readonly items = new Map<string, QueueItem>();
  async all() {
    return [...this.items.values()].map((i) => structuredClone(i));
  }
  async get(id: string) {
    const i = this.items.get(id);
    return i ? structuredClone(i) : null;
  }
  async put(item: QueueItem) {
    this.items.set(item.id, structuredClone(item));
  }
  async remove(id: string) {
    this.items.delete(id);
  }
}
