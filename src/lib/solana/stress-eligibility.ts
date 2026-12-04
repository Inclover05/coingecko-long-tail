import type { TransferFeeObservation } from './epoch';
import { checkQuoteAmount, isSolanaAddress, isU64, mintPrecision, sameSnapshot } from './validation';
import type { AccountSnapshot, MintSnapshot } from './validation';

export const DAMM_V2_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';

type StressMint = MintSnapshot & Readonly<{ transferFee: TransferFeeObservation; transferBehavior: 'supported' | 'unsupported' | 'unknown' }>;
type Candidate = AccountSnapshot & Readonly<{
  poolAddress: string;
  program: string;
  layoutVersion: number;
  poolStatus: number;
  collectFeeMode: number;
  tokenAMint: string;
  tokenBMint: string;
  requestedMint: string;
  requestedOutputMint: string;
  mintA: StressMint;
  mintB: StressMint;
  vaultA: AccountSnapshot & Readonly<{ address: string; mint: string; verified: boolean; balanceAtomic: bigint }>;
  vaultB: AccountSnapshot & Readonly<{ address: string; mint: string; verified: boolean; balanceAtomic: bigint }>;
  trackedA: bigint;
  trackedB: bigint;
  amountAtomic: bigint;
  fee: Readonly<{ side: 'input' | 'output'; scheduler: 'static_terminal' | 'dynamic' | 'unknown'; numerator: bigint; denominator: bigint }>;
}>;

export function stressEligibility(candidate: Candidate) {
  const { program, layoutVersion, poolStatus, collectFeeMode, tokenAMint, tokenBMint, mintA, mintB,
    requestedMint, requestedOutputMint, fee, vaultA, vaultB, trackedA, trackedB, amountAtomic } = candidate;
  if (program !== DAMM_V2_PROGRAM || !isSolanaAddress(candidate.poolAddress) || layoutVersion !== 1
    || poolStatus !== 0 || collectFeeMode !== 2) return 'unsupported_pool';
  if (tokenAMint === tokenBMint || requestedMint !== tokenAMint || requestedOutputMint !== tokenBMint) return 'unsupported_direction';
  if (fee.side !== 'output' || fee.scheduler !== 'static_terminal' || !isU64(fee.numerator)
    || !isU64(fee.denominator) || fee.numerator >= fee.denominator) return 'unsupported_fee';
  if (mintA.mint !== tokenAMint || mintB.mint !== tokenBMint
    || ![mintA, mintB, vaultA, vaultB].every(account => sameSnapshot(candidate, account))) return 'incoherent_snapshot';
  if (mintPrecision(mintA) !== 'ok' || mintPrecision(mintB) !== 'ok'
    || [mintA, mintB].some(mint => mint.transferBehavior !== 'supported' || mint.transferFee.status !== 'absent')) {
    return 'unsupported_mint';
  }
  if (checkQuoteAmount(mintA, amountAtomic) !== 'ok') return 'invalid_amount';
  if (!vaultA.verified || !vaultB.verified || vaultA.address === vaultB.address
    || vaultA.mint !== tokenAMint || vaultB.mint !== tokenBMint
    || !isSolanaAddress(vaultA.address) || !isSolanaAddress(vaultB.address)
    || ![trackedA, trackedB, vaultA.balanceAtomic, vaultB.balanceAtomic].every(isU64)
    || trackedA <= 0n || trackedB <= 0n || trackedA > vaultA.balanceAtomic || trackedB > vaultB.balanceAtomic
    || (mintA.supplyAtomic !== null && vaultA.balanceAtomic > mintA.supplyAtomic)) return 'vault_bound';
  return 'pending_protocol_parity';
}
