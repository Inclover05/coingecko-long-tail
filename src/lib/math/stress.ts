import { isU64, supportedDecimals } from '../solana/validation';
import { add, compare, divide, formatDecimal, multiply, one, percent, positiveDecimal, ratio, subtract } from './exact';
import type { Rational } from './exact';

const BPS = 10_000n;
export function validShock(shockBps: number) {
  return Number.isInteger(shockBps) && shockBps >= 0 && shockBps <= 5000;
}

type Reserves = Readonly<{ inputReserveAtomic: bigint; outputReserveAtomic: bigint; physicalOutputAtomic: bigint }>;

export function scaledReserves(reserves: Reserves, shockBps: number) {
  const { inputReserveAtomic, outputReserveAtomic, physicalOutputAtomic } = reserves;
  if (!validShock(shockBps) || ![inputReserveAtomic, outputReserveAtomic, physicalOutputAtomic].every(isU64)
    || inputReserveAtomic === 0n || outputReserveAtomic === 0n || physicalOutputAtomic === 0n) return null;
  const scale = BPS - BigInt(shockBps);
  const input = inputReserveAtomic * scale / BPS;
  const output = outputReserveAtomic * scale / BPS;
  const physicalOutput = physicalOutputAtomic * scale / BPS;
  return input > 0n && output > 0n && physicalOutput > 0n ? { input, output, physicalOutput } : null;
}

export function validateIntegerScenarios(
  reserves: Reserves,
  scenarios: readonly Readonly<{ shockBps: number; grossAtomic: bigint; netAtomic: bigint }>[],
) {
  if (scenarios.length === 0 || scenarios[0].shockBps !== 0) return false;
  return scenarios.every(({ shockBps, grossAtomic, netAtomic }, index) => {
    const scaled = scaledReserves(reserves, shockBps);
    const previous = scenarios[index - 1];
    return scaled !== null && isU64(grossAtomic) && isU64(netAtomic)
      && netAtomic <= grossAtomic && grossAtomic <= scaled.output && grossAtomic <= scaled.physicalOutput
      && (!previous || (shockBps > previous.shockBps && netAtomic <= previous.netAtomic));
  });
}

type ReferenceStress = Reserves & Readonly<{
  amountAtomic: bigint;
  outputDecimals: number;
  feeNumerator: bigint;
  feeDenominator: bigint;
}>;

type IndicativePrice = Readonly<{ priceUsd: string; observedAt: string | null; retrievedAt: string; expiresAt: string }>;

export function continuousStress(input: ReferenceStress, shockBps: number, price: IndicativePrice | null = null, nowMs?: number) {
  const { inputReserveAtomic, outputReserveAtomic, physicalOutputAtomic, amountAtomic, outputDecimals, feeNumerator, feeDenominator } = input;
  if (!validShock(shockBps) || !supportedDecimals(outputDecimals) || !isU64(amountAtomic) || amountAtomic === 0n
    || !isU64(feeNumerator) || !isU64(feeDenominator) || feeNumerator >= feeDenominator
    || !scaledReserves(input, 0)) return { status: 'unavailable', reason: 'invalid_input' } as const;
  const fee = ratio(feeNumerator, feeDenominator);
  const amount = ratio(amountAtomic);
  function scenario(factor: Rational) {
    const inputReserve = multiply(factor, ratio(inputReserveAtomic));
    const outputReserve = multiply(factor, ratio(outputReserveAtomic));
    const gross = divide(multiply(outputReserve, amount), add(inputReserve, amount));
    const physical = multiply(factor, ratio(physicalOutputAtomic));
    if (compare(gross, outputReserve) > 0 || compare(gross, physical) > 0) return null;
    return multiply(gross, subtract(one, fee));
  }

  const baseline = scenario(one);
  const stressed = scenario(ratio(BPS - BigInt(shockBps), BPS));
  if (!baseline || !stressed) return { status: 'unavailable', reason: 'vault_bound' } as const;
  const scale = ratio(10n ** BigInt(outputDecimals));
  const baselineNative = divide(baseline, scale);
  const stressedNative = divide(stressed, scale);
  const retrieved = price ? Date.parse(price.retrievedAt) : NaN;
  const observed = price?.observedAt == null ? retrieved : Date.parse(price.observedAt);
  const expiry = price ? Date.parse(price.expiresAt) : NaN;
  const priceUsd = price && nowMs !== undefined && [nowMs, retrieved, observed, expiry].every(Number.isFinite)
    && retrieved <= nowMs && observed <= nowMs && nowMs - Math.min(retrieved, observed) <= 30_000 && nowMs < expiry
    ? positiveDecimal(price.priceUsd) : null;
  const reduction = percent(subtract(baseline, stressed), baseline);
  return {
    status: 'reference', baselineNative: formatDecimal(baselineNative), stressedNative: formatDecimal(stressedNative),
    reductionPercent: reduction === null ? null : formatDecimal(reduction),
    indicativeUsd: priceUsd ? formatDecimal(multiply(stressedNative, priceUsd)) : null,
  } as const;
}
