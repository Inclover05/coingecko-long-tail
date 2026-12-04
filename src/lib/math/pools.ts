import { add, formatNullable, nonnegativeDecimal, percent, subtract } from './exact';
import { isSolanaAddress } from '../solana/validation';

type PoolSide = Readonly<{ mint: string; nativeAmount: string | null; indexedUsd: string | null }>;

export function orientPool(
  targetMint: string,
  base: PoolSide,
  quote: PoolSide,
  indexedTvlUsd: string | null,
  sideValuesComparable: boolean,
) {
  if (![targetMint, base.mint, quote.mint].every(isSolanaAddress) || base.mint === quote.mint
    || (targetMint !== base.mint && targetMint !== quote.mint)) return null;
  const [input, output] = targetMint === base.mint ? [base, quote] : [quote, base];
  const x = nonnegativeDecimal(input.indexedUsd);
  const y = nonnegativeDecimal(output.indexedUsd);
  const tvl = nonnegativeDecimal(indexedTvlUsd);
  const sideTotal = sideValuesComparable && x && y ? add(x, y) : null;
  return {
    input: { mint: input.mint, indexedUsd: formatNullable(x), nativeAmount: formatNullable(nonnegativeDecimal(input.nativeAmount)) },
    output: { mint: output.mint, indexedUsd: formatNullable(y), nativeAmount: formatNullable(nonnegativeDecimal(output.nativeAmount)) },
    indexedTvlUsd: formatNullable(tvl),
    outputSharePercent: sideTotal && y ? formatNullable(percent(y, sideTotal)) : null,
    indexedTvlDifferenceUsd: sideTotal && tvl ? formatNullable(subtract(tvl, sideTotal)) : null,
  };
}
