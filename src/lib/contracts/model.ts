import { z } from 'zod';
import { address, count, positiveAtomic, timestamp, u64String } from './common';
import { parseU64 } from '../solana/validation';

export const modelState = z.strictObject({
  version: z.literal('damm-v2-compounding-v1'),
  poolAddress: address, inputMint: address, outputMint: address, targetVault: address, outputVault: address,
  authority: address, slot: u64String, inputDecimals: count(18), outputDecimals: count(18),
  supply: positiveAtomic, inputReserve: positiveAtomic, outputReserve: positiveAtomic,
  physicalInput: positiveAtomic, physicalOutput: positiveAtomic, fee: u64String,
  suggestedInput: positiveAtomic, retrievedAt: timestamp, expiresAt: timestamp,
}).refine(m => {
  const [x, y, a, b, supply, input, fee] = [m.inputReserve, m.outputReserve, m.physicalInput, m.physicalOutput,
    m.supply, m.suggestedInput, m.fee].map(parseU64);
  return x !== null && y !== null && a !== null && b !== null && supply !== null && input !== null && fee !== null
    && new Set([m.inputMint, m.outputMint, m.targetVault, m.outputVault]).size === 4
    && x <= a && a <= supply && y <= b && input <= supply
    && fee < 1_000_000_000n && Date.parse(m.expiresAt) - Date.parse(m.retrievedAt) === 25_000;
});

export type ModelState = z.infer<typeof modelState>;
