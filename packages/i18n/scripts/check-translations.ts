/**
 * Deployment gate (rules §10): fails when any language is missing a key, has an empty value, mismatched
 * {{placeholders}} or a broken $t() reference, or when application code uses an unknown key.
 * Run: npm run i18n:check
 */
import fs from 'node:fs';
import path from 'node:path';
import { resources } from '../src';
import { checkResources, checkUsages, type CheckIssue } from '../src/check';

const ROOT = path.resolve(__dirname, '../../..');
const SCAN = ['apps/admin-web/src', 'apps/agent-mobile/src', 'apps/customer-mobile/src', 'apps/customer-mobile/app', 'apps/agent-mobile/app'];

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(p);
  }
  return out;
}

const res = resources as unknown as Record<string, Record<string, Record<string, unknown>>>;
const issues: CheckIssue[] = checkResources(res);
for (const dir of SCAN) {
  for (const file of walk(path.join(ROOT, dir))) {
    issues.push(...checkUsages(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file), res));
  }
}

if (issues.length) {
  for (const i of issues) console.error(`[${i.kind}] ${i.lang} ${i.key}${i.detail ? ` (${i.detail})` : ''}`);
  console.error(`\n${issues.length} translation problem(s).`);
  process.exit(1);
}
const count = Object.values(res.en).reduce((n, ns) => n + Object.keys(ns).length, 0);
console.log(`Translations OK: en + gu complete (${count} top-level entries checked).`);
