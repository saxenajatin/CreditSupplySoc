/** Parses every NestJS controller under src/modules and returns its routes with their guard metadata. */
import fs from 'node:fs';
import path from 'node:path';

export interface Route {
  file: string;
  line: number;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string; // full path under /api/v1 with :params
  handler: string;
  isPublic: boolean;
  permission: string[] | null;
  userTypes: string[];
  idempotent: boolean;
}

const SRC = path.join(__dirname, '..', 'src', 'modules');

function strArgs(s: string): string[] {
  return [...s.matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

export function parseRoutes(): Route[] {
  const out: Route[] = [];
  for (const dir of fs.readdirSync(SRC)) {
    const d = path.join(SRC, dir);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.controller.ts'))) {
      const file = path.join(d, f);
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      let prefix = '';
      let classTypes: string[] | null = null;
      let classPublic = false;
      let classPerm: string[] | null = null;
      let pending: string[] = [];
      let inClass = false;
      let startLine = 0;
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const t = raw.trim();
        if (/^@/.test(raw) && inClass) { inClass = false; pending = []; prefix = ''; classTypes = null; classPublic = false; classPerm = null; }
        if (!inClass) {
          if (t.startsWith('@')) pending.push(t);
          if (/^export class /.test(t)) {
            for (const dec of pending) {
              const c = dec.match(/^@Controller\(([^)]*)\)/);
              if (c) prefix = strArgs(c[1])[0] ?? '';
              const u = dec.match(/^@UserTypes\(([^)]*)\)/);
              if (u) classTypes = strArgs(u[1]);
              if (/^@Public\(\)/.test(dec)) classPublic = true;
              const p = dec.match(/^@Require(?:Any)?Permission\(([^)]*)\)/);
              if (p) classPerm = strArgs(p[1]);
            }
            pending = [];
            inClass = true;
          }
          continue;
        }
        if (/^ {2}@/.test(raw)) {
          if (pending.length === 0) startLine = i + 1;
          // join multi-line decorators
          let dec = t;
          let depth = (dec.match(/\(/g) ?? []).length - (dec.match(/\)/g) ?? []).length;
          while (depth > 0 && i + 1 < lines.length) {
            i++;
            dec += ' ' + lines[i].trim();
            depth = (dec.match(/\(/g) ?? []).length - (dec.match(/\)/g) ?? []).length;
          }
          pending.push(dec);
          continue;
        }
        const m = raw.match(/^ {2}(?:async\s+)?([A-Za-z0-9_]+)\s*\(/);
        if (m && pending.length) {
          const verbDec = pending.map((d) => d.match(/^@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/)).find(Boolean);
          if (verbDec) {
            const sub = strArgs(verbDec[2])[0] ?? '';
            const full = ['/api/v1', prefix, sub].filter(Boolean).join('/').replace(/\/+/g, '/').replace(/\/$/, '');
            const perm = pending.map((d) => d.match(/^@Require(?:Any)?Permission\(([^)]*)\)/)).find(Boolean);
            const ut = pending.map((d) => d.match(/^@UserTypes\(([^)]*)\)/)).find(Boolean);
            out.push({
              file: path.relative(path.join(__dirname, '..'), file).replace(/\\/g, '/'),
              line: startLine,
              method: verbDec[1].toUpperCase() as Route['method'],
              path: full,
              handler: m[1],
              isPublic: classPublic || pending.some((d) => /^@Public\(\)/.test(d)),
              permission: perm ? strArgs(perm[1]) : classPerm,
              userTypes: ut ? strArgs(ut[1]) : classTypes ?? ['STAFF'],
              idempotent: pending.some((d) => /^@Idempotent\(\)/.test(d)),
            });
          }
          pending = [];
        } else if (!t.startsWith('@') && t !== '' && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')) {
          if (/^ {2}[A-Za-z]/.test(raw) && !/^ {2}@/.test(raw)) pending = [];
        }
      }
    }
  }
  return out;
}

if (require.main === module) {
  const r = parseRoutes();
  for (const x of r) console.log(`${x.method}\t${x.path}\t${x.isPublic ? 'PUBLIC' : ''}\t${x.permission?.join('|') ?? '-'}\t${x.userTypes.join(',')}\t${x.idempotent ? 'IDEM' : ''}\t${x.file}:${x.line}`);
  console.error(r.length);
}
