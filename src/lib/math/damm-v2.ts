import type { ModelState } from '../contracts/model';
import { positiveDecimal, ratio, formatDecimal, percent, multiply } from './exact';
import { scaledReserves, validShock } from './stress';
import { isU64 } from '../solana/validation';

export const DAMM_FEE_DENOMINATOR = 1_000_000_000n;

export function dammOutput(x: bigint, y: bigint, physical: bigint, input: bigint, fee: bigint) {
  if (![x, y, physical, input, fee].every(isU64) || !x || !y || !physical || !input || fee >= DAMM_FEE_DENOMINATOR) return null;
  const gross = y * input / (x + input);
  if (gross > physical || gross > y) return null;
  const tradingFee = (gross * fee + DAMM_FEE_DENOMINATOR - 1n) / DAMM_FEE_DENOMINATOR;
  return { gross, fee: tradingFee, net: gross - tradingFee };
}

export function modelCurve(model: ModelState, input: bigint) {
  if (input > BigInt(model.supply) || input <= 0n) return null;
  const reserves = { inputReserveAtomic: BigInt(model.inputReserve),
    outputReserveAtomic: BigInt(model.outputReserve), physicalOutputAtomic: BigInt(model.physicalOutput) };
  const results: bigint[] = [];
  const fee = BigInt(model.fee);
  for (let bps = 0; bps <= 5000; bps++) {
    const state = scaledReserves(reserves, bps);
    const result = state && dammOutput(state.input, state.output, state.physicalOutput, input, fee);
    if (!result || (!bps && result.net === 0n) || (bps > 0 && result.net > results[bps - 1])) return null;
    results.push(result.net);
  }
  return results;
}

export function scenarioDisplay(curve: readonly bigint[], shock: number, decimals: number, priceUsd?: string) {
  if (!validShock(shock) || curve[shock] === undefined || curve[0] <= 0n) return null;
  const scale = 10n ** BigInt(decimals);
  const baseline = ratio(curve[0], scale);
  const stressed = ratio(curve[shock], scale);
  const price = positiveDecimal(priceUsd);
  return { baseline: formatDecimal(baseline), stressed: formatDecimal(stressed),
    indicativeUsd: price ? [formatDecimal(multiply(baseline, price)), formatDecimal(multiply(stressed, price))] : null,
    decrease: formatDecimal(percent(ratio(curve[0] - curve[shock]), ratio(curve[0]))!) };
}

export function historicalScenario(mint: string, amount: string | null, model: ModelState) {
  if (mint !== model.inputMint && mint !== model.outputMint) return null;
  const isInput = mint === model.inputMint;
  const parsed = positiveDecimal(amount);
  if (!parsed) return null;
  const numerator = parsed.numerator * 10n ** BigInt(isInput ? model.inputDecimals : model.outputDecimals);
  if (numerator % parsed.denominator !== 0n) return null;
  const atomic = numerator / parsed.denominator;
  const reserve = BigInt(isInput ? model.inputReserve : model.outputReserve);
  if (!isU64(atomic) || atomic * 2n > reserve) return null;
  const basisPoints = atomic * 10_000n / reserve;
  if (basisPoints === 0n) return null;
  return { basisPoints: Number(basisPoints), atomic: String(atomic), currentReserve: String(reserve) };
}
