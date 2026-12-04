import { describe, expect, it } from 'vitest';
import { epochSchedule, evidenceInput, marketInput, marketResult, mintSnapshotFromWire, positionInput, quoteInput,
  searchInput, searchResult, transferFee } from '../src/lib/contracts/analysis';
import { observation, timestamp } from '../src/lib/contracts/common';
import { evidenceResult } from '../src/lib/contracts/evidence';
import { normalizeJupiterOrder, quoteIntent } from '../src/lib/contracts/jupiter-order';
import { quoteOutcome, quoteResult } from '../src/lib/contracts/quote';
import { formatDecimal, parseDecimal } from '../src/lib/math/exact';
import { rpcSupplyShare, summarizeHolders } from '../src/lib/math/holders';
import { summarizeLiquidity } from '../src/lib/math/liquidity';
import { orientPool } from '../src/lib/math/pools';
import { normalizePosition, outsideKnownVaults, planQuoteLadder } from '../src/lib/math/position';
import { analysisKey, canReuseQuote, evaluateQuoteCohort, isCurrentQuote, shortfallThreshold } from '../src/lib/math/quote';
import { continuousStress, scaledReserves } from '../src/lib/math/stress';
import { summarizeTrades } from '../src/lib/math/trades';
import { activeTransferFee, epochAtSlot, epochFromConfirmedInterval } from '../src/lib/solana/epoch';
import { stressEligibility } from '../src/lib/solana/stress-eligibility';
import { parseU64, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, U64_MAX, USDC_MINT } from '../src/lib/solana/validation';
import { attempt, context, event, iso, mint, now, order, pool, quote, referenceStress, routedIntent, snapshot,
  stressCandidate, target, vaultA, vaultB, window } from './m1-fixtures';

const retrievedAt = iso(now - 1000);
const expiresAt = iso(now + 29_000);
const observedAt = null;
const metadata = { retrievedAt, expiresAt, observedAt };
const unavailable = { source: 'coingecko', status: 'unavailable', data: null, retrievedAt: null, expiresAt: null, observedAt };
const indexed = { source: 'coingecko', status: 'ok', ...metadata };
const baseQuoteInput = { mint: target, amountAtomic: '100', analysisId: 'synthetic-1' };

describe('Strict wire contracts', () => {
  it('accepts only the bounded route keys and rejects client authority and invalid identities', () => {
    expect(marketInput.safeParse({ mint: target, poolAddress: pool }).success).toBe(true);
    expect(marketInput.safeParse({ mint: target, decimals: 6 }).success).toBe(false);
    expect(marketInput.safeParse({ mint: '0'.repeat(44) }).success).toBe(false);
    expect(evidenceInput.safeParse({ mint: target, poolAddress: pool, analysisId: 'evidence-1' }).success).toBe(true);
    expect(evidenceInput.safeParse({ mint: target, poolAddress: pool, analysisId: 'evidence-1', page: 2 }).success).toBe(false);
    expect(quoteInput.safeParse({ ...baseQuoteInput, outputMint: USDC_MINT }).success).toBe(false);
    expect(quoteInput.safeParse({ ...baseQuoteInput, analysisId: 'line\n' }).success).toBe(false);
    expect(searchInput.safeParse({ query: 's'.repeat(100) }).success).toBe(true);
    expect(searchInput.safeParse({ query: 's'.repeat(101) }).success).toBe(false);
    expect(searchResult.safeParse(unavailable).success).toBe(true);
  });

  it('rejects noncanonical u64 values and invalid input bounds', () => {
    for (const amount of [0, 100, '0', '01', '-1', '1e2', '1.0', '1\n', '18446744073709551616']) {
      expect(quoteInput.safeParse({ ...baseQuoteInput, amountAtomic: amount }).success, String(amount)).toBe(false);
    }
    expect(quoteInput.safeParse({ ...baseQuoteInput, amountAtomic: U64_MAX.toString() }).success).toBe(true);
    expect(parseU64(U64_MAX.toString())).toBe(U64_MAX);
    expect(parseU64('1\n')).toBeNull();
    for (const value of ['0.0', '1\n', '1e2', '.1', '1,000', '1'.repeat(61), '0'.repeat(100) + '1', '0.000000001']) {
      expect(positionInput.safeParse({ unit: 'usd', value }).success, value).toBe(false);
    }
    expect(positionInput.safeParse({ unit: 'usd', value: '0.00000001' }).success).toBe(true);
  });

  it('preserves exact wire quantities and independent market fields', () => {
    const authority = { status: 'unknown', address: null };
    const identity = { mint: target, program: TOKEN_PROGRAM, decimals: 18, supplyAtomic: U64_MAX.toString(),
      slot: '9007199254740993', commitment: 'confirmed', mintAuthority: authority, freezeAuthority: authority,
      extensions: [], transferFee: { status: 'absent' } };
    const baseline = { mint: target, identity: { ...indexed, source: 'solana', data: identity },
      referencePrice: unavailable, pools: unavailable, selectedPool: unavailable,
      knownVaults: unavailable, stress: unavailable, outputReferencePrice: unavailable };
    const result = marketResult.parse(JSON.parse(JSON.stringify(baseline)));
    expect(mintSnapshotFromWire(result.identity.data!)).toMatchObject({ slot: 9_007_199_254_740_993n, supplyAtomic: U64_MAX });
    expect(result.referencePrice.data).toBeNull();
    expect(marketResult.safeParse({ ...baseline, referencePrice: { ...indexed, data: { mint: USDC_MINT, priceUsd: '1' } } }).success).toBe(false);
    expect(marketResult.safeParse({ ...baseline, identity: { ...baseline.identity, data: { ...identity, slot: 10 } } }).success).toBe(false);
  });

  it('validates observation chronology and disallows a value on failure', () => {
    const schema = observation(timestamp);
    expect(schema.safeParse({ ...indexed, data: retrievedAt }).success).toBe(true);
    expect(schema.safeParse({ ...indexed, data: retrievedAt, expiresAt: iso(now - 2000) }).success).toBe(false);
    expect(schema.safeParse({ ...unavailable, data: retrievedAt }).success).toBe(false);
    expect(schema.safeParse({ ...unavailable, retryAfterSeconds: 2 }).success).toBe(false);
    expect(schema.safeParse({ ...unavailable, status: 'throttled', retryAfterSeconds: 2 }).success).toBe(true);
    expect(schema.safeParse({ ...indexed, data: retrievedAt, coverage: {
      complete: true, requestedFrom: iso(now - 1000), requestedTo: iso(now), observedFrom: iso(now - 1001), observedTo: iso(now),
    } }).success).toBe(false);
  });
});

describe('Pure input to quote cohort', () => {
  it('rounds only after a token user explicitly opts in and handles missing price without using zero', () => {
    expect(normalizePosition({ unit: 'token', value: '1.009' }, mint(2), null)).toMatchObject({ reason: 'input_precision' });
    expect(normalizePosition({ unit: 'token', value: '1.009', roundDown: true }, mint(2), null))
      .toMatchObject({ amountAtomic: 100n, roundingLoss: '0.009', referenceUsd: null });
    for (const price of [null, '0', '-1', 'NaN', '1e999', '1\n']) {
      expect(normalizePosition({ unit: 'usd', value: '1' }, mint(), price)).toMatchObject({ reason: 'price_unavailable' });
    }
    expect(formatDecimal(parseDecimal('1e-24')!)).toBe('0.000000000000000000000001');
    expect(quoteIntent(mint(0, 0n), 1n)).toMatchObject({ status: 'invalid', reason: 'invalid_supply' });
  });

  it('uses bounded token multiples without reference and falls back to verified supply fractions', () => {
    expect(planQuoteLadder({ unit: 'token', value: '10' }, mint(0, 19n), null).requests.map(row => row.amountAtomic))
      .toEqual([10n, 2n, 5n]);
    const verified = { ...snapshot, address: vaultA, mint: target, verified: true, balanceAtomic: 380n };
    const ladder = planQuoteLadder({ unit: 'usd', value: '100' }, mint(0, 500n), '1', [verified]);
    expect(ladder.requests.map(row => row.amountAtomic)).toEqual([100n, 250n, 1n, 6n]);
    expect(outsideKnownVaults(mint(0, 500n), [{ ...verified, slot: snapshot.slot - 1n }])).toBeNull();
    expect(outsideKnownVaults(mint(0, 500n), [verified, { ...verified, balanceAtomic: 381n }])).toBeNull();
  });

  it('composes strict input, mint bounds, typed provider facts, serialized output and cohort evaluation', () => {
    const input = quoteInput.parse(baseQuoteInput);
    const amount = parseU64(input.amountAtomic)!;
    const intent = quoteIntent(mint(), amount);
    expect(intent.status).toBe('routed');
    if (intent.status !== 'routed') throw new Error('Expected routed test intent');
    const raw = { ...order(amount, 99_000_000n), priceImpact: '-0.25', priceImpactPct: '0.5', slippageBps: 80,
      feeBps: 50, requestId: 'opaque-provider-value', routePlan: [
        { bps: 10_000, swapInfo: { inputMint: target, outputMint: USDC_MINT, label: 'Synthetic AMM', ammKey: pool, extra: 'discard' } },
        { swapInfo: { inputMint: 'invalid', outputMint: USDC_MINT } },
      ] };
    const result = normalizeJupiterOrder(intent, { status: 'response', httpStatus: 200, body: raw }, retrievedAt);
    const wire = quoteResult.parse(JSON.parse(JSON.stringify({ analysisId: input.analysisId, result })));
    expect(wire.result.data).toEqual({ swapMode: 'ExactIn', inputMint: target, outputMint: USDC_MINT, inputAtomic: '100',
      outputAtomic: '99000000', router: 'metis', priceImpactPercent: '-0.25', feeBps: 50, slippageBps: 80,
      route: [{ inputMint: target, outputMint: USDC_MINT, label: 'Synthetic AMM', ammKey: pool, bps: 10_000 }],
    });
    const thin = quote(500n, 440_000_000n);
    const cohort = evaluateQuoteCohort(context, [attempt(amount, wire.result), attempt(500n, thin)], now);
    expect(cohort).toMatchObject({ state: 'multiple', routesDiffer: true, threshold: { status: 'interpolated' } });
    expect(cohort.points[0].metrics).toMatchObject({ proceedsUsdc: '99', shortfallPercent: '1' });
    const mixed = evaluateQuoteCohort(context, [attempt(amount, wire.result),
      { ...attempt(500n, thin), analysisKey: analysisKey({ ...context, settingsKey: 'other' }) }], now);
    expect(mixed.threshold.status).toBe('incompatible_cohort');
  });

  it('classifies stale RFQ, unknown expiry, provider errors, rate limits and timeouts independently', () => {
    const normalize = (raw: unknown, httpStatus = 200) =>
      normalizeJupiterOrder(routedIntent(100n), { status: 'response', httpStatus, body: raw }, retrievedAt);
    const raw = order(100n, 99_000_000n);
    expect(normalize({ ...raw, router: 'jupiterz', expireAt: retrievedAt })).toMatchObject({ status: 'stale', data: null });
    expect(normalize({ ...raw, router: 'jupiterz' })).toMatchObject({ status: 'unavailable', reasonCode: 'INVALID_OR_UNKNOWN_EXPIRY' });
    expect(normalize({ ...raw, router: 'iris' })).toMatchObject({ status: 'unavailable', reasonCode: 'INVALID_OR_UNKNOWN_EXPIRY' });
    expect(normalize({ ...raw, router: 'jupiterz', expireAt: iso(now + 12_000) })).toMatchObject({ status: 'ok', expiresAt: iso(now + 12_000) });
    expect(normalize({ ...raw, priceImpactPct: '0.005' })).toMatchObject({ status: 'ok', data: { priceImpactPercent: '0.5' } });
    for (const fields of [{ outputMint: target }, { outAmount: '0' }, { transaction: 'synthetic-payload' }, { taker: target }, { errorCode: 1 }]) {
      expect(normalize({ ...raw, ...fields })).toMatchObject({ status: 'unavailable', data: null });
    }
    expect(normalize({ error: 'unknown failure' }, 400)).toMatchObject({ status: 'unavailable', data: null });
    expect(normalize(null, 429)).toMatchObject({ status: 'throttled', data: null });
    expect(quoteOutcome.safeParse(normalize(null, 429)).success).toBe(true);
    expect(normalizeJupiterOrder(routedIntent(100n), { status: 'timeout' }, retrievedAt))
      .toMatchObject({ status: 'unavailable', data: null, reasonCode: 'TIMEOUT' });
  });

  it('enforces inclusive cache age and remaining-time limits independently of current display', () => {
    const times = { retrievedAt: iso(now - 12_000), observedAt: null, expiresAt: iso(now + 10_000) };
    expect(canReuseQuote(times, now)).toBe(true);
    expect(canReuseQuote({ ...times, retrievedAt: iso(now - 12_001) }, now)).toBe(false);
    expect(canReuseQuote({ ...times, expiresAt: iso(now + 9999) }, now)).toBe(false);
    expect(isCurrentQuote(times, now + 9999)).toBe(true);
    expect(isCurrentQuote(times, now + 10_000)).toBe(false);
    expect(isCurrentQuote({ ...times, observedAt: iso(now - 30_001) }, now)).toBe(false);
    const result = evaluateQuoteCohort({ ...context, reference: null },
      [{ ...attempt(100n, quote(100n, 99_000_000n)), analysisKey: analysisKey({ ...context, reference: null }) }], now);
    expect(result).toMatchObject({ state: 'single', threshold: { status: 'reference_unavailable' },
      points: [{ metrics: { proceedsUsdc: '99', referenceUsd: null, shortfallPercent: null } }] });
  });

  it('suppresses flat thresholds and never extrapolates an above-range sample', () => {
    const point = (position: string, shortfall: string) => ({ position: parseDecimal(position)!, shortfall: parseDecimal(shortfall) });
    expect(shortfallThreshold([point('1', '9'), point('2', '10'), point('3', '10')]).status).toBe('ambiguous');
    expect(shortfallThreshold([point('1', '11'), point('2', '12')]).status).toBe('above_tested');
  });
});

describe('Evidence and Solana snapshots', () => {
  it('matches exact indexed sides, keeps missing sides null and records an indexed TVL discrepancy', () => {
    const a = { mint: target, nativeAmount: '10', indexedUsd: '3' };
    const b = { mint: USDC_MINT, nativeAmount: '4', indexedUsd: '4' };
    expect(orientPool(target, a, b, '10', true)).toMatchObject({ indexedTvlDifferenceUsd: '3' });
    expect(orientPool(target, a, { ...b, indexedUsd: null }, '10', true)).toMatchObject({ outputSharePercent: null });
    expect(orientPool(pool, a, b, '10', true)).toBeNull();
  });

  it('calculates top five over known volume and tracks truncation, exclusions and uncertain identifiers', () => {
    const known = [vaultA, vaultB, pool, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, USDC_MINT];
    const rows = known.map((sender, index) => ({ ...event(String(index), 1000), sender, fromMint: USDC_MINT, toMint: target,
      volumeUsd: '10', anomalous: false }));
    const result = summarizeTrades(target, window, { pages: 3, end: 'truncated' }, [
      ...rows, { ...rows[0], eventId: null, volumeUsd: '40', sender: null }, { ...rows[1], occurredAtMs: window.startMs - 1 },
      { ...rows[2], eventId: 'invalid-volume', volumeUsd: '0' },
    ]);
    expect(result).toMatchObject({ status: 'partial', validVolumeRows: 7, invalidVolumeRows: 1, distinctReportedSenders: 6,
      senderPercent: { knownCoverage: '60' }, coverage: {
        pages: 3, rows: 9, retained: 8, excluded: 1, uncertainEventIds: 1, complete: false, termination: 'truncated',
      } });
    if (result.status !== 'partial') throw new Error('Expected covered trade aggregation');
    expect(result.senderPercent.topFive?.slice(0, 14)).toBe('83.33333333333');
    expect(evidenceResult.safeParse({ analysisId: 'synthetic-1', mint: target, poolAddress: pool,
      trades: { ...indexed, status: 'partial', data: result }, holders: unavailable, liquidity: unavailable, vaultTags: unavailable,
    }).success).toBe(true);
  });

  it('keeps holder entity types, verification and denominators separate', () => {
    const tags = [{ mint: target, address: vaultA, verifiedAuthority: vaultB }];
    const holders = summarizeHolders(target, [
      { rank: 1, address: vaultA, entityKind: 'token_account', entityId: 'vault', supplyPercent: '10' },
      { rank: 2, address: vaultB, entityKind: 'owner', entityId: 'authority', supplyPercent: '20' },
      { rank: 3, address: pool, entityKind: 'unknown', entityId: null, supplyPercent: '30' },
      { rank: 4, address: TOKEN_PROGRAM, entityKind: 'unknown', entityId: null, supplyPercent: '140' },
    ], tags);
    expect(holders).toMatchObject({ status: 'partial', denominator: 'provider_supply', received: 4, validRows: 2, classifiedRows: 1,
      topSharePercent: '50', included: [{ classification: 'verified_authority' }, { classification: 'unknown' }] });
    const rpcHolder = { ...snapshot, account: vaultA, mint: target, balanceAtomic: 10n };
    expect(rpcSupplyShare(mint(0, 100n), rpcHolder)).toBe('10');
    expect(rpcSupplyShare(mint(0, 100n), { ...rpcHolder, slot: 124n })).toBeNull();
  });

  it('keeps unsupported liquidity, failed coverage and incomplete signed events distinct', () => {
    expect(summarizeLiquidity(pool, target, window, { status: 'unsupported' })).toEqual({ status: 'unsupported', netNative: null });
    expect(summarizeLiquidity(pool, target, window, { status: 'indexed', pagination: { pages: 0, end: 'failed' }, rows: [] }))
      .toMatchObject({ status: 'unavailable', netNative: null, coverage: { complete: false } });
    expect(summarizeLiquidity(pool, target, window, { status: 'indexed', pagination: { pages: 3, end: 'truncated' }, rows: [
      { ...event('a', 1000), poolAddress: pool, kind: 'remove', legs: [{ mint: target, nativeAmount: '1.25' }] },
      { ...event('b', 1000), poolAddress: pool, kind: 'add', legs: [{ mint: USDC_MINT, nativeAmount: '6' }] },
    ] })).toMatchObject({ status: 'partial', netNative: '-1.25', validRows: 1, coverage: { complete: false, retained: 2 } });
  });

  it('derives epoch from normal and warmup schedules or a proven current interval', () => {
    const normal = { slotsPerEpoch: 432_000n, leaderScheduleSlotOffset: 432_000n, firstNormalEpoch: 0n, firstNormalSlot: 0n, warmup: false };
    const warmup = { ...normal, firstNormalEpoch: 14n, firstNormalSlot: 524_256n, warmup: true };
    expect(epochSchedule.safeParse({ slotsPerEpoch: '432000', leaderScheduleSlotOffset: '432000', firstNormalEpoch: '14',
      firstNormalSlot: '524256', warmup: true }).success).toBe(true);
    expect([431_999n, 432_000n].map(slot => epochAtSlot(slot, normal))).toEqual([0n, 1n]);
    expect([31n, 32n, 95n, 96n, 524_255n, 524_256n, 956_256n].map(slot => epochAtSlot(slot, warmup)))
      .toEqual([0n, 1n, 1n, 2n, 13n, 14n, 15n]);
    expect(epochAtSlot(32n, { ...warmup, firstNormalSlot: 524_255n })).toBeNull();
    const interval = { epoch: 2n, absoluteSlot: 101n, slotIndex: 5n, slotsInEpoch: 128n };
    expect([95n, 96n, 223n, 224n].map(slot => epochFromConfirmedInterval(slot, interval))).toEqual([null, 2n, 2n, null]);
    expect(activeTransferFee(TOKEN_2022_PROGRAM, null, null, null)).toEqual({ status: 'unknown' });
    expect(activeTransferFee(TOKEN_2022_PROGRAM, ['transferFeeConfig'], null, 2n)).toEqual({ status: 'present', active: null });
    expect(transferFee.safeParse({ status: 'present', active: { epoch: '2', basisPoints: 25, maximumFeeAtomic: '1000' } }).success).toBe(true);
  });

  it('keeps coherent stress candidates gated and makes USD depend on fresh source data', () => {
    expect(stressEligibility(stressCandidate)).toBe('pending_protocol_parity');
    expect(stressEligibility({ ...stressCandidate, vaultB: { ...stressCandidate.vaultB, slot: 124n } })).toBe('incoherent_snapshot');
    expect(stressEligibility({ ...stressCandidate, trackedB: stressCandidate.vaultB.balanceAtomic + 1n })).toBe('vault_bound');
    expect(scaledReserves({ inputReserveAtomic: 5n, outputReserveAtomic: 9n, physicalOutputAtomic: 11n }, 5000))
      .toEqual({ input: 2n, output: 4n, physicalOutput: 5n });
    expect(scaledReserves(referenceStress, 5001)).toBeNull();
    const price = { ...metadata, priceUsd: '2' };
    expect(continuousStress(referenceStress, 5000, price, now)).toMatchObject({ indicativeUsd: '16.5' });
    expect(continuousStress(referenceStress, 5000, price, now + 30_000)).toMatchObject({ indicativeUsd: null });
  });
});
