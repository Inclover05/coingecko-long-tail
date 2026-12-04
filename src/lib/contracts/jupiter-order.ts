import { z } from 'zod';
import { checkQuoteAmount, USDC_DECIMALS, USDC_MINT } from '../solana/validation';
import type { MintSnapshot } from '../solana/validation';
import { formatDecimal, multiply, parseDecimal, ratio } from '../math/exact';
import { address, basisPoints, boundedText, positiveAtomic, providerDecimal, timestamp } from './common';
import { quoteExpiry } from './quote-expiry';
import { routeLeg } from './quote';
import type { QuoteOutcome } from './quote';

const providerOrder = z.object({
  inputMint: address,
  outputMint: z.literal(USDC_MINT),
  swapMode: z.literal('ExactIn'),
  inAmount: positiveAtomic,
  outAmount: positiveAtomic,
  taker: z.null().optional(),
  transaction: z.null().optional(),
  router: z.string().min(1).max(24).regex(/^[A-Za-z0-9_-]+(?![\s\S])/).nullish(),
  swapType: z.string().max(24).nullish(),
  expireAt: z.unknown().optional(),
  feeBps: basisPoints.optional().catch(undefined),
  feeMint: address.optional().catch(undefined),
  priceImpact: z.union([z.number(), providerDecimal]).optional().catch(undefined),
  priceImpactPct: providerDecimal.optional().catch(undefined),
  slippageBps: basisPoints.optional().catch(undefined),
  routePlan: z.array(z.unknown()).max(16).optional().catch(undefined),
});
const providerLeg = z.object({
  swapInfo: z.object({
    label: boundedText(100).optional().catch(undefined),
    ammKey: address.optional(),
    inputMint: address,
    outputMint: address,
  }),
  bps: basisPoints.optional().catch(undefined),
});
const providerError = z.object({
  error: z.unknown().optional(),
  errorCode: z.unknown().optional(),
  errorMessage: z.unknown().optional(),
});

export function quoteIntent(mint: MintSnapshot, amountAtomic: bigint) {
  const check = checkQuoteAmount(mint, amountAtomic);
  if (check !== 'ok') return { status: 'invalid', reason: check } as const;
  if (mint.mint === USDC_MINT) return mint.decimals === USDC_DECIMALS
    ? { status: 'identity', amountAtomic } as const
    : { status: 'invalid', reason: 'invalid_mint' } as const;
  return { status: 'routed', inputMint: mint.mint, outputMint: USDC_MINT, amountAtomic } as const;
}

type RoutedIntent = Extract<ReturnType<typeof quoteIntent>, { status: 'routed' }>;
type OrderResponse =
  | Readonly<{ status: 'response'; httpStatus: number; body: unknown; retryAfterSeconds?: number }>
  | Readonly<{ status: 'timeout' | 'transport_failure' }>;

export function normalizeJupiterOrder(
  intent: RoutedIntent, response: OrderResponse, retrievedAt: string,
): Exclude<QuoteOutcome, { status: 'identity' }> {
  const metadata = { source: 'jupiter', retrievedAt: timestamp.safeParse(retrievedAt).success ? retrievedAt : null,
    observedAt: null, expiresAt: null } as const;
  if (response.status !== 'response') {
    return { ...metadata, status: 'unavailable', data: null, reasonCode: response.status === 'timeout' ? 'TIMEOUT' : 'TRANSPORT_FAILURE' };
  }
  if (response.httpStatus === 429) {
    const retry = response.retryAfterSeconds;
    return { ...metadata, status: 'throttled', data: null, reasonCode: 'PROVIDER_RATE_LIMIT',
      ...(retry !== undefined && Number.isInteger(retry) && retry > 0 && retry <= 86_400 ? { retryAfterSeconds: retry } : {}) };
  }
  const errors = providerError.safeParse(response.body);
  const reported = errors.success ? [errors.data.error, errors.data.errorCode, errors.data.errorMessage] : [];
  const noRoute = (response.httpStatus === 200 || response.httpStatus === 400) && reported.some(value =>
    typeof value === 'string' && /^(?:insufficient liquidity|no routes? found)\.?$/i.test(value));
  if (noRoute) return { ...metadata, status: 'no_route', data: null, reasonCode: 'PROVIDER_NO_ROUTE' };
  if (response.httpStatus !== 200 || reported.some(value => value != null && value !== '') || !metadata.retrievedAt) {
    return { ...metadata, status: 'unavailable', data: null, reasonCode: 'PROVIDER_FAILURE' };
  }
  const parsed = providerOrder.safeParse(response.body);
  if (!parsed.success || parsed.data.inputMint !== intent.inputMint) {
    return { ...metadata, status: 'unavailable', data: null, reasonCode: 'INVALID_QUOTE' };
  }
  const body = parsed.data;
  if (BigInt(body.inAmount) !== intent.amountAtomic) {
    return { ...metadata, status: 'partial', data: null, reasonCode: 'INPUT_AMOUNT_MISMATCH' };
  }

  const expiry = quoteExpiry(body, Date.parse(metadata.retrievedAt));
  if (expiry.status === 'unavailable') {
    return { ...metadata, status: 'unavailable', data: null, reasonCode: 'INVALID_OR_UNKNOWN_EXPIRY' };
  }
  const expiresAt = new Date(expiry.expiresAtMs).toISOString();
  if (expiry.status === 'stale') return { ...metadata, status: 'stale', data: null, expiresAt };
  const impact = body.priceImpact === undefined
    ? parseDecimal(body.priceImpactPct) : parseDecimal(String(body.priceImpact));
  const impactPercent = impact && formatDecimal(body.priceImpact === undefined ? multiply(impact, ratio(100n)) : impact);
  const route = (body.routePlan ?? []).flatMap(raw => {
    const leg = providerLeg.safeParse(raw);
    if (!leg.success) return [];
    return [routeLeg.parse({ ...leg.data.swapInfo, bps: leg.data.bps })];
  });

  return { ...metadata, status: 'ok', retrievedAt: metadata.retrievedAt, expiresAt, data: {
    inputMint: body.inputMint, outputMint: USDC_MINT, inputAtomic: body.inAmount, outputAtomic: body.outAmount,
    swapMode: 'ExactIn', router: body.router ?? null, route, feeBps: body.feeBps, feeMint: body.feeMint,
    priceImpactPercent: impactPercent ?? undefined, slippageBps: body.slippageBps,
  } };
}
