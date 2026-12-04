import { normalizeJupiterOrder, quoteIntent } from '../src/lib/contracts/jupiter-order';
import type { QuoteOutcome } from '../src/lib/contracts/quote';
import { analysisKey } from '../src/lib/math/quote';
import { DAMM_V2_PROGRAM } from '../src/lib/solana/stress-eligibility';
import { TOKEN_PROGRAM, U64_MAX, USDC_MINT } from '../src/lib/solana/validation';
import type { MintSnapshot } from '../src/lib/solana/validation';

export const target = 'So11111111111111111111111111111111111111112';
export const pool = '11111111111111111111111111111111';
export const vaultA = 'SysvarRent111111111111111111111111111111111';
export const vaultB = 'SysvarC1ock11111111111111111111111111111111';
export const now = Date.parse('2026-12-04T12:00:00.000Z');
export const iso = (ms: number) => new Date(ms).toISOString();
export const snapshot = { slot: 123n, commitment: 'confirmed' } as const;
export const mint = (decimals: number | null = 0, supplyAtomic: bigint | null = U64_MAX, address = target): MintSnapshot =>
  ({ ...snapshot, mint: address, program: TOKEN_PROGRAM, decimals, supplyAtomic });
export const window = { startMs: now - 3_600_000, endMs: now };
export const completePage = { pages: 1, end: 'exhausted' } as const;
export const event = (eventId: string, offset: number) => ({ eventId, occurredAtMs: now - offset, transaction: 'same-transaction' });

export function order(input: bigint, output: bigint) {
  return { swapType: 'aggregator', swapMode: 'ExactIn', router: 'metis', inputMint: target,
    outputMint: USDC_MINT, inAmount: input.toString(), outAmount: output.toString() };
}

export function routedIntent(amount: bigint) {
  const intent = quoteIntent(mint(), amount);
  if (intent.status !== 'routed') throw new Error('Fixture must validate');
  return intent;
}

export function quote(input: bigint, output: bigint, retrieved = now - 1000) {
  return normalizeJupiterOrder(routedIntent(input), { status: 'response', httpStatus: 200, body: order(input, output) }, iso(retrieved));
}

export const context = {
  analysisId: 'synthetic-1', mint: target, decimals: 0, customAmountAtomic: 100n, supplySlot: snapshot.slot,
  poolAddress: pool, settingsKey: 'swap-v2', reference: {
    priceUsd: '1', observedAt: null, retrievedAt: iso(now - 1000), expiresAt: iso(now + 29_000),
  },
};
export const attempt = (amountAtomic: bigint, outcome: QuoteOutcome) =>
  ({ amountAtomic, outcome, analysisKey: analysisKey(context) });

export const referenceStress = {
  inputReserveAtomic: 1_000_000n, outputReserveAtomic: 100_000_000_000n, physicalOutputAtomic: 100_000_000_000n,
  amountAtomic: 100_000n, outputDecimals: 9, feeNumerator: 1n, feeDenominator: 100n,
};
export const stressCandidate = {
  ...snapshot, poolAddress: pool, program: DAMM_V2_PROGRAM, layoutVersion: 1, poolStatus: 0, collectFeeMode: 2,
  tokenAMint: USDC_MINT, tokenBMint: target, requestedMint: USDC_MINT, requestedOutputMint: target,
  mintA: { ...mint(6, 2_000_000n, USDC_MINT), transferBehavior: 'supported', transferFee: { status: 'absent' } },
  mintB: { ...mint(9, 0n), transferBehavior: 'supported', transferFee: { status: 'absent' } },
  vaultA: { ...snapshot, address: vaultA, mint: USDC_MINT, verified: true, balanceAtomic: referenceStress.inputReserveAtomic },
  vaultB: { ...snapshot, address: vaultB, mint: target, verified: true, balanceAtomic: referenceStress.physicalOutputAtomic },
  trackedA: referenceStress.inputReserveAtomic, trackedB: referenceStress.outputReserveAtomic, amountAtomic: referenceStress.amountAtomic,
  fee: { side: 'output', scheduler: 'static_terminal', numerator: 1n, denominator: 100n },
} as const;
