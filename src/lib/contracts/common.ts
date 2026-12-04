import { z } from 'zod';
import { nonnegativeDecimal, parseDecimal, positiveDecimal } from '../math/exact';
import { commitments, isSolanaAddress, parseU64 } from '../solana/validation';

export const address = z.string().min(32).max(44).refine(isSolanaAddress);
export const u64String = z.string().refine(value => parseU64(value) !== null);
export const positiveAtomic = u64String.refine(value => value !== '0');
// Derived decimal strings can exceed the upstream input budget after exact multiplication.
export const decimalString = z.string().max(640).regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?![\s\S])/);
export const nonnegativeAmount = decimalString.refine(value => !value.startsWith('-'));
export const percentage = nonnegativeAmount.refine(value => {
  const [whole, fraction = ''] = value.split('.');
  return whole.length < 3 || (whole === '100' && !/[1-9]/.test(fraction));
});
export const providerDecimal = z.string().refine(value => parseDecimal(value) !== null);
export const providerPrice = z.string().refine(value => positiveDecimal(value) !== null);
export const providerBalance = z.string().refine(value => nonnegativeDecimal(value) !== null);
export const timestamp = z.iso.datetime().max(40);
export const commitment = z.enum(commitments);
export const basisPoints = z.number().int().min(0).max(10_000);
export const count = (max: number) => z.number().int().min(0).max(max);
export const reasonCode = z.string().min(1).max(64).regex(/^[A-Z][A-Z0-9_]*(?![\s\S])/);
export const analysisId = z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+(?![\s\S])/);
export const boundedText = (max: number) => z.string().min(1).max(max)
  .refine(value => Array.from(value).every(character => character >= ' ' && character !== '\x7f'));

export const coverage = z.strictObject({
  requestedFrom: timestamp.optional(),
  requestedTo: timestamp.optional(),
  observedFrom: timestamp.optional(),
  observedTo: timestamp.optional(),
  pages: count(3).optional(),
  rows: count(900).optional(),
  complete: z.boolean(),
  reason: reasonCode.optional(),
}).refine(value => {
  const { requestedFrom, requestedTo, observedFrom, observedTo } = value;
  if (Boolean(requestedFrom) !== Boolean(requestedTo) || Boolean(observedFrom) !== Boolean(observedTo)) return false;
  if (requestedFrom && requestedTo && Date.parse(requestedFrom) > Date.parse(requestedTo)) return false;
  if (observedFrom && observedTo && Date.parse(observedFrom) > Date.parse(observedTo)) return false;
  return !(requestedFrom && observedFrom && Date.parse(observedFrom) < Date.parse(requestedFrom))
    && !(requestedTo && observedTo && Date.parse(observedTo) > Date.parse(requestedTo));
});

export const source = z.enum(['coingecko', 'jupiter', 'solana', 'derived', 'meteora']);
export const observationMetadata = {
  source,
  reasonCode: reasonCode.optional(),
  observedAt: timestamp.nullable(),
  retrievedAt: timestamp.nullable(),
  expiresAt: timestamp.nullable(),
  slot: u64String.optional(),
  coverage: coverage.optional(),
};
export const unavailableStatuses = ['invalid', 'unsupported', 'no_route', 'empty', 'throttled', 'unavailable'] as const;

export function observation<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion('status', [
    z.strictObject({ ...observationMetadata, status: z.enum(['ok', 'partial', 'identity']), data, retrievedAt: timestamp }),
    z.strictObject({ ...observationMetadata, status: z.literal('stale'), data: data.nullable() }),
    z.strictObject({ ...observationMetadata, status: z.enum(unavailableStatuses), data: z.null(),
      retryAfterSeconds: z.number().int().positive().max(86_400).optional() }),
  ]).refine(value => !value.expiresAt || (value.retrievedAt !== null && (
    value.status === 'stale' || Date.parse(value.expiresAt) >= Date.parse(value.retrievedAt)
  ))).refine(value => !('retryAfterSeconds' in value) || value.retryAfterSeconds === undefined || value.status === 'throttled');
}
