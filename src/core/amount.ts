/**
 * Exact conversions between human amounts (`1.5` USDC) and on-chain base units (`1500000n`).
 *
 * Convention used throughout Futra: the `Fork` speaks base units (`bigint`); protocol adapters
 * speak human units (`number`) and convert at their boundary with these functions.
 */

/** Convert a human amount to base units, rounding half away from zero at `decimals` places. */
export function toBaseUnits(amount: number | string, decimals: number): bigint {
  assertDecimals(decimals);
  const text = typeof amount === 'number' ? numberToPlain(amount) : amount.trim();
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) throw new RangeError(`not a decimal amount: "${amount}"`);
  const [, sign, whole = '', fraction = ''] = match;
  const kept = fraction.slice(0, decimals).padEnd(decimals, '0');
  let units = BigInt((whole || '0') + kept);
  if ((fraction[decimals] ?? '0') >= '5') units += 1n;
  return sign ? -units : units;
}

/** Convert base units to a human amount. Exact for values below 2^53 base units. */
export function fromBaseUnits(units: bigint, decimals: number): number {
  assertDecimals(decimals);
  const scale = 10n ** BigInt(decimals);
  return Number(units / scale) + Number(units % scale) / Number(scale);
}

function numberToPlain(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`amount must be finite, got ${value}`);
  if (Math.abs(value) >= 1e21) throw new RangeError(`amount too large: ${value}`);
  // toFixed(20) avoids exponent notation for small values; trailing digits are trimmed below.
  return Math.abs(value) < 1e-6 && value !== 0 ? value.toFixed(20) : String(value);
}

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30)
    throw new RangeError(`invalid decimals: ${decimals}`);
}
