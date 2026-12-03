/**
 * Numbers typed by players and authors (#101), in the reader's language
 * (I18N-5): the locale's decimal separator or a full stop, spaces as group
 * separators, full-width digits (Japanese and Chinese input methods) and the
 * minus sign `−`. Other group separators are refused rather than guessed: in
 * English `1,5` could mean 15 or 1.5.
 */

/** The decimal separator of a BCP 47 tag: `,` for `fr`, `.` for `en`. */
export function decimalSeparator(tag: string) {
  return new Intl.NumberFormat(tag).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The number in `text`, or null when it is empty or not a number. */
export function parseNumberInput(text: string, decimal: string): number | null {
  const compact = text.normalize('NFKC').replace(/[\s  ]/g, '').replace(/−/g, '-');
  const separators = decimal === '.' ? '\\.' : `${escape(decimal)}|\\.`;
  const match = new RegExp(`^([+-]?)(\\d*)(?:(?:${separators})(\\d*))?$`).exec(compact);
  if (!match || !(match[2] || match[3])) return null;
  const value = Number(`${match[1]}${match[2] || '0'}.${match[3] || '0'}`);
  return Number.isFinite(value) ? value : null;
}

/** `value` as an author edits it: plain digits with the locale's decimal separator, never an exponent. */
export function numberInputText(value: number, decimal: string) {
  const plain = Math.abs(value) < 1e-6 && value !== 0 ? value.toFixed(12).replace(/0+$/, '') : String(value);
  return plain.replace('.', decimal);
}

/** The number of decimals `value` is written with (`9.75` → 2). */
function decimals(value: number) {
  const [, fraction = ''] = numberInputText(value, '.').split('.');
  return fraction.length;
}

/** The answers a Numeric question accepts, rounded as written: 9.8 ± 0.1 is 9.7 to 9.9, not 9.700000000000001. */
export function acceptedRange(answer: number, tolerance: number) {
  const places = Math.min(Math.max(decimals(answer), decimals(tolerance)), 12);
  const round = (value: number) => Number(value.toFixed(places));
  return { min: round(answer - tolerance), max: round(answer + tolerance) };
}
