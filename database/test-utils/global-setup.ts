/** Jest globalSetup: start one embedded PostgreSQL and build the migrated template database. */
import { migrateDeploy, startEmbedded } from '../scripts/embedded';
import { TEMPLATE_DB } from './index';

export default async function globalSetup() {
  const handle = await startEmbedded({});
  await handle.createDatabase(TEMPLATE_DB);
  migrateDeploy(handle.url(TEMPLATE_DB));
  process.env.CSSL_TEST_PG_ADMIN_URL = handle.url('postgres');
  (globalThis as Record<string, unknown>).__CSSL_PG__ = handle;
}
