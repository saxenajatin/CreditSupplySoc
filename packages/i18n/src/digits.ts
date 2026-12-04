const GU_DIGITS = ['૦', '૧', '૨', '૩', '૪', '૫', '૬', '૭', '૮', '૯'];

/** Replace ASCII digits with Gujarati digits (display only). */
export function toGujaratiDigits(input: string): string {
  return input.replace(/[0-9]/g, (d) => GU_DIGITS[Number(d)]);
}

/**
 * Normalize Gujarati and Devanagari digits to ASCII. Every user input must pass through this
 * before validation so that stored values are language independent.
 */
export function toAsciiDigits(input: string): string {
  return input
    .replace(/[૦-૯]/g, (d) => String(d.charCodeAt(0) - 0x0ae6))
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
}
