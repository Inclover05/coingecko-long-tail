import type { QuoteFacts, QuoteOutcome } from '../contracts/quote';
import { QUOTE_MAX_AGE_MS } from '../contracts/quote-expiry';
import { isU64, parseU64, supportedDecimals, USDC_DECIMALS, USDC_MINT } from '../solana/validation';
import { add, compare, divide, formatDecimal, formatNullable, multiply, percent, positiveDecimal, ratio, subtract } from './exact';
import type { Rational } from './exact';

export const NOMINAL_USD_PER_USDC = '1';

function quoteRatios(facts: QuoteFacts, decimals: number, price: Rational | null) {
  const tokens = ratio(BigInt(facts.inputAtomic), 10n ** BigInt(decimals));
  const proceedsUsdc = ratio(BigInt(facts.outputAtomic), 10n ** BigInt(USDC_DECIMALS));
  const { feeBps } = facts;
  const reportedFee = feeBps !== undefined && Number.isInteger(feeBps) && feeBps >= 0 && feeBps <= 10_000
    ? ratio(BigInt(feeBps), 100n) : null;
  const referenceUsd = price ? multiply(tokens, price) : null;
  const differenceUsd = referenceUsd ? subtract(referenceUsd, proceedsUsdc) : null;
  return {
    tokens, proceedsUsdc, referenceUsd, differenceUsd, reportedFee,
    shortfall: referenceUsd && differenceUsd ? percent(differenceUsd, referenceUsd) : null,
    effectivePrice: divide(proceedsUsdc, tokens),
  };
}

function displayMetrics(metrics: ReturnType<typeof quoteRatios>) {
  return {
    proceedsUsdc: formatDecimal(metrics.proceedsUsdc),
    referenceUsd: formatNullable(metrics.referenceUsd),
    tokenQuantity: formatDecimal(metrics.tokens),
    differenceUsd: formatNullable(metrics.differenceUsd),
    shortfallPercent: formatNullable(metrics.shortfall),
    effectiveUsdcPerToken: formatDecimal(metrics.effectivePrice),
    reportedFeePercent: formatNullable(metrics.reportedFee),
    usdPerUsdc: NOMINAL_USD_PER_USDC,
    conversion: 'nominal_parity',
  } as const;
}

export function comparisonShare(proceedsUsdc: string, referenceUsd: string) {
  const quoted = positiveDecimal(proceedsUsdc);
  const reference = positiveDecimal(referenceUsd);
  if (!quoted || !reference) return null;
  const quotedPercent = percent(quoted, reference)!;
  const full = ratio(100n);
  const above = compare(quotedPercent, full) > 0;
  return {
    quotedPercent: formatDecimal(quotedPercent),
    gapPercent: formatDecimal(above ? ratio(0n) : subtract(full, quotedPercent)),
    excessPercent: formatDecimal(above ? subtract(quotedPercent, full) : ratio(0n)),
  };
}

export function ladderPosition(amountAtomic: bigint, decimals: number, reference: string | null) {
  if (!parseU64(amountAtomic.toString()) || !supportedDecimals(decimals)) return null;
  const units = ratio(amountAtomic, 10n ** BigInt(decimals));
  const price = positiveDecimal(reference);
  return { tokens: formatDecimal(units), referenceUsd: price ? formatDecimal(multiply(units, price)) : null };
}

export function quoteMetrics(facts: QuoteFacts | null, decimals: number, referencePriceUsd: string | null) {
  if (!facts || !supportedDecimals(decimals) || !parseU64(facts.inputAtomic) || !parseU64(facts.outputAtomic)
    || facts.outputMint !== USDC_MINT || facts.swapMode !== 'ExactIn' || facts.inputMint === USDC_MINT) return null;
  return displayMetrics(quoteRatios(facts, decimals, positiveDecimal(referencePriceUsd)));
}

type QuoteTimes = Readonly<{ observedAt: string | null; retrievedAt: string; expiresAt: string | null }>;

function ageOfObservation(observation: QuoteTimes, nowMs: number) {
  const retrieved = Date.parse(observation.retrievedAt);
  const observed = observation.observedAt === null ? retrieved : Date.parse(observation.observedAt);
  const expiry = observation.expiresAt === null ? retrieved + QUOTE_MAX_AGE_MS : Date.parse(observation.expiresAt);
  if (![nowMs, retrieved, observed, expiry].every(Number.isFinite)) return null;
  const age = nowMs - retrieved;
  if (age < 0 || observed > nowMs || age > QUOTE_MAX_AGE_MS || nowMs - observed > QUOTE_MAX_AGE_MS
    || nowMs >= expiry) return null;
  return { age, remaining: Math.min(expiry - nowMs, retrieved + QUOTE_MAX_AGE_MS - nowMs,
    observed + QUOTE_MAX_AGE_MS - nowMs), retrieved };
}

export function isCurrentQuote(times: QuoteTimes, nowMs: number) {
  return ageOfObservation(times, nowMs) !== null;
}

export function canReuseQuote(times: QuoteTimes, nowMs: number) {
  const age = ageOfObservation(times, nowMs);
  return age !== null && age.age <= 12_000 && age.remaining >= 10_000;
}

type PriceSnapshot = QuoteTimes & Readonly<{ priceUsd: string }>;
type AnalysisContext = Readonly<{
  analysisId: string;
  mint: string;
  decimals: number;
  customAmountAtomic: bigint;
  supplySlot: bigint;
  poolAddress: string | null;
  settingsKey: string;
  reference: PriceSnapshot | null;
  verification?: QuoteTimes;
}>;

export function analysisKey(context: AnalysisContext) {
  const { analysisId, mint, decimals, customAmountAtomic, supplySlot, poolAddress, settingsKey, reference, verification } = context;
  return JSON.stringify(['solana', mint, decimals, customAmountAtomic.toString(), USDC_MINT, 'ExactIn', supplySlot.toString(), poolAddress,
    settingsKey, analysisId, reference && [reference.priceUsd, reference.observedAt, reference.retrievedAt, reference.expiresAt],
    verification && [verification.observedAt, verification.retrievedAt, verification.expiresAt]]);
}

type Attempt = Readonly<{ amountAtomic: bigint; analysisKey: string; outcome: QuoteOutcome }>;
type ThresholdSample = Readonly<{ position: Rational; shortfall: Rational | null }>;

export function shortfallThreshold(samples: readonly ThresholdSample[]) {
  const ordered = [...samples].sort((a, b) => compare(a.position, b.position));
  const valid = ordered.flatMap((sample, index) => sample.shortfall === null ? [] : [{ ...sample, shortfall: sample.shortfall, index }]);
  const coverage = { attempted: ordered.length, comparable: valid.length };
  if (valid.length < 2) return { status: 'insufficient_points', ...coverage } as const;
  if (ordered.some((sample, index) => index > 0 && compare(sample.position, ordered[index - 1].position) <= 0)) {
    return { status: 'ambiguous', ...coverage } as const;
  }
  const threshold = ratio(10n);
  const signed = valid.map(sample => compare(sample.shortfall, threshold));
  if (signed.every(sign => sign < 0)) return { status: 'below_tested', ...coverage } as const;
  if (signed.every(sign => sign > 0)) return { status: 'above_tested', ...coverage } as const;

  const crossing = signed.findIndex(sign => sign >= 0);
  const right = valid[crossing];
  if (!right || signed.slice(crossing + 1).some(sign => sign <= 0)) {
    return { status: 'ambiguous', ...coverage } as const;
  }
  if (signed[crossing] === 0) return { status: 'observed', positionUsd: formatDecimal(right.position), ...coverage } as const;

  const left = valid[crossing - 1];
  if (!left) return { status: 'ambiguous', ...coverage } as const;
  if (right.index !== left.index + 1) return { status: 'missing_bracket', ...coverage } as const;
  const fraction = divide(subtract(threshold, left.shortfall), subtract(right.shortfall, left.shortfall));
  const estimate = add(left.position, multiply(fraction, subtract(right.position, left.position)));
  return { status: 'interpolated', positionUsd: formatDecimal(estimate),
    bracketUsd: [formatDecimal(left.position), formatDecimal(right.position)] as const, ...coverage } as const;
}

export function evaluateQuoteCohort(context: AnalysisContext, attempts: readonly Attempt[], nowMs: number) {
  const expected = analysisKey(context);
  const comparisonExpired = !!context.reference && (!isCurrentQuote(context.reference, nowMs)
    || (!!context.verification && !isCurrentQuote(context.verification, nowMs)));
  const reference = context.reference && !comparisonExpired ? positiveDecimal(context.reference.priceUsd) : null;
  const points = [...attempts].sort((a, b) => a.amountAtomic < b.amountAtomic ? -1 : a.amountAtomic > b.amountAtomic ? 1 : 0).map(attempt => {
    const { outcome, amountAtomic } = attempt;
    if (attempt.analysisKey !== expected || !supportedDecimals(context.decimals) || !isU64(amountAtomic) || amountAtomic === 0n) {
      return { amountAtomic, status: 'incompatible' as const, metrics: null };
    }
    if (outcome.status === 'identity' && (outcome.data.mint !== context.mint || parseU64(outcome.data.amountAtomic) !== amountAtomic)) {
      return { amountAtomic, status: 'incompatible' as const, metrics: null };
    }
    if (outcome.status === 'identity' && (!outcome.retrievedAt || !isCurrentQuote({ ...outcome, retrievedAt: outcome.retrievedAt }, nowMs))) {
      return { amountAtomic, status: 'stale' as const, metrics: null };
    }
    if (outcome.status !== 'ok') return { amountAtomic, status: outcome.status, metrics: null };
    if (outcome.data.inputMint !== context.mint || context.mint === USDC_MINT || parseU64(outcome.data.inputAtomic) !== amountAtomic
      || !parseU64(outcome.data.outputAtomic) || outcome.data.outputMint !== USDC_MINT || outcome.data.swapMode !== 'ExactIn') {
      return { amountAtomic, status: 'incompatible' as const, metrics: null };
    }
    if (!isCurrentQuote(outcome, nowMs)) {
      return { amountAtomic, status: 'stale' as const, metrics: null, retrieved: Date.parse(outcome.retrievedAt) };
    }
    return { amountAtomic, status: 'ok' as const, metrics: quoteRatios(outcome.data, context.decimals, reference),
      retrieved: Date.parse(outcome.retrievedAt), route: JSON.stringify([outcome.data.router, outcome.data.route]) };
  });
  const valid = points.flatMap(point => point.metrics === null ? [] : [point]);
  const times = points.flatMap(point => typeof point.retrieved === 'number' && Number.isFinite(point.retrieved) ? [point.retrieved] : []);
  const spanMs = times.length ? Math.max(...times) - Math.min(...times) : null;
  const compatible = !points.some(point => point.status === 'incompatible' || point.status === 'stale')
    && (spanMs === null || spanMs <= QUOTE_MAX_AGE_MS)
    && points.every((point, index) => index === 0 || point.amountAtomic > points[index - 1].amountAtomic);
  const baseline = compatible && valid.length >= 2 ? valid[0].metrics.effectivePrice : null;
  const chart = points.map(point => ({
    amountAtomic: point.amountAtomic.toString(), status: point.status,
    metrics: point.metrics ? displayMetrics(point.metrics) : null,
    degradationPercent: point.metrics && baseline
      ? formatNullable(percent(subtract(baseline, point.metrics.effectivePrice), baseline)) : null,
  }));
  const state = valid.length >= 2 ? 'multiple' : valid.length === 1 ? 'single'
    : points.length > 0 && points.every(point => point.status === 'no_route') ? 'no_route'
      : points.length === 1 && points[0].status === 'identity' ? 'identity' : 'unavailable';
  const threshold = !compatible ? { status: 'incompatible_cohort' as const }
    : !reference ? { status: 'reference_unavailable' as const }
      : shortfallThreshold(points.map(point => ({
        position: multiply(ratio(point.amountAtomic, 10n ** BigInt(context.decimals)), reference),
        shortfall: point.metrics?.shortfall ?? null,
      })));
  return { state, points: chart, spanMs, comparisonExpired, routesDiffer: new Set(valid.map(point => point.route)).size > 1, threshold };
}
