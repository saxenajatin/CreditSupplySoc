import type { AgentCollectionInput } from '@cssl/shared-validation';

/**
 * Life of a queued collection on the device:
 *   PENDING  → waiting to be sent (new, or retrying after a network / server error)
 *   SYNCING  → being sent now (reset to PENDING if the app dies mid-request; the server de-duplicates)
 *   SYNCED   → the server acknowledged it; `result.status` says POSTED or PENDING_VERIFICATION (digital)
 *   FAILED   → the server refused it (business rule); the agent edits, retries or discards it
 */
export type QueueStatus = 'PENDING' | 'SYNCING' | 'SYNCED' | 'FAILED';

/** The request body sent to POST /agents/collections. `clientTxnId` is also the Idempotency-Key. */
export type CollectionPayload = Omit<AgentCollectionInput, 'lateFee'> & { lateFee: string };

/** What the agent sees in lists before the server has answered. */
export interface QueueDisplay {
  memberName: string;
  memberNameGu?: string | null;
  memberNo?: string | null;
  accountNo?: string | null;
  product?: string | null;
}

export type FailureKind = 'NETWORK' | 'SERVER' | 'AUTH' | 'REJECTED';

export interface QueueError {
  kind: FailureKind;
  httpStatus?: number;
  /** API error code (e.g. AGENT_CASH_LIMIT_EXCEEDED), translated by the app through `errors:<code>`. */
  code?: string;
  params?: Record<string, unknown>;
  /** Field errors returned with VALIDATION_FAILED. */
  details?: { field: string; code: string }[];
}

/** The server's acknowledgment. Only an acknowledged item may be shown as "Posted". */
export interface ServerResult {
  collectionId: string;
  status: 'POSTED' | 'PENDING_VERIFICATION' | 'REJECTED';
  receiptNo: string | null;
  duplicate: boolean;
  postedAt: string | null;
}

export interface QueueItem {
  /** Same as payload.clientTxnId. */
  id: string;
  payload: CollectionPayload;
  display: QueueDisplay;
  status: QueueStatus;
  attempts: number;
  /** Epoch ms; the item is not sent before this time. */
  nextAttemptAt: number;
  createdAt: number;
  updatedAt: number;
  lastError: QueueError | null;
  result: ServerResult | null;
  /** Set when the item replaced an edited, refused one (audit trail on the device). */
  replaces?: string | null;
}

/** Persistent storage for the queue. The app implements it with encrypted SQLite; tests use memory. */
export interface QueueStore {
  all(): Promise<QueueItem[]>;
  get(id: string): Promise<QueueItem | null>;
  put(item: QueueItem): Promise<void>;
  remove(id: string): Promise<void>;
}

export type TransportResponse = { status: number; body: unknown };

/**
 * Sends one collection. Resolves with the HTTP status and parsed body for any HTTP answer (2xx or error);
 * rejects only when no answer arrived (offline, DNS, timeout, connection reset).
 */
export interface Transport {
  postCollection(payload: CollectionPayload, idempotencyKey: string): Promise<TransportResponse>;
}

export interface SyncSummary {
  attempted: number;
  synced: number;
  failed: number;
  /** Items left PENDING for a later attempt (network or server trouble). */
  deferred: number;
  /** The session expired: the agent must sign in again before syncing continues. */
  authRequired: boolean;
  /** No answer from the server: the run stopped early (device offline). */
  offline: boolean;
}

export interface QueueCounts {
  pending: number;
  syncing: number;
  synced: number;
  failed: number;
  /** Acknowledged by the server but waiting for staff verification (digital payments). */
  awaitingVerification: number;
}
