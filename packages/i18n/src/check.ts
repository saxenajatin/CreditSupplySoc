/** Translation completeness checks shared by the CLI (`npm run i18n:check`) and the Jest test. */
type Tree = Record<string, unknown>;

export interface CheckIssue {
  kind: 'missing' | 'empty' | 'placeholders' | 'nesting' | 'type' | 'unknownKey';
  lang: string;
  key: string;
  detail?: string;
}

/** i18next plural suffixes are allowed to differ between languages. */
const PLURAL = /_(zero|one|two|few|many|other)$/;

export function flatten(tree: Tree, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Tree, key));
    else out[key] = v;
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

export function checkResources(resources: Record<string, Record<string, Tree>>, base = 'en'): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const langs = Object.keys(resources);
  const flat: Record<string, Record<string, unknown>> = {};
  for (const lang of langs) {
    flat[lang] = {};
    for (const [ns, tree] of Object.entries(resources[lang])) {
      for (const [k, v] of Object.entries(flatten(tree))) flat[lang][`${ns}:${k}`] = v;
    }
  }
  const norm = (k: string) => k.replace(PLURAL, '');
  for (const lang of langs) {
    const other = langs.filter((l) => l !== lang);
    const keys = new Set(Object.keys(flat[lang]).map(norm));
    for (const o of other) {
      for (const k of new Set(Object.keys(flat[o]).map(norm))) {
        if (!keys.has(k)) issues.push({ kind: 'missing', lang, key: k, detail: `present in ${o}` });
      }
    }
    for (const [k, v] of Object.entries(flat[lang])) {
      if (typeof v !== 'string') {
        issues.push({ kind: 'type', lang, key: k });
        continue;
      }
      if (v.trim() === '') issues.push({ kind: 'empty', lang, key: k });
      for (const m of v.matchAll(/\$t\(([^)]+)\)/g)) {
        if (!(m[1] in flat[lang])) issues.push({ kind: 'nesting', lang, key: k, detail: m[1] });
      }
      if (lang !== base) {
        const b = flat[base][k];
        if (typeof b === 'string' && placeholders(b) !== placeholders(v)) {
          issues.push({ kind: 'placeholders', lang, key: k, detail: `${placeholders(b)} vs ${placeholders(v)}` });
        }
      }
    }
  }
  return issues;
}

/** Find literal t('ns:key') usages in source code that do not exist in the resources. */
export function checkUsages(source: string, file: string, resources: Record<string, Record<string, Tree>>, lang = 'en'): CheckIssue[] {
  const flat: Record<string, unknown> = {};
  for (const [ns, tree] of Object.entries(resources[lang])) {
    for (const [k, v] of Object.entries(flatten(tree))) {
      flat[`${ns}:${k}`] = v;
      // also accept the plural base key
      flat[`${ns}:${k.replace(PLURAL, '')}`] = v;
    }
  }
  const issues: CheckIssue[] = [];
  for (const m of source.matchAll(/\bt\(\s*['"`]([a-zA-Z]+:[\w.]+)['"`]/g)) {
    if (!(m[1] in flat)) issues.push({ kind: 'unknownKey', lang, key: m[1], detail: file });
  }
  return issues;
}
