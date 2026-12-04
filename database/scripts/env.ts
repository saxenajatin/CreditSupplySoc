/**
 * Load the repo-root .env without spawning a shell (the repo path may contain '&', which breaks
 * cmd.exe-based tools such as dotenv-cli on Windows). Real environment variables always win.
 */
import fs from 'node:fs';
import path from 'node:path';

export function loadRootEnv() {
  const file = path.resolve(__dirname, '../../.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
