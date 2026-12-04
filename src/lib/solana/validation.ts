import { isAddress } from '@solana/kit';

export { isAddress as isSolanaAddress };

export const U64_MAX = 18_446_744_073_709_551_615n;
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDC_DECIMALS = 6;
export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export function isU64(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= U64_MAX;
}

export function parseU64(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})(?![\s\S])/.test(value)) return null;
  const parsed = BigInt(value);
  return isU64(parsed) ? parsed : null;
}

export function supportedDecimals(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 18;
}

export function supportedTokenProgram(program: string) {
  return program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM;
}

export const commitments = ['confirmed', 'finalized'] as const;

export type AccountSnapshot = Readonly<{
  slot: bigint;
  commitment: (typeof commitments)[number];
}>;

export function sameSnapshot(a: AccountSnapshot, b: AccountSnapshot) {
  return isU64(a.slot) && a.slot === b.slot && commitments.some(commitment => commitment === a.commitment)
    && a.commitment === b.commitment;
}

export type MintSnapshot = AccountSnapshot & Readonly<{
  mint: string;
  program: string;
  decimals: number | null;
  supplyAtomic: bigint | null;
}>;

export function mintPrecision(mint: MintSnapshot) {
  if (!isAddress(mint.mint) || !supportedTokenProgram(mint.program) || !sameSnapshot(mint, mint)) return 'invalid_mint';
  const decimals = mint.decimals;
  if (!supportedDecimals(decimals)) {
    return typeof decimals === 'number' && Number.isInteger(decimals) && decimals > 18 && decimals <= 255
      ? 'unsupported_precision' : 'unverified_decimals';
  }
  return 'ok';
}

export function checkMintSupply(mint: MintSnapshot) {
  const mintStatus = mintPrecision(mint);
  if (mintStatus !== 'ok') return mintStatus;
  return !isU64(mint.supplyAtomic) || mint.supplyAtomic === 0n ? 'invalid_supply' : 'ok';
}

export function checkQuoteAmount(mint: MintSnapshot, amount: bigint) {
  const mintStatus = checkMintSupply(mint);
  if (mintStatus !== 'ok') return mintStatus;
  if (amount <= 0n) return 'invalid_amount';
  if (!isU64(amount)) return 'u64_overflow';
  if (mint.supplyAtomic === null || amount > mint.supplyAtomic) return 'over_supply';
  return 'ok';
}
