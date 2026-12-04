import { AppState } from 'react-native';
import * as Network from 'expo-network';
import { create } from 'zustand';
import { SyncEngine, type QueueCounts, type QueueItem, type SyncSummary, type TransportResponse } from '@cssl/agent-sync';
import { onServerAnswer, request } from './api';
import { SqliteQueueStore } from './db';
import { SYNCED_RETENTION_MS } from './config';

interface SyncState {
  items: QueueItem[];
  counts: QueueCounts;
  syncing: boolean;
  online: boolean | null;
  lastRun: number | null;
  lastSummary: SyncSummary | null;
  authRequired: boolean;
}

export const useSync = create<SyncState>(() => ({
  items: [],
  counts: { pending: 0, syncing: 0, synced: 0, failed: 0, awaitingVerification: 0 },
  syncing: false,
  online: null,
  lastRun: null,
  lastSummary: null,
  authRequired: false,
}));

async function refreshState() {
  useSync.setState({ items: await engine.list(), counts: await engine.counts(), syncing: engine.isSyncing });
}

/** The single sync engine of the app: encrypted SQLite storage, API transport (raw answers, idempotency key). */
export const engine = new SyncEngine({
  store: new SqliteQueueStore(),
  transport: {
    // NetworkError (no answer) propagates as a rejection: the engine treats it as offline.
    postCollection: (payload, key) => request<TransportResponse>('/agents/collections', { method: 'POST', body: payload, idempotencyKey: key, raw: true }),
  },
  onChange: () => {
    void refreshState();
  },
});

// Any answer from the server clears the offline banner (a failed sync run sets it).
onServerAnswer(() => {
  if (useSync.getState().online === false) useSync.setState({ online: true });
});

let timer: ReturnType<typeof setTimeout> | null = null;

async function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  const next = await engine.nextDueAt();
  if (next !== null) timer = setTimeout(() => void syncNow(false), Math.max(1_000, next - Date.now()));
}

/** Send what is due (or everything with force). Safe to call any time; concurrent calls share one run. */
export async function syncNow(force = true): Promise<SyncSummary | null> {
  useSync.setState({ syncing: true });
  try {
    const summary = await engine.sync({ force });
    // A run that got an answer proves the server is reachable again (the phone network may never have changed, e.g.
    // when only the server was down), so it clears the offline banner; a run without an answer sets it.
    const online = summary.offline ? false : summary.attempted > 0 ? true : useSync.getState().online;
    useSync.setState({ lastRun: Date.now(), lastSummary: summary, authRequired: summary.authRequired, online });
    return summary;
  } catch {
    return null;
  } finally {
    await refreshState();
    useSync.setState({ syncing: engine.isSyncing });
    await schedule();
  }
}

let started = false;

/** Start background syncing: on start, when the network comes back, when the app returns to the foreground. */
export async function startSync() {
  if (started) {
    await syncNow();
    return;
  }
  started = true;
  await engine.recover();
  await engine.prune(SYNCED_RETENTION_MS);
  await refreshState();
  const net = await Network.getNetworkStateAsync().catch(() => null);
  useSync.setState({ online: net ? net.isInternetReachable !== false && !!net.isConnected : null });
  Network.addNetworkStateListener((s) => {
    const online = s.isInternetReachable !== false && !!s.isConnected;
    const was = useSync.getState().online;
    useSync.setState({ online });
    if (online && was === false) void syncNow(true);
  });
  AppState.addEventListener('change', (s) => {
    if (s === 'active') void syncNow(false);
  });
  await syncNow(true);
}

/** After the agent signs in again following an expired session. */
export function clearAuthRequired() {
  useSync.setState({ authRequired: false });
}
