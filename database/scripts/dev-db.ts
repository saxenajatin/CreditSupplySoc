/**
 * Start a persistent local PostgreSQL for development (no Docker needed).
 *   npm run db:start
 * Then in another terminal:  DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54329/cssl_dev
 * Data lives in database/.pgdata (git-ignored). Stop with Ctrl+C.
 */
import path from 'node:path';
import { DATABASE_ROOT, startEmbedded } from './embedded';

async function main() {
  const port = Number(process.env.LOCAL_PG_PORT ?? 54329);
  const handle = await startEmbedded({
    dataDir: path.join(DATABASE_ROOT, '.pgdata'),
    port,
    persistent: true,
    password: process.env.LOCAL_PG_PASSWORD ?? 'postgres',
  });
  await handle.createDatabase('cssl_dev');
  console.log(`Local PostgreSQL 17 running on port ${port}`);
  console.log(`DATABASE_URL=${handle.url('cssl_dev')}`);
  const shutdown = async () => {
    console.log('Stopping PostgreSQL…');
    await handle.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  setInterval(() => undefined, 1 << 30);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
