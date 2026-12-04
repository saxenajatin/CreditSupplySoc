import * as SQLite from 'expo-sqlite';
import type { QueueItem, QueueStore } from '@cssl/agent-sync';
import { databaseKey } from './secure';

/**
 * Offline database, encrypted with SQLCipher (expo-sqlite built with `useSQLCipher`). The key is random per
 * installation and kept in the keystore. Tables:
 *   queue  — collections waiting for (or acknowledged by) the server; one JSON row per item
 *   cache  — the last server copy of the agent's profile, accounts and lists, for offline viewing
 */
let opening: Promise<SQLite.SQLiteDatabase> | null = null;

export function db(): Promise<SQLite.SQLiteDatabase> {
  if (!opening) {
    opening = (async () => {
      const key = await databaseKey();
      const d = await SQLite.openDatabaseAsync('cssl-agent.db');
      // Must be the first statement on the connection. The key is hex from the secure generator (no quoting issues).
      await d.execAsync(`PRAGMA key = "x'${key}'";`);
      await d.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS queue (id TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS queue_status ON queue(status, created_at);
        CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY NOT NULL, updated_at INTEGER NOT NULL, json TEXT NOT NULL);
      `);
      return d;
    })().catch((e) => {
      opening = null;
      throw e;
    });
  }
  return opening;
}

/** The sync engine's storage on top of the encrypted database. */
export class SqliteQueueStore implements QueueStore {
  async all(): Promise<QueueItem[]> {
    const rows = await (await db()).getAllAsync<{ json: string }>('SELECT json FROM queue ORDER BY created_at');
    return rows.map((r) => JSON.parse(r.json) as QueueItem);
  }
  async get(id: string): Promise<QueueItem | null> {
    const row = await (await db()).getFirstAsync<{ json: string }>('SELECT json FROM queue WHERE id = ?', id);
    return row ? (JSON.parse(row.json) as QueueItem) : null;
  }
  async put(item: QueueItem): Promise<void> {
    await (await db()).runAsync(
      'INSERT INTO queue (id, status, created_at, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, json = excluded.json',
      item.id, item.status, item.createdAt, JSON.stringify(item),
    );
  }
  async remove(id: string): Promise<void> {
    await (await db()).runAsync('DELETE FROM queue WHERE id = ?', id);
  }
}

export interface Cached<T> {
  data: T;
  updatedAt: number;
}

export async function cacheGet<T>(key: string): Promise<Cached<T> | null> {
  const row = await (await db()).getFirstAsync<{ json: string; updated_at: number }>('SELECT json, updated_at FROM cache WHERE key = ?', key);
  return row ? { data: JSON.parse(row.json) as T, updatedAt: row.updated_at } : null;
}

export async function cacheSet<T>(key: string, data: T): Promise<void> {
  await (await db()).runAsync(
    'INSERT INTO cache (key, updated_at, json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, json = excluded.json',
    key, Date.now(), JSON.stringify(data),
  );
}

/** Sign-out by another agent on a shared phone: drop cached server data (never the unsent queue). */
export async function clearCache(): Promise<void> {
  await (await db()).runAsync('DELETE FROM cache');
}

/** Number of items the server has not acknowledged (blocks sign-out so nothing is lost). */
export async function unsentCount(): Promise<number> {
  const row = await (await db()).getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM queue WHERE status IN ('PENDING', 'SYNCING', 'FAILED')");
  return row?.n ?? 0;
}
