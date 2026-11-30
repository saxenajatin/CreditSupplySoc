/**
 * CI check: apply all migrations to a fresh embedded PostgreSQL and verify that the result matches
 * schema.prisma exactly (no drift). Exit code 1 on drift.
 */
import { SCHEMA_PATH, migrateDeploy, runPrisma, startEmbedded } from './embedded';

async function main() {
  const pg = await startEmbedded({});
  try {
    await pg.createDatabase('drift');
    const url = pg.url('drift');
    migrateDeploy(url);
    const res = runPrisma(
      ['migrate', 'diff', '--from-url', url, '--to-schema-datamodel', SCHEMA_PATH, '--exit-code'],
      {},
      true,
    );
    if (res.status === 2) {
      console.error('Schema drift detected between migrations and schema.prisma:\n' + res.stdout);
      process.exitCode = 1;
    } else {
      console.log('No drift: migrations match schema.prisma');
    }
  } finally {
    await pg.stop();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
