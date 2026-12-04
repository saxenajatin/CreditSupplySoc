/**
 * Local PostgreSQL without Docker: wraps the `embedded-postgres` package (real PostgreSQL 17 binaries).
 * Used for local development (scripts/dev-db.ts) and for automated tests (test-utils).
 * Production uses Supabase; nothing here is used at runtime by the API.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Real dynamic import (embedded-postgres is ESM-only; TypeScript would otherwise compile import() to require()).
const dynamicImport = new Function('specifier', 'return import(specifier)') as (s: string) => Promise<any>;

export interface EmbeddedHandle {
  url: (database: string) => string;
  port: number;
  stop: () => Promise<void>;
  createDatabase: (name: string) => Promise<void>;
}

export const DATABASE_ROOT = path.resolve(__dirname, '..');
export const SCHEMA_PATH = path.join(DATABASE_ROOT, 'prisma', 'schema.prisma');

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });
}

export async function startEmbedded(opts: {
  dataDir?: string;
  port?: number;
  persistent?: boolean;
  password?: string;
  verbose?: boolean;
}): Promise<EmbeddedHandle> {
  const entry = require.resolve('embedded-postgres');
  const mod = await dynamicImport(pathToFileURL(entry).href);
  const EmbeddedPostgres = mod.default;
  const port = opts.port ?? (await freePort());
  const password = opts.password ?? 'postgres';
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cssl-pg-'));
  const persistent = opts.persistent ?? false;

  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: 'postgres',
    password,
    // Always let the library keep the directory; we clean up ourselves (its own cleanup throws EBUSY on Windows).
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: (m: string) => (opts.verbose ? console.log(m) : undefined),
    onError: (e: unknown) => (opts.verbose ? console.error(e) : undefined),
  });
  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    await pg.initialise();
  }
  await pg.start();

  return {
    port,
    url: (database: string) => `postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}`,
    createDatabase: async (name: string) => {
      try {
        await pg.createDatabase(name);
      } catch (e) {
        if (!String((e as Error)?.message ?? e).includes('already exists')) throw e;
      }
    },
    stop: async () => {
      await pg.stop();
      if (!persistent) {
        try {
          fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
        } catch {
          // Windows can keep data files locked briefly after shutdown; the OS temp dir is cleaned later.
        }
      }
    },
  };
}

/** Run the Prisma CLI without a shell (the repo path contains '&', which breaks cmd.exe). */
export function runPrisma(args: string[], env: Record<string, string | undefined> = {}, capture = false) {
  const cli = require.resolve('prisma/build/index.js');
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd: DATABASE_ROOT,
    env: { ...process.env, ...env },
    stdio: capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (res.status !== 0 && res.status !== 2) {
    throw new Error(`prisma ${args.join(' ')} failed (exit ${res.status})\n${res.stderr ?? ''}`);
  }
  return res;
}

export function migrateDeploy(databaseUrl: string) {
  runPrisma(['migrate', 'deploy', '--schema', SCHEMA_PATH], {
    DATABASE_URL: databaseUrl,
    DIRECT_URL: databaseUrl,
  }, true);
}
