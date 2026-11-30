/**
 * Create a new migration = Prisma-generated DDL + hand-written SQL files + lockdown.
 *   npm run migrate:new -w @cssl/database -- <name> [--sql 004_x.sql,005_y.sql]
 * Uses a throw-away embedded PostgreSQL as the shadow database, so no external DB is touched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATABASE_ROOT, SCHEMA_PATH, runPrisma, startEmbedded } from './embedded';

async function main() {
  const args = process.argv.slice(2);
  const name = args.find((a) => !a.startsWith('--'));
  if (!name || !/^[a-z0-9_]+$/.test(name)) {
    throw new Error('Usage: migrate:new <snake_case_name> [--sql file1.sql,file2.sql]');
  }
  const sqlIdx = args.indexOf('--sql');
  const sqlFiles = sqlIdx >= 0 ? args[sqlIdx + 1].split(',').filter(Boolean) : [];

  const migrationsDir = path.join(DATABASE_ROOT, 'prisma', 'migrations');
  const hasMigrations =
    fs.existsSync(migrationsDir) && fs.readdirSync(migrationsDir).some((d) => /^\d{14}_/.test(d));

  let ddl: string;
  if (!hasMigrations) {
    const res = runPrisma(
      ['migrate', 'diff', '--from-empty', '--to-schema-datamodel', SCHEMA_PATH, '--script'],
      {},
      true,
    );
    ddl = res.stdout;
  } else {
    const shadow = await startEmbedded({});
    try {
      await shadow.createDatabase('shadow');
      const res = runPrisma(
        [
          'migrate', 'diff',
          '--from-migrations', migrationsDir,
          '--to-schema-datamodel', SCHEMA_PATH,
          '--shadow-database-url', shadow.url('shadow'),
          '--script',
        ],
        {},
        true,
      );
      ddl = res.stdout;
    } finally {
      await shadow.stop();
    }
  }

  const parts = [`-- Migration: ${name}\n-- Prisma-generated DDL\n${ddl.trim()}\n`];
  for (const f of sqlFiles) {
    const p = path.join(DATABASE_ROOT, 'sql', f);
    parts.push(`\n-- ═══ database/sql/${f} ═══\n${fs.readFileSync(p, 'utf8').trim()}\n`);
  }
  if (!sqlFiles.includes('999_lockdown.sql')) {
    parts.push('\n-- Re-apply Supabase lockdown to new objects\nSELECT cssl_sp_lockdown();\n');
  }

  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const dir = path.join(migrationsDir, `${stamp}_${name}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'migration.sql'), parts.join(''));
  const lock = path.join(migrationsDir, 'migration_lock.toml');
  if (!fs.existsSync(lock)) fs.writeFileSync(lock, 'provider = "postgresql"\n');
  console.log(`Created ${path.relative(DATABASE_ROOT, dir)}/migration.sql`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
