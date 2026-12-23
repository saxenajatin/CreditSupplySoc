import Decimal from 'decimal.js';
import { toAsciiDigits } from '@cssl/i18n';

/**
 * Plain logic of the customer app (no React Native), unit tested in test/logic.test.ts. Money stays in decimal
 * strings and Decimal (rules §3); dates are ISO YYYY-MM-DD strings in the society's local calendar.
 */

/** A decimal string from the server; anything else counts as zero. */
export const dec = (v: string | null | undefined) => new Decimal(v && /^-?\d+(\.\d+)?$/.test(v) ? v : '0');

/** Today in the device's local time zone as YYYY-MM-DD. */
export function localToday(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const toUtc = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Whole days from a to b (negative when b is earlier). */
export const daysBetween = (a: string, b: string) => Math.round((toUtc(b) - toUtc(a)) / 86_400_000);

/** The date n calendar months before iso, clamped to the month's last day (31 Mar − 1 month = 28/29 Feb). */
export function minusMonths(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return fromUtc(target.getTime());
}

export type Period = 'month' | '3m' | '6m' | 'fy' | 'lastFy';
export const PERIODS: readonly Period[] = ['month', '3m', '6m', 'fy', 'lastFy'];

/**
 * Statement period: this month, the last 3 or 6 months or the financial year so far (from 1 April), each ending
 * today, or the whole previous financial year (1 April to 31 March).
 */
export function periodRange(period: Period, today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number);
  switch (period) {
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case '3m':
      return { from: fromUtc(toUtc(minusMonths(today, 3)) + 86_400_000), to: today };
    case '6m':
      return { from: fromUtc(toUtc(minusMonths(today, 6)) + 86_400_000), to: today };
    case 'fy':
      return { from: `${m >= 4 ? y : y - 1}-04-01`, to: today };
    case 'lastFy': {
      const start = m >= 4 ? y : y - 1;
      return { from: `${start - 1}-04-01`, to: `${start}-03-31` };
    }
  }
}

export interface MaturityInput {
  id: string;
  accountNo: string | null;
  status: string;
  maturityDate: string | null;
  /** RD projected maturity or FD maturity amount. */
  amount: string | null;
}
export interface Maturity extends MaturityInput {
  type: 'RD' | 'FD';
  daysLeft: number;
}

/**
 * Deposits maturing within the window (and ones already matured, waiting to be paid or renewed), earliest first.
 * Closed accounts are left out.
 */
export function upcomingMaturities(rd: MaturityInput[], fd: MaturityInput[], today: string, windowDays: number): Maturity[] {
  const pick = (type: 'RD' | 'FD', rows: MaturityInput[]) =>
    rows
      .filter((r) => r.maturityDate && (r.status === 'MATURED' || (r.status === 'ACTIVE' && daysBetween(today, r.maturityDate) <= windowDays)))
      .map((r) => ({ ...r, type, daysLeft: daysBetween(today, r.maturityDate as string) }));
  return [...pick('RD', rd), ...pick('FD', fd)].sort((a, b) => a.daysLeft - b.daysLeft || a.type.localeCompare(b.type));
}

/** Nominee shares must add up to exactly 100% (decimal arithmetic, two places). */
export function nomineeShareTotal(shares: string[]): { total: string; ok: boolean } {
  const total = shares.reduce((s, v) => s.plus(/^\d{1,3}(\.\d{1,2})?$/.test(v.trim()) ? v.trim() : '0'), new Decimal(0));
  return { total: total.toFixed(2), ok: total.eq(100) };
}

/** Split 100% evenly over n nominees in two decimals; the first takes the rounding remainder (3 → 33.34, 33.33, 33.33). */
export function evenShares(n: number): string[] {
  if (n <= 0) return [];
  const each = new Decimal(100).div(n).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  const first = new Decimal(100).minus(each.times(n - 1));
  return [first.toFixed(2), ...Array.from({ length: n - 1 }, () => each.toFixed(2))];
}

export const CLOSED_REQUEST = ['RESOLVED', 'REJECTED', 'CANCELLED'];
export type Tone = 'green' | 'amber' | 'red' | 'slate' | 'blue';

export const requestTone = (s: string): Tone =>
  s === 'OPEN' ? 'amber' : s === 'IN_PROGRESS' ? 'blue' : s === 'RESOLVED' ? 'green' : s === 'REJECTED' ? 'red' : 'slate';

export const accountTone = (s: string): Tone =>
  s === 'ACTIVE' ? 'green' : s === 'MATURED' ? 'blue' : s === 'FROZEN' ? 'amber' : 'slate';

/** Gujarati (and Devanagari) digits typed on the phone become ASCII; everything else is dropped (mobile numbers, codes, PINs). */
export function digitsOnly(v: string): string {
  return toAsciiDigits(v).replace(/\D/g, '');
}

/** A date typed as DD/MM/YYYY (or with - or .) to ISO YYYY-MM-DD; null when it is not a real calendar date. */
export function parseDisplayDate(v: string): string | null {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(toAsciiDigits(v.trim()));
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/** ISO YYYY-MM-DD to DD/MM/YYYY for an input field. */
export const toDisplayDate = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
