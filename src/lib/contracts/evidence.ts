import { z } from 'zod';
import { address, analysisId, boundedText, count, coverage, decimalString, nonnegativeAmount, observation, percentage, timestamp } from './common';
import { modelState } from './model';

const eventCoverage = coverage.safeExtend({
  termination: z.enum(['exhausted', 'truncated', 'failed']),
  retained: count(900), duplicates: count(900), uncertainEventIds: count(900), excluded: count(900),
}).refine(value => value.rows !== undefined && value.pages !== undefined
  && value.requestedFrom !== undefined && value.requestedTo !== undefined
  && value.rows === value.retained + value.duplicates + value.excluded
  && value.uncertainEventIds <= value.retained
  && (!value.complete || (value.termination === 'exhausted' && value.uncertainEventIds === 0)));

const nullablePercent = percentage.nullable();
const imbalance = decimalString.refine(value => percentage.safeParse(value.replace(/^-/, '')).success).nullable();
const trades = z.strictObject({
  status: z.enum(['ok', 'partial']), coverage: eventCoverage,
  validVolumeRows: count(900), invalidVolumeRows: count(900), distinctReportedSenders: count(900),
  observedVolumeUsd: nonnegativeAmount.nullable(),
  anomalyPercent: z.strictObject({ flagged: nullablePercent, unflagged: nullablePercent, unknown: nullablePercent }),
  directionPercent: z.strictObject({ buy: nullablePercent, imbalance,
    classifiedCoverage: nullablePercent, unknownCoverage: nullablePercent }),
  senderPercent: z.strictObject({ topFive: nullablePercent, knownCoverage: nullablePercent }),
}).refine(value => value.validVolumeRows + value.invalidVolumeRows === value.coverage.retained
  && value.distinctReportedSenders <= value.coverage.retained);

const holder = z.strictObject({
  rank: z.number().int().min(1).max(20), entityId: boundedText(128).nullable(), address,
  entityKind: z.enum(['owner', 'token_account', 'unknown']), supplyPercent: percentage,
  classification: z.enum(['verified_vault', 'verified_authority', 'unknown']),
  label: boundedText(100).nullable().optional(),
});
const holders = z.strictObject({
  status: z.enum(['ok', 'partial']), denominator: z.literal('provider_supply'),
  received: count(20), included: z.array(holder).max(20), validRows: count(20),
  classifiedRows: count(20), topSharePercent: nullablePercent,
}).refine(value => value.validRows === value.included.length && value.validRows <= value.received
  && value.classifiedRows === value.included.filter(row => row.classification !== 'unknown').length);

const liquidity = z.strictObject({
  status: z.enum(['ok', 'partial']), outputMint: address, coverage: eventCoverage,
  validRows: count(60), addedNative: nonnegativeAmount, removedNative: nonnegativeAmount, netNative: decimalString,
  events: z.array(z.strictObject({ id: boundedText(300), timestamp, tx: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/).nullable(),
    kind: z.enum(['add', 'remove']), usd: nonnegativeAmount.nullable(),
    legs: z.array(z.strictObject({ mint: address, amount: nonnegativeAmount })).length(2),
  })).max(8).optional(),
}).refine(value => value.validRows > 0 && value.validRows <= value.coverage.retained && (value.coverage.rows ?? 0) <= 60);

const vaultTags = z.array(z.strictObject({ mint: address, address, verifiedAuthority: address.nullable() })).max(20);
export const evidenceResult = z.strictObject({
  analysisId, mint: address, poolAddress: address,
  trades: observation(trades), holders: observation(holders), liquidity: observation(liquidity), vaultTags: observation(vaultTags),
  model: observation(modelState).optional(),
}).refine(value => (!value.vaultTags.data || value.vaultTags.data.every(vault => vault.mint === value.mint))
  && (!value.model?.data || value.model.data.poolAddress === value.poolAddress && value.model.data.inputMint === value.mint));
