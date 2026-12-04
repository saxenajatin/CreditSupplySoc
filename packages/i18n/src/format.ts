import { toGujaratiDigits } from './digits';

export type Language = 'en' | 'gu';
export type NumeralSystem = 'latn' | 'gujr';

export interface DisplayOptions {
  lang: Language;
  /** Only honoured when lang === 'gu'. */
  numerals?: NumeralSystem;
}

const DECIMAL_RE = /^(-)?(\d+)(?:\.(\d+))?$/;

function applyNumerals(text: string, opts: DisplayOptions): string {
  return opts.lang === 'gu' && opts.numerals === 'gujr' ? toGujaratiDigits(text) : text;
}

/** Indian digit grouping (12,34,56,789) performed on the string, never via floating point. */
function groupIndian(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  let rest = intPart.slice(0, -3);
  const groups: string[] = [];
  while (rest.length > 2) {
    groups.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest) groups.unshift(rest);
  return `${groups.join(',')},${last3}`;
}

/**
 * Round a decimal string half-up to `scale` places using string arithmetic only.
 * Amounts reach the UI as strings from the API and are never converted to JS numbers.
 */
export function roundDecimalString(value: string, scale: number): string {
  const m = DECIMAL_RE.exec(value.trim());
  if (!m) throw new Error(`Invalid decimal string: ${value}`);
  const sign = m[1] ?? '';
  const int = m[2];
  const frac = m[3] ?? '';
  const padded = frac.padEnd(scale + 1, '0');
  const keep = padded.slice(0, scale);
  const roundDigit = Number(padded[scale]);
  let digits = (int + keep).replace(/^0+(?=\d)/, '');
  if (roundDigit >= 5) {
    const arr = digits.split('').map(Number);
    let i = arr.length - 1;
    while (i >= 0) {
      if (arr[i] === 9) {
        arr[i] = 0;
        i--;
      } else {
        arr[i]++;
        break;
      }
    }
    if (i < 0) arr.unshift(1);
    digits = arr.join('');
  }
  digits = digits.padStart(scale + 1, '0');
  const intOut = scale > 0 ? digits.slice(0, -scale) : digits;
  const fracOut = scale > 0 ? digits.slice(-scale) : '';
  const isZero = /^0*$/.test(intOut + fracOut);
  return `${isZero ? '' : sign}${intOut}${scale > 0 ? `.${fracOut}` : ''}`;
}

export function formatNumber(value: string | number, opts: DisplayOptions & { scale?: number }): string {
  const raw = typeof value === 'number' ? String(value) : value;
  const scale = opts.scale ?? 2;
  const rounded = roundDecimalString(raw, scale);
  const negative = rounded.startsWith('-');
  const body = negative ? rounded.slice(1) : rounded;
  const [int, frac] = body.split('.');
  const out = `${negative ? '-' : ''}${groupIndian(int)}${frac !== undefined ? `.${frac}` : ''}`;
  return applyNumerals(out, opts);
}

/** ₹12,34,567.50. Negative amounts render as -₹500.00. */
export function formatCurrency(value: string | number, opts: DisplayOptions & { scale?: number }): string {
  const formatted = formatNumber(value, opts);
  return formatted.startsWith('-') ? `-₹${formatted.slice(1)}` : `₹${formatted}`;
}

const MONTHS: Record<Language, string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  gu: ['જાન્યુ', 'ફેબ્રુ', 'માર્ચ', 'એપ્રિલ', 'મે', 'જૂન', 'જુલાઈ', 'ઑગસ્ટ', 'સપ્ટે', 'ઑક્ટો', 'નવે', 'ડિસે'],
};

export const DATE_PATTERNS = ['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'] as const;
export type DatePattern = (typeof DATE_PATTERNS)[number];

/**
 * Format an ISO business date (YYYY-MM-DD) or an ISO timestamp. Business dates are formatted without
 * timezone conversion; timestamps are shown in the supplied IANA zone (default Asia/Kolkata).
 */
export function formatDate(
  value: string,
  opts: DisplayOptions & { pattern?: DatePattern; withTime?: boolean; timeZone?: string },
): string {
  let y: string;
  let mo: string;
  let d: string;
  let time = '';
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) {
    [, y, mo, d] = dateOnly;
  } else {
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) throw new Error(`Invalid date: ${value}`);
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: opts.timeZone ?? 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(dt);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    y = get('year');
    mo = get('month');
    d = get('day');
    if (opts.withTime) time = ` ${get('hour')}:${get('minute')}`;
  }
  let out: string;
  switch (opts.pattern ?? 'DD/MM/YYYY') {
    case 'DD-MM-YYYY':
      out = `${d}-${mo}-${y}`;
      break;
    case 'YYYY-MM-DD':
      out = `${y}-${mo}-${d}`;
      break;
    case 'DD MMM YYYY':
      out = `${d} ${MONTHS[opts.lang][Number(mo) - 1]} ${y}`;
      break;
    default:
      out = `${d}/${mo}/${y}`;
  }
  return applyNumerals(out + time, opts);
}

/** Mask all but the last `visible` characters, e.g. XXXXXXXX1234. */
export function maskValue(value: string, visible = 4, maskChar = 'X'): string {
  if (value.length <= visible) return value;
  return maskChar.repeat(value.length - visible) + value.slice(-visible);
}
