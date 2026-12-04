import { z } from 'zod';
import { USDC_MINT } from '../solana/validation';
import { address, analysisId, basisPoints, boundedText, decimalString, observationMetadata, positiveAtomic, timestamp } from './common';
import { QUOTE_MAX_AGE_MS } from './quote-expiry';

export const routeLeg = z.strictObject({
  label: boundedText(100).optional(),
  ammKey: address.optional(),
  inputMint: address,
  outputMint: address,
  bps: basisPoints.optional(),
});

export const quoteFacts = z.strictObject({
  inputMint: address.refine(value => value !== USDC_MINT),
  outputMint: z.literal(USDC_MINT),
  swapMode: z.literal('ExactIn'),
  inputAtomic: positiveAtomic,
  outputAtomic: positiveAtomic,
  router: z.string().min(1).max(24).regex(/^[A-Za-z0-9_-]+(?![\s\S])/).nullable(),
  route: z.array(routeLeg).max(16),
  feeBps: basisPoints.optional(),
  feeMint: address.optional(),
  priceImpactPercent: decimalString.optional(),
  slippageBps: basisPoints.optional(),
});

export const quoteOutcome = z.discriminatedUnion('status', [
  z.strictObject({ ...observationMetadata, source: z.literal('jupiter'), status: z.literal('ok'),
    data: quoteFacts, retrievedAt: timestamp, expiresAt: timestamp }),
  z.strictObject({ ...observationMetadata, source: z.literal('derived'), status: z.literal('identity'),
    data: z.strictObject({ mint: z.literal(USDC_MINT), amountAtomic: positiveAtomic }) }),
  z.strictObject({ ...observationMetadata, source: z.literal('jupiter'), status: z.literal('stale'),
    data: quoteFacts.nullable() }),
  z.strictObject({ ...observationMetadata, status: z.enum(['partial', 'invalid', 'unsupported', 'no_route', 'empty', 'throttled', 'unavailable']),
    data: z.null(), retryAfterSeconds: z.number().int().positive().max(86_400).optional() }),
]).refine(result => result.status !== 'ok' || (
  Date.parse(result.expiresAt) > Date.parse(result.retrievedAt)
  && Date.parse(result.expiresAt) - Date.parse(result.retrievedAt) <= QUOTE_MAX_AGE_MS
)).refine(result => !('retryAfterSeconds' in result) || result.retryAfterSeconds === undefined || result.status === 'throttled');

export const quoteResult = z.strictObject({ analysisId, result: quoteOutcome });
export type QuoteOutcome = z.infer<typeof quoteOutcome>;
export type QuoteFacts = z.infer<typeof quoteFacts>;
