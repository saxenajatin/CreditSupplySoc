/**
 * Apply or inspect migrations against DATABASE_URL / DIRECT_URL from the environment or root .env.
 *   npm run migrate:deploy -w @cssl/database
 *   npm run migrate:status -w @cssl/database
 */
import { loadRootEnv } from './env';
import { SCHEMA_PATH, runPrisma } from './embedded';

loadRootEnv();
const cmd = process.argv[2] === 'status' ? 'status' : 'deploy';
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (see .env.example)');
  process.exit(1);
}
const res = runPrisma(['migrate', cmd, '--schema', SCHEMA_PATH]);
process.exit(res.status ?? 0);
