import 'reflect-metadata';
import path from 'node:path';
import fs from 'node:fs';
import { loadEnv } from './config/env';
import { createApp } from './bootstrap';

/** Minimal .env loader (repo-root .env, then apps/api/.env); real environment variables always win. */
function loadDotEnv() {
  for (const file of [path.resolve(__dirname, '../../../.env'), path.resolve(__dirname, '../.env')]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

async function main() {
  loadDotEnv();
  const env = loadEnv();
  const app = await createApp(env);
  await app.listen(env.PORT);
  console.log(`API listening on http://localhost:${env.PORT}/api/v1  (docs: /api/docs)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
