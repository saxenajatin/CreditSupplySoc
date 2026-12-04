/**
 * Typed error thrown by every engine function on invalid input.
 * `code` is stable (e.g. `RD.INVALID_SCHEDULE`) and is what callers translate via i18n.
 * `message` is developer-facing only.
 */
export class FinancialEngineError extends Error {
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = 'FinancialEngineError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, FinancialEngineError.prototype);
  }
}

/** Throws a FinancialEngineError. */
export function fail(code: string, message: string, details?: Record<string, unknown>): never {
  throw new FinancialEngineError(code, message, details);
}

/** Asserts a condition, throwing a FinancialEngineError when it does not hold. */
export function check(
  condition: unknown,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): asserts condition {
  if (!condition) fail(code, message, details);
}

/** Validates that `n` is an integer >= `min`. */
export function checkInt(n: unknown, min: number, code: string, field: string): asserts n is number {
  check(
    typeof n === 'number' && Number.isInteger(n) && n >= min,
    code,
    `${field} must be an integer >= ${min}`,
    { field, value: n },
  );
}
