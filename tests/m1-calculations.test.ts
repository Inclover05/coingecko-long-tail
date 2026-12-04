import Decimal from 'decimal.js';
import { expect, it } from 'vitest';
import { normalizeJupiterOrder, quoteIntent } from '../src/lib/contracts/jupiter-order';
import { parseDecimal } from '../src/lib/math/exact';
import { summarizeLiquidity } from '../src/lib/math/liquidity';
import { orientPool } from '../src/lib/math/pools';
import { normalizePosition, outsideKnownVaults, planQuoteLadder, projectPositionUnit } from '../src/lib/math/position';
import { evaluateQuoteCohort, quoteMetrics, shortfallThreshold } from '../src/lib/math/quote';
import { continuousStress, validateIntegerScenarios } from '../src/lib/math/stress';
import { summarizeTrades } from '../src/lib/math/trades';
import { activeTransferFee } from '../src/lib/solana/epoch';
import { stressEligibility } from '../src/lib/solana/stress-eligibility';
import { TOKEN_2022_PROGRAM, U64_MAX, USDC_MINT } from '../src/lib/solana/validation';
import { attempt, completePage, context, event, iso, mint, now, order, pool, quote, referenceStress, routedIntent,
  snapshot, stressCandidate, target, vaultA, vaultB, window } from './m1-fixtures';

const usd = (value: string) => ({ unit: 'usd' as const, value });
const token = (value: string) => ({ unit: 'token' as const, value });
const verifiedVault = (address: string, balanceAtomic: bigint) => ({ ...snapshot, mint: target, address, balanceAtomic, verified: true });
const usdc = (whole: bigint) => whole * 1_000_000n;
const round12 = (value: string | null | undefined) => value == null ? value : new Decimal(value).toFixed(12);
const sample = (position: string, shortfall: string | null) => ({ position: parseDecimal(position)!, shortfall: parseDecimal(shortfall) });
const trade = (id: string, volumeUsd: string, extra: Partial<{ fromMint: string | null; toMint: string | null;
  sender: string | null; anomalous: boolean | null }> = {}) => ({
  ...event(id, 1000), fromMint: null, toMint: null, sender: null, anomalous: null, volumeUsd, ...extra,
});

it('C01 normalizes the requested USD value exactly', () => {
  expect(normalizePosition(usd('500'), mint(6, 2_000_000_000_000n), '0.00025')).toMatchObject({
    status: 'ok', amountAtomic: 2_000_000_000_000n, tokenQuantity: '2000000', referenceUsd: '500',
  });
});

it('C02 recomputes reference value from floored atomic amount', () => {
  expect(normalizePosition(usd('1'), mint(2), '3')).toMatchObject({
    amountAtomic: 33n, tokenQuantity: '0.33', referenceUsd: '0.99', roundingLoss: '0.01',
  });
});

it('C03 retains atomic precision above the JS safe integer', () => {
  expect(normalizePosition(token('9007199.254740993'), mint(9), null)).toMatchObject({ amountAtomic: 9_007_199_254_740_993n });
});

it('C04 rejects above-supply and above-u64 intents', () => {
  expect(quoteIntent(mint(0, 1000n), 1001n)).toEqual({ status: 'invalid', reason: 'over_supply' });
  expect(quoteIntent(mint(), 18_446_744_073_709_551_616n)).toEqual({ status: 'invalid', reason: 'u64_overflow' });
});

it('C05 reports the outside-known-vault bound separately from supply', () => {
  const first = verifiedVault(vaultA, 800n);
  expect(normalizePosition(token('200'), mint(0, 1000n), '1', [first, first, verifiedVault(vaultB, 50n)]))
    .toMatchObject({ amountAtomic: 200n, outsideKnownVaultsAtomic: 150n, exceedsOutsideKnownVaults: true });
});

it('C06 rejects unknown precision and zero floor and withholds an inconsistent bound', () => {
  expect(outsideKnownVaults(mint(0, 1000n), [verifiedVault(vaultA, 1001n)])).toBeNull();
  expect(normalizePosition(token('1'), mint(null), null)).toEqual({ status: 'invalid', reason: 'unverified_decimals' });
  expect(normalizePosition(usd('1'), mint(), '2')).toEqual({ status: 'invalid', reason: 'invalid_amount' });
});

it('C07 calculates signed USD difference and valuation shortfall', () => {
  const result = quote(500n, usdc(380n));
  expect(result.status).toBe('ok');
  expect(quoteMetrics(result.data, 0, '1')).toMatchObject({
    proceedsUsdc: '380', referenceUsd: '500', differenceUsd: '120', shortfallPercent: '24', usdPerUsdc: '1',
  });
});

it('C08 preserves a negative valuation shortfall', () => {
  const result = quote(100n, usdc(102n));
  expect(quoteMetrics(result.data, 0, '1')).toMatchObject({ differenceUsd: '-2', shortfallPercent: '-2' });
});

it('C09 measures degradation against the smallest comparable accepted quote', () => {
  const result = evaluateQuoteCohort(context, [attempt(1000n, quote(1000n, usdc(800n))), attempt(100n, quote(100n, usdc(99n)))], now);
  expect(result.points[0].degradationPercent).toBe('0');
  expect(round12(result.points[1].degradationPercent)).toBe('19.191919191919');
});

it('C10 interpolates inside the adjacent bracket', () => {
  expect(shortfallThreshold([sample('1000', '4'), sample('5000', '12')]))
    .toMatchObject({ status: 'interpolated', positionUsd: '4000', bracketUsd: ['1000', '5000'] });
});

it('C11 rejects a reversal, a missing bracket and stale samples', () => {
  expect(shortfallThreshold([sample('1000', '4'), sample('5000', '12'), sample('25000', '7')]).status).toBe('ambiguous');
  expect(shortfallThreshold([sample('1000', '4'), sample('2000', null), sample('5000', '12')]).status).toBe('missing_bracket');
  const result = evaluateQuoteCohort(context, [
    attempt(100n, quote(100n, usdc(96n), now - 30_001)), attempt(500n, quote(500n, usdc(440n))),
  ], now);
  expect(result.threshold.status).toBe('incompatible_cohort');
  expect(result.points[0]).toMatchObject({ status: 'stale', metrics: null });
});

it('C12 preserves confirmed no-route and throttled failures without zero proceeds', () => {
  const responses = [
    normalizeJupiterOrder(routedIntent(100n), { status: 'response', httpStatus: 400, body: { error: 'Insufficient liquidity' } }, iso(now)),
    normalizeJupiterOrder(routedIntent(500n), { status: 'response', httpStatus: 429, body: null }, iso(now)),
    normalizeJupiterOrder(routedIntent(1000n), { status: 'response', httpStatus: 429, body: null }, iso(now)),
  ];
  const result = evaluateQuoteCohort(context, [attempt(100n, responses[0]), attempt(500n, responses[1]), attempt(1000n, responses[2])], now);
  expect(result.state).toBe('unavailable');
  expect(result.points.map(point => [point.status, point.metrics])).toEqual([['no_route', null], ['throttled', null], ['throttled', null]]);
  expect(result.threshold).toMatchObject({ status: 'insufficient_points', comparable: 0 });
});

it('C13 orients indexed reserves by target mint', () => {
  expect(orientPool(target, { mint: USDC_MINT, indexedUsd: '100', nativeAmount: '100' },
    { mint: target, indexedUsd: '900', nativeAmount: '2' }, '1010', true))
    .toMatchObject({ output: { mint: USDC_MINT }, outputSharePercent: '10', indexedTvlUsd: '1010' });
});

it('C14 partitions observed trade volume by anomaly classification', () => {
  expect(summarizeTrades(target, window, completePage, [
    trade('a', '10', { anomalous: true }), trade('b', '70', { anomalous: false }), trade('c', '20'),
  ])).toMatchObject({ observedVolumeUsd: '100', anomalyPercent: { flagged: '10', unflagged: '70', unknown: '20' } });
});

it('C15 separates classified direction from total volume coverage', () => {
  expect(summarizeTrades(target, window, completePage, [
    trade('a', '60', { fromMint: USDC_MINT, toMint: target }), trade('b', '20', { fromMint: target, toMint: USDC_MINT }), trade('c', '20'),
  ])).toMatchObject({ directionPercent: { buy: '75', imbalance: '50', classifiedCoverage: '80', unknownCoverage: '20' } });
});

it('C16 reports signed native liquidity flow and leaves an empty feed unavailable', () => {
  const result = summarizeLiquidity(pool, target, window, { status: 'indexed', pagination: completePage, rows: [
    { ...event('a', 1000), poolAddress: pool, kind: 'add', legs: [{ mint: target, nativeAmount: '3' }] },
    { ...event('b', 2000), poolAddress: pool, kind: 'remove', legs: [{ mint: target, nativeAmount: '1' }] },
  ] });
  expect(result).toMatchObject({ netNative: '2', addedNative: '3', removedNative: '1' });
  expect(summarizeLiquidity(pool, target, window, { status: 'indexed', pagination: completePage, rows: [] }))
    .toMatchObject({ status: 'empty', netNative: null });
});

it('C17 calculates the continuous reference baseline in native units', () => {
  expect(continuousStress(referenceStress, 0)).toMatchObject({ status: 'reference', baselineNative: '9', stressedNative: '9' });
});

it('C18 applies a 5000 bps reserve shock to both sides', () => {
  const result = continuousStress(referenceStress, 5000);
  expect(result).toMatchObject({ status: 'reference', stressedNative: '8.25' });
  expect(round12(result.status === 'reference' ? result.reductionPercent : null)).toBe('8.333333333333');
});

it('C19 suppresses unsupported modes, fees and out-of-vault output', () => {
  expect(stressEligibility({ ...stressCandidate, collectFeeMode: 1 })).toBe('unsupported_pool');
  expect(stressEligibility({ ...stressCandidate, fee: { ...stressCandidate.fee, scheduler: 'dynamic' } })).toBe('unsupported_fee');
  expect(continuousStress({ ...referenceStress, physicalOutputAtomic: 8_000_000_000n }, 5000))
    .toEqual({ status: 'unavailable', reason: 'vault_bound' });
});

it('C20 keeps zero-shock native output and missing indicative USD separate', () => {
  expect(continuousStress(referenceStress, 0))
    .toEqual({ status: 'reference', baselineNative: '9', stressedNative: '9', reductionPercent: '0', indicativeUsd: null });
});

it('C21 reports unknown flags and computes sender coverage from known senders', () => {
  expect(summarizeTrades(target, window, completePage, [
    trade('a', '40', { anomalous: false, sender: vaultA }), trade('b', '60'),
  ])).toMatchObject({ distinctReportedSenders: 1, anomalyPercent: { unknown: '60' },
    senderPercent: { topFive: '100', knownCoverage: '40' } });
});

it('C22 projects a round trip from the original atomic position and fixed reference', () => {
  const original = normalizePosition(usd('1'), mint(2), '3');
  expect(original.status).toBe('ok');
  if (original.status !== 'ok') throw new Error('Expected a normalized position');
  const tokenView = projectPositionUnit(original, 'token');
  const usdView = projectPositionUnit(tokenView.position, 'usd');
  expect(tokenView.value).toBe('0.33');
  expect(usdView.value).toBe('0.99');
  expect(usdView.position).toBe(original);
  expect(usdView.position.amountAtomic).toBe(33n);
});

it('C23 rejects a partial fill even when provider output is positive', () => {
  const partial = normalizeJupiterOrder(routedIntent(100n), { status: 'response', httpStatus: 200, body: order(99n, usdc(98n)) }, iso(now));
  expect(partial).toMatchObject({ status: 'partial', data: null, reasonCode: 'INPUT_AMOUNT_MISMATCH' });
  expect(evaluateQuoteCohort(context, [attempt(100n, partial)], now).points[0].metrics).toBeNull();
});

it('C24 distinguishes single quote, below tested range and an exact observed threshold', () => {
  const single = evaluateQuoteCohort(context, [attempt(100n, quote(100n, usdc(96n)))], now);
  expect(single).toMatchObject({ state: 'single', threshold: { status: 'insufficient_points' } });
  expect(shortfallThreshold([sample('100', '4'), sample('200', '9')]).status).toBe('below_tested');
  expect(shortfallThreshold([sample('100', '4'), sample('200', '10'), sample('300', '11')]))
    .toMatchObject({ status: 'observed', positionUsd: '200' });
});

it('C25 selects the canonical USDC identity branch without producing a Jupiter intent', () => {
  expect(quoteIntent(mint(6, 1000n, USDC_MINT), 100n)).toEqual({ status: 'identity', amountAtomic: 100n });
});

it('C26 suppresses verified stress for B to A', () => {
  expect(stressEligibility({ ...stressCandidate, requestedMint: target, requestedOutputMint: USDC_MINT })).toBe('unsupported_direction');
});

it('C27 selects the fee schedule at the epoch boundary and suppresses model eligibility', () => {
  const config = { older: { epoch: 0n, basisPoints: 25, maximumFeeAtomic: 1000n },
    newer: { epoch: 200n, basisPoints: 100, maximumFeeAtomic: 2000n } };
  const before = activeTransferFee(TOKEN_2022_PROGRAM, ['transferFeeConfig'], config, 199n);
  const after = activeTransferFee(TOKEN_2022_PROGRAM, ['transferFeeConfig'], config, 200n);
  expect(before).toEqual({ status: 'present', active: { epoch: 0n, basisPoints: 25, maximumFeeAtomic: 1000n } });
  expect(after).toEqual({ status: 'present', active: { epoch: 200n, basisPoints: 100, maximumFeeAtomic: 2000n } });
  expect(stressEligibility({ ...stressCandidate, mintA: { ...stressCandidate.mintA, program: TOKEN_2022_PROGRAM, transferFee: after } }))
    .toBe('unsupported_mint');
});

it('C28 retains distinct events sharing a transaction and deduplicates an exact event ID', () => {
  expect(summarizeTrades(target, window, completePage, [trade('a', '5'), trade('b', '7'), trade('a', '5')]))
    .toMatchObject({ observedVolumeUsd: '12', coverage: { rows: 3, retained: 2, duplicates: 1 } });
});

it('C29 preserves optional fee bps separately and rejects ExactOut', () => {
  const body = { ...order(100n, usdc(96n)), feeBps: 50, feeMint: USDC_MINT };
  const exactIn = normalizeJupiterOrder(routedIntent(100n), { status: 'response', httpStatus: 200, body }, iso(now));
  expect(exactIn).toMatchObject({ status: 'ok', data: { outputAtomic: '96000000', feeBps: 50, feeMint: USDC_MINT } });
  expect(quoteMetrics(exactIn.data, 0, '1')).toMatchObject({ reportedFeePercent: '0.5', proceedsUsdc: '96', shortfallPercent: '4' });
  expect(normalizeJupiterOrder(routedIntent(100n), { status: 'response', httpStatus: 200, body: { ...body, swapMode: 'ExactOut' } }, iso(now)))
    .toMatchObject({ status: 'unavailable', data: null, reasonCode: 'INVALID_QUOTE' });
});

it('C30 permits fluctuation below threshold and interpolates within the observed bracket', () => {
  const { threshold: result, points } = evaluateQuoteCohort(context, [
    attempt(250n, quote(250n, 248_950_000n)), attempt(1000n, quote(1000n, 995_900_000n)),
    attempt(5000n, quote(5000n, usdc(4875n))), attempt(25_000n, quote(25_000n, usdc(22_000n))),
  ], now);
  expect(points.map(point => point.metrics?.shortfallPercent)).toEqual(['0.42', '0.41', '2.5', '12']);
  expect(result).toMatchObject({ status: 'interpolated', bracketUsd: ['5000', '25000'] });
  expect(round12('positionUsd' in result ? result.positionUsd : null)).toBe('20789.473684210526');
});

it('C31 accepts 18 decimal places and rejects unsupported precision before intent', () => {
  expect(normalizePosition(token('0.000000000000000001'), mint(18), null)).toMatchObject({ amountAtomic: 1n });
  expect(quoteIntent(mint(19), 1n)).toEqual({ status: 'invalid', reason: 'unsupported_precision' });
});

it('C32 checks cohort span and each timestamp at evaluation', () => {
  const series = [
    attempt(100n, quote(100n, usdc(96n), now - 29_000)), attempt(500n, quote(500n, usdc(440n), now - 1000)),
  ];
  expect(evaluateQuoteCohort(context, series, now)).toMatchObject({ spanMs: 28_000, threshold: { status: 'interpolated', positionUsd: '400' } });
  expect(evaluateQuoteCohort(context, series, now + 2000)).toMatchObject({
    spanMs: 28_000, points: [{ status: 'stale', metrics: null }, { status: 'ok' }], threshold: { status: 'incompatible_cohort' },
  });
});

it('C33 permits equal integer outputs and rejects increases or physical output violations', () => {
  const series = (values: bigint[]) => values.map((netAtomic, index) => ({ shockBps: index * 1000, netAtomic, grossAtomic: netAtomic }));
  expect(validateIntegerScenarios(referenceStress, series([100n, 100n, 99n]))).toBe(true);
  expect(validateIntegerScenarios(referenceStress, series([100n, 101n, 99n]))).toBe(false);
  expect(validateIntegerScenarios({ ...referenceStress, physicalOutputAtomic: 99n }, series([100n]))).toBe(false);
});

it('C34 deduplicates the custom preset and adds a fourth size in bounded order', () => {
  const result = planQuoteLadder(usd('1000'), mint(0, U64_MAX), '1');
  expect(result.requests.map(request => request.amountAtomic)).toEqual([1000n, 250n, 5000n, 25_000n]);
  expect(result.skipped).toContainEqual({ kind: 'usd_preset', presetUsd: '1000', amountAtomic: 1000n, reason: 'duplicate' });
});
