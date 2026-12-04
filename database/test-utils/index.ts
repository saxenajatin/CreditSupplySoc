/**
 * Isolated PostgreSQL databases for automated tests.
 *
 * Jest `globalSetup` (global-setup.ts) starts ONE embedded PostgreSQL and migrates a template database.
 * Each test file calls startTestDatabase() to get its own fresh clone (CREATE DATABASE … TEMPLATE),
 * so tests never touch Supabase or the dev database and never interfere with each other.
 */
import { Client } from 'pg';
import { randomBytes } from 'node:crypto';

export interface TestDatabase {
  url: string;
  stop: () => Promise<void>;
}

export const TEMPLATE_DB = 'cssl_template';

export async function startTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env.CSSL_TEST_PG_ADMIN_URL;
  if (!adminUrl) {
    throw new Error('CSSL_TEST_PG_ADMIN_URL missing: configure jest globalSetup → @cssl/database/test-utils/global-setup');
  }
  const name = `cssl_t_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
  } finally {
    await admin.end();
  }
  const url = adminUrl.replace(/\/[^/?]+(\?.*)?$/, `/${name}$1`);
  return {
    url,
    stop: async () => {
      const c = new Client({ connectionString: adminUrl });
      await c.connect();
      try {
        await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await c.end();
      }
    },
  };
}
