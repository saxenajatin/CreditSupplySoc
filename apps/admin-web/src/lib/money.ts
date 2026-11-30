/**
 * Exact money arithmetic for display-side totals (rules §3): amounts are converted to integer paise
 * with BigInt — never JavaScript floating point. The server always recomputes authoritative values.
 */
export function toPaise(v: string | null | undefined): bigint {
  const s = (v ?? '0').trim() || '0';
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`Invalid amount: ${v}`);
  const paise = BigInt(m[2]) * 100n + BigInt((m[3] ?? '').padEnd(2, '0') || '0');
  return m[1] ? -paise : paise;
}

export function fromPaise(p: bigint): string {
  const neg = p < 0n;
  const abs = neg ? -p : p;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

export function addAmounts(...values: (string | null | undefined)[]): string {
  return fromPaise(values.reduce((s, v) => s + toPaise(v), 0n));
}

export function multiplyAmount(amount: string, count: number | bigint): string {
  return fromPaise(toPaise(amount) * BigInt(count));
}
