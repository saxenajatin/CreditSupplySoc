import Decimal from 'decimal.js';
import type { QueueItem } from '@cssl/agent-sync';

/** Amount typed by the agent: digits with at most two decimals (rules §3: money is never a JS number). */
export const AMOUNT_RE = /^\d{1,12}(\.\d{1,2})?$/;

/** A decimal string from the server or the queue; anything else counts as zero. */
export const dec = (v: string | null | undefined) => new Decimal(v && /^-?\d+(\.\d+)?$/.test(v) ? v : '0');
export const str = (d: Decimal) => d.toFixed(2);
export const sum = (values: (string | null | undefined)[]) => values.reduce((s, v) => s.plus(dec(v)), new Decimal(0));

/** What a queued item adds up to (installment or deposit plus RD late fee). */
export const itemTotal = (i: QueueItem) => dec(i.payload.amount).plus(dec(i.payload.lateFee));

/** Not yet acknowledged by the server (still on this phone only). */
export const isUnsent = (i: QueueItem) => i.status === 'PENDING' || i.status === 'SYNCING' || i.status === 'FAILED';

/** Totals of the unsent queue: cash (adds to the cash the agent holds once posted) and all modes. */
export function unsentTotals(items: QueueItem[]) {
  const unsent = items.filter(isUnsent);
  return {
    count: unsent.length,
    amount: str(unsent.reduce((s, i) => s.plus(itemTotal(i)), new Decimal(0))),
    cash: str(unsent.filter((i) => i.payload.paymentMode === 'CASH').reduce((s, i) => s.plus(itemTotal(i)), new Decimal(0))),
  };
}
