import 'server-only';

import { getBase58Decoder } from '@solana/kit';
import { z } from 'zod';
import { modelState } from '../contracts/model';
import { address, u64String } from '../contracts/common';
import { dammOutput } from '../math/damm-v2';
import { DAMM_V2_PROGRAM } from '../solana/stress-eligibility';
import { supportedDecimals, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../solana/validation';
import { Coordinator } from './coordination';
import { decodeMint, exactRpcValue, readAccounts } from './providers';

export const POOL_AUTHORITY = 'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC';
export const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const SYSVAR_OWNER = 'Sysvar1111111111111111111111111111111111111';
const POOL_TAG = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);
const base58 = getBase58Decoder();

export class ModelRejection extends Error {
  constructor(readonly code: string) { super(code); }
}

function checked(condition: unknown, code: string): asserts condition {
  if (!condition) throw new ModelRejection(code);
}

function accountBytes(raw: unknown, owner: string, length: number) {
  const account = z.object({ owner: z.literal(owner), executable: z.literal(false),
    data: z.tuple([z.string().max(Math.ceil(length / 3) * 4), z.literal('base64')]) }).safeParse(raw);
  if (!account.success) return null;
  const bytes = Buffer.from(account.data.data[0], 'base64');
  return bytes.length === length && bytes.toString('base64') === account.data.data[0] ? bytes : null;
}

// DAMM v2 program ca5cc75a691520751e0942808a2ec02602ce5380 and cp-amm-sdk 1.5.1 Pool IDL.
// Offsets here include the 8-byte account discriminator.
export function decodeDammPool(raw: unknown) {
  const b = accountBytes(raw, DAMM_V2_PROGRAM, 1112);
  checked(b && b.subarray(0, 8).equals(POOL_TAG), 'UNSUPPORTED_POOL_LAYOUT');
  checked(b[696] === 1 && b[481] === 0 && b[484] === 2 && b[56] === 0, 'UNSUPPORTED_POOL_CONFIGURATION');
  const identities = [168, 200, 232, 264].map(offset => base58.decode(b.subarray(offset, offset + 32)));
  checked(new Set(identities).size === 4 && identities.every(key => key !== '11111111111111111111111111111111'), 'INVALID_POOL_REFERENCES');
  return { identities, x: b.readBigUInt64LE(680), y: b.readBigUInt64LE(688),
    sqrt: b.readBigUInt64LE(456) + (b.readBigUInt64LE(464) << 64n),
    activationPoint: b.readBigUInt64LE(472), activationType: b[480], feeVersion: b[486],
    tokenFlags: [b[482], b[483]], feeMode: b[16], cliff: b.readBigUInt64LE(8),
    periods: b.readUInt16LE(22), interval: b.readBigUInt64LE(24), reduction: b.readBigUInt64LE(32),
    expiration: BigInt(b.readUInt32LE(28)) };
}

type Pool = ReturnType<typeof decodeDammPool>;

function currentPoint(pool: Pool, clock: unknown, slot: bigint) {
  if (pool.activationType === 0) return slot;
  checked(pool.activationType === 1, 'UNSUPPORTED_ACTIVATION');
  const bytes = accountBytes(clock, SYSVAR_OWNER, 40);
  if (bytes && bytes.readBigUInt64LE() === slot) return bytes.readBigInt64LE(32);
  const parsed = z.object({ owner: z.literal(SYSVAR_OWNER), executable: z.literal(false),
    data: z.object({ parsed: z.object({ type: z.literal('clock'), info: z.object({ slot: z.unknown(), unixTimestamp: z.unknown() }) }) }) }).safeParse(clock);
  checked(parsed.success && exactRpcValue(parsed.data.data.parsed.info.slot) === slot, 'CLOCK_SLOT_MISMATCH');
  const seconds = exactRpcValue(parsed.data.data.parsed.info.unixTimestamp);
  checked(seconds !== null, 'CLOCK_UNAVAILABLE');
  return seconds;
}

export function terminalFee(pool: Pool, point: bigint) {
  checked(pool.activationPoint <= point, 'POOL_NOT_ACTIVE');
  const { feeMode, cliff, periods, reduction } = pool;
  const timeMode = feeMode === 0 || feeMode === 1;
  checked(timeMode || feeMode === 3 || feeMode === 4, 'UNSUPPORTED_FEE_SCHEDULER');
  const span = timeMode ? BigInt(periods) * pool.interval : pool.expiration;
  checked(point > pool.activationPoint + span, 'FEE_SCHEDULER_ACTIVE');
  let fee = cliff;
  if (periods && !(timeMode && pool.interval === 0n)) {
    if (feeMode === 0 || feeMode === 3) fee -= BigInt(periods) * reduction;
    else {
      checked(reduction < 10_000n, 'INVALID_FEE');
      const unit = 1n << 64n;
      const max = (1n << 128n) - 1n;
      let base = unit - (reduction * unit / 10_000n);
      const invert = base >= unit;
      if (invert) base = max / base;
      let factor = unit;
      for (let bits = periods; bits > 0; bits >>= 1) {
        if (bits & 1) factor = factor * base >> 64n;
        base = base * base >> 64n;
      }
      if (invert && factor) factor = max / factor;
      fee = cliff * factor / unit;
    }
  }
  const max = pool.feeVersion === 0 ? 500_000_000n : 990_000_000n;
  checked(pool.feeVersion <= 1 && fee >= 0n && fee <= max, 'INVALID_FEE');
  return fee;
}

function vaultAmount(raw: unknown, mint: string, program: string) {
  const result = z.object({ owner: z.literal(program), executable: z.literal(false),
    data: z.object({ parsed: z.object({ type: z.literal('account'), info: z.object({
      mint: z.literal(mint), owner: z.literal(POOL_AUTHORITY), state: z.literal('initialized'),
      tokenAmount: z.object({ amount: u64String }), delegate: z.null().optional(), closeAuthority: z.null().optional(),
      extensions: z.array(z.object({ extension: z.literal('immutableOwner') })).max(1).optional(),
    }) }) }),
  }).safeParse(raw);
  checked(result.success, 'UNVERIFIED_VAULT');
  return BigInt(result.data.data.parsed.info.tokenAmount.amount);
}

export function verifyDammSnapshot(poolAddress: string, target: string, expected: readonly string[],
  snapshot: Awaited<ReturnType<typeof readAccounts>>) {
  const [account, mintA, mintB, vaultA, vaultB, clock] = snapshot.values;
  const pool = decodeDammPool(account);
  checked(pool.identities.every((key, i) => key === expected[i]), 'POOL_REFERENCES_CHANGED');
  const [inputMint, outputMint, targetVault, outputVault] = pool.identities;
  checked(target === inputMint, 'UNSUPPORTED_DIRECTION');
  const decoded = [decodeMint(mintA), decodeMint(mintB)];
  checked(decoded.every((mint, index) => mint && supportedDecimals(mint.decimals)
    && [(TOKEN_PROGRAM as string), TOKEN_2022_PROGRAM][pool.tokenFlags[index]] === mint.program
    && (mint.program === TOKEN_PROGRAM || mint.extensions !== undefined)
    && (mint.extensions ?? []).every(ext => ['metadataPointer', 'tokenMetadata'].includes(ext.extension))), 'UNSUPPORTED_MINT');
  const [a, b] = decoded;
  checked(a && b, 'UNSUPPORTED_MINT');
  const physicalInput = vaultAmount(vaultA, inputMint, a.program);
  const physicalOutput = vaultAmount(vaultB, outputMint, b.program);
  const supply = BigInt(a.supply);
  const { x, y, sqrt } = pool;
  checked(x > 0n && y > 0n && x <= physicalInput && y <= physicalOutput && physicalInput <= supply, 'INCONSISTENT_VAULT_BOUNDS');
  const price = y << 128n;
  checked(sqrt > 0n && sqrt * sqrt * x <= price && (sqrt + 1n) ** 2n * x > price, 'INCONSISTENT_POOL_PRICE');
  const fee = terminalFee(pool, currentPoint(pool, clock, BigInt(snapshot.slot)));
  const sample = x / 1000n;
  const outsideFraction = (supply - physicalInput) / 100n;
  const suggestedInput = sample < outsideFraction ? sample : outsideFraction;
  checked(dammOutput(x, y, physicalOutput, suggestedInput, fee)?.net, 'NO_VALID_PRESET_POSITION');
  return modelState.parse({
    version: 'damm-v2-compounding-v1', poolAddress, inputMint: address.parse(inputMint), outputMint, targetVault, outputVault,
    authority: POOL_AUTHORITY, slot: snapshot.slot, inputDecimals: a.decimals, outputDecimals: b.decimals,
    supply: a.supply, inputReserve: String(x), outputReserve: String(y), physicalInput: String(physicalInput),
    physicalOutput: String(physicalOutput), fee: String(fee), suggestedInput: String(suggestedInput),
    retrievedAt: snapshot.retrievedAt, expiresAt: new Date(Date.parse(snapshot.retrievedAt) + 25_000).toISOString(),
  });
}

export function verifiedModel(coordinator: Coordinator, pool: string, mint: string, opposite: string) {
  return coordinator.cached('damm-v2-model:' + [pool, mint, opposite].join(':'),
    (value: z.infer<typeof modelState>) => modelState.safeParse(value).success && Date.parse(value.expiresAt) > Date.now(),
    async lease => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const discovery = await readAccounts(coordinator, [pool], { lease }, false, 'base64');
        const decoded = decodeDammPool(discovery.values[0]);
        checked(decoded.identities[0] === mint && decoded.identities[1] === opposite, 'UNSUPPORTED_DIRECTION');
        const snapshot = await readAccounts(coordinator, [pool, ...decoded.identities, CLOCK], { lease }, true);
        try {
          const model = verifyDammSnapshot(pool, mint, decoded.identities, snapshot);
          return { value: model, ttl: Math.max(0, Date.parse(model.expiresAt) - Date.now()) };
        } catch (error) {
          if (!(error instanceof ModelRejection) || error.code !== 'POOL_REFERENCES_CHANGED' || attempt) throw error;
        }
      }
      throw new ModelRejection('POOL_REFERENCES_CHANGED');
    });
}
