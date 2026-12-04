import Decimal from 'decimal.js';

const DisplayDecimal = Decimal.clone({ precision: 100, rounding: Decimal.ROUND_HALF_EVEN });

export type Rational = Readonly<{ numerator: bigint; denominator: bigint }>;

export function ratio(numerator: bigint, denominator = 1n): Rational {
  if (denominator === 0n) throw new RangeError('Zero denominator');
  if (denominator < 0n) return ratio(-numerator, -denominator);
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  return { numerator: numerator / a, denominator: denominator / a };
}

export const zero = ratio(0n);
export const one = ratio(1n);

export function add(a: Rational, b: Rational) {
  return ratio(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator);
}

export function subtract(a: Rational, b: Rational) {
  return ratio(a.numerator * b.denominator - b.numerator * a.denominator, a.denominator * b.denominator);
}

export function multiply(a: Rational, b: Rational) {
  return ratio(a.numerator * b.numerator, a.denominator * b.denominator);
}

export function divide(a: Rational, b: Rational) {
  return ratio(a.numerator * b.denominator, a.denominator * b.numerator);
}

export function compare(a: Rational, b: Rational) {
  const difference = a.numerator * b.denominator - b.numerator * a.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function percent(numerator: Rational, denominator: Rational) {
  return denominator.numerator > 0n ? multiply(divide(numerator, denominator), ratio(100n)) : null;
}

export function parseDecimal(value: unknown): Rational | null {
  if (typeof value !== 'string' || value.length > 128) return null;
  const match = /^([+-]?)(?:(\d+)(?:\.(\d+))?|\.(\d+))(?:[eE]([+-]?\d{1,3}))?$/.exec(value);
  if (!match || match[0] !== value) return null;
  const [, sign, whole = '', fractional, leadingFraction, exponent = '0'] = match;
  const fraction = fractional ?? leadingFraction ?? '';
  const power = BigInt(exponent) - BigInt(fraction.length);
  if (power < -308n || power > 308n) return null;
  const numerator = BigInt(whole + fraction) * (sign === '-' ? -1n : 1n);
  return power >= 0n ? ratio(numerator * 10n ** power) : ratio(numerator, 10n ** -power);
}

export function positiveDecimal(value: unknown) {
  const parsed = parseDecimal(value);
  return parsed && parsed.numerator > 0n ? parsed : null;
}

export function nonnegativeDecimal(value: unknown) {
  const parsed = parseDecimal(value);
  return parsed && parsed.numerator >= 0n ? parsed : null;
}

export function formatDecimal(value: Rational): string {
  // Preserve all digits of terminating decimals. Round only repeating display ratios.
  let rest = value.denominator;
  let twos = 0;
  let fives = 0;
  while (rest % 2n === 0n) {
    rest /= 2n;
    twos++;
  }
  while (rest % 5n === 0n) {
    rest /= 5n;
    fives++;
  }
  if (rest !== 1n) {
    return new DisplayDecimal(value.numerator.toString()).div(value.denominator.toString()).toFixed();
  }
  const places = Math.max(twos, fives);
  const scaled = value.numerator * 2n ** BigInt(places - twos) * 5n ** BigInt(places - fives);
  if (places === 0) return scaled.toString();
  const digits = (scaled < 0n ? -scaled : scaled).toString().padStart(places + 1, '0');
  return (scaled < 0n ? '-' : '') + digits.slice(0, -places) + '.' + digits.slice(-places);
}

export function formatNullable(value: Rational | null) {
  return value === null ? null : formatDecimal(value);
}
