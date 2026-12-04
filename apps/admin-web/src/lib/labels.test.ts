import { describe, expect, it } from 'vitest';
import { ACCOUNTING_EVENTS, APPROVAL_ACTIONS, ERROR_CODES, PERMISSIONS } from '@cssl/shared-types';
import { createTranslator, resources } from '@cssl/i18n';

/**
 * Labels looked up with dynamic keys (t(`ns:${code}`)) are invisible to `i18n:check`, which only sees literal
 * keys. Every code defined in @cssl/shared-types must therefore have an English and a Gujarati label.
 */
const t = createTranslator(resources);
const langs = ['en', 'gu'] as const;

function missing(keys: string[]) {
  const has = (lang: (typeof langs)[number], key: string) => {
    try {
      return t(lang, key).trim() !== '';
    } catch {
      return false;
    }
  };
  return langs.flatMap((lang) => keys.filter((k) => !has(lang, k)).map((k) => `${lang} ${k}`));
}

describe('labels for shared codes', () => {
  it('every approval action has a request and a policy label', () => {
    expect(missing(APPROVAL_ACTIONS.flatMap((a) => [`approvals:actionCodes.${a}`, `settings:approvalAction.${a}`]))).toEqual([]);
  });

  it('every accounting event and component has a label', () => {
    const keys = Object.entries(ACCOUNTING_EVENTS).flatMap(([event, comps]) => [`accounting:events.${event}`, ...comps.map((c) => `accounting:components.${c}`)]);
    expect(missing(keys)).toEqual([]);
  });

  it('every API error code has a message', () => {
    expect(missing(ERROR_CODES.map((c) => `errors:${c}`))).toEqual([]);
  });

  it('every permission module and action has a label in the roles matrix', () => {
    const keys = PERMISSIONS.flatMap((p) => [`users:modules.${p.module.replace('.', '_')}`, `users:actions.${p.action}`]);
    expect(missing([...new Set(keys)])).toEqual([]);
  });
});
