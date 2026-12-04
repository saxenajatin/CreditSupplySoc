import type { Language } from './format';

export type Resources = Record<Language, Record<string, Record<string, unknown>>>;

function lookup(resources: Resources, lang: Language, fullKey: string): string | undefined {
  const idx = fullKey.indexOf(':');
  const ns = idx >= 0 ? fullKey.slice(0, idx) : 'common';
  const path = idx >= 0 ? fullKey.slice(idx + 1) : fullKey;
  let node: unknown = resources[lang]?.[ns];
  for (const part of path.split('.')) {
    if (node && typeof node === 'object') node = (node as Record<string, unknown>)[part];
    else return undefined;
  }
  return typeof node === 'string' ? node : undefined;
}

/**
 * Minimal i18next-compatible translator for server-side output (PDFs, notifications, Excel).
 * Supports `ns:key.path`, `$t(ns:key)` nesting and `{{param}}` interpolation. A missing key throws:
 * production output must never silently fall back to another language (rules §10).
 */
export function createTranslator(resources: Resources) {
  const t = (lang: Language, key: string, params: Record<string, string | number> = {}, depth = 0): string => {
    const raw = lookup(resources, lang, key);
    if (raw === undefined) throw new Error(`Missing translation: ${lang}:${key}`);
    if (depth > 5) return raw;
    return raw
      .replace(/\$t\(([^)]+)\)/g, (_, k: string) => t(lang, k.trim(), params, depth + 1))
      .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, p: string) => (params[p] !== undefined ? String(params[p]) : `{{${p}}}`));
  };
  return t;
}
