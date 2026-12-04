import { z } from 'zod';
import { plainInput } from '../math/position';
import { positiveDecimal } from '../math/exact';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../solana/validation';
import type { MintSnapshot } from '../solana/validation';
import { address, analysisId, basisPoints, boundedText, commitment, count, decimalString, nonnegativeAmount, observation,
  percentage, positiveAtomic, providerPrice, reasonCode, u64String } from './common';

export const searchInput = z.strictObject({ query: boundedText(100).min(2) });
export const marketInput = z.strictObject({ mint: address, poolAddress: address.optional() });
export const quoteInput = z.strictObject({ mint: address, amountAtomic: positiveAtomic, analysisId });
export const evidenceInput = z.strictObject({ mint: address, poolAddress: address, analysisId });

const positionValue = z.string().max(100).refine(value => plainInput(value) && positiveDecimal(value) !== null);
export const positionInput = z.discriminatedUnion('unit', [
  z.strictObject({ unit: z.literal('usd'), value: positionValue.refine(value => (value.split('.')[1]?.length ?? 0) <= 8) }),
  z.strictObject({ unit: z.literal('token'), value: positionValue, roundDown: z.boolean().optional() }),
]);

const tokenProgram = z.enum([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);
const feeRate = z.strictObject({ epoch: u64String, basisPoints, maximumFeeAtomic: u64String });
export const transferFee = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['absent', 'unknown']) }),
  z.strictObject({ status: z.literal('present'), active: feeRate.nullable() }),
]);
export const epochSchedule = z.strictObject({
  slotsPerEpoch: positiveAtomic, leaderScheduleSlotOffset: u64String, firstNormalEpoch: u64String,
  firstNormalSlot: u64String, warmup: z.boolean(),
});

const knownAuthority = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('present'), address }),
  z.strictObject({ status: z.enum(['absent', 'unknown']), address: z.null() }),
]);
const accountSnapshot = { slot: u64String, commitment };
const mintIdentity = z.strictObject({
  ...accountSnapshot, mint: address, program: tokenProgram,
  decimals: count(255).nullable(), supplyAtomic: u64String.nullable(),
  mintAuthority: knownAuthority, freezeAuthority: knownAuthority,
  extensions: z.array(boundedText(64)).max(64).nullable(), transferFee,
});

export function mintSnapshotFromWire(value: z.infer<typeof mintIdentity>): MintSnapshot {
  return { mint: value.mint, program: value.program, slot: BigInt(value.slot), commitment: value.commitment,
    decimals: value.decimals, supplyAtomic: value.supplyAtomic === null ? null : BigInt(value.supplyAtomic) };
}

const poolCandidate = z.strictObject({ poolAddress: address, dexId: boundedText(64).nullable(),
  dexName: boundedText(100).nullable(), indexedTvlUsd: nonnegativeAmount.nullable() });
const searchCandidate = z.strictObject({
  ...poolCandidate.shape, mint: address, symbol: boundedText(32).nullable(), name: boundedText(100).nullable(),
});
export const searchResult = observation(z.array(searchCandidate).max(12)
  .refine(rows => new Set(rows.map(row => row.mint)).size === rows.length));

const poolSide = z.strictObject({ mint: address, indexedUsd: nonnegativeAmount.nullable(), nativeAmount: nonnegativeAmount.nullable() });
const selectedPool = z.strictObject({
  ...poolCandidate.shape, input: poolSide, output: poolSide, outputSharePercent: percentage.nullable(),
  indexedTvlDifferenceUsd: decimalString.nullable(),
}).refine(pool => pool.input.mint !== pool.output.mint);
const price = z.strictObject({ mint: address, priceUsd: providerPrice });
const vaultTag = z.strictObject({ mint: address, address, verifiedAuthority: address.nullable() });
const vaultBalance = z.strictObject({ ...vaultTag.shape, ...accountSnapshot, balanceAtomic: u64String });
const vaultEvidence = z.strictObject({
  ...accountSnapshot, vaults: z.array(vaultBalance).max(20),
  outsideKnownVaultsAtomic: u64String.nullable(),
}).refine(value => new Set(value.vaults.map(vault => vault.address)).size === value.vaults.length
  && value.vaults.every(vault => vault.slot === value.slot && vault.commitment === value.commitment));

const stressEligibility = z.strictObject({
  status: z.enum(['pending_protocol_parity', 'unsupported', 'unknown']), reasonCode,
});
export const marketResult = z.strictObject({
  mint: address, identity: observation(mintIdentity), referencePrice: observation(price),
  pools: observation(z.array(poolCandidate).max(12)), selectedPool: observation(selectedPool),
  knownVaults: observation(vaultEvidence), stress: observation(stressEligibility), outputReferencePrice: observation(price),
}).refine(value => [value.identity.data?.mint, value.referencePrice.data?.mint, value.selectedPool.data?.input.mint]
  .every(mint => mint === undefined || mint === value.mint)
  && (!value.outputReferencePrice.data || (value.outputReferencePrice.data.mint !== value.mint
    && (!value.selectedPool.data || value.outputReferencePrice.data.mint === value.selectedPool.data.output.mint)))
  && (!value.knownVaults.data || value.knownVaults.data.vaults.every(vault => vault.mint === value.mint)));
