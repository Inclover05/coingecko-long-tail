import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Coordinator, ServiceError } from '../src/lib/server/coordination';
import { evidence, fetchPages } from '../src/lib/server/evidence';
import { gecko } from '../src/lib/server/providers';
import { indexedPool } from '../src/lib/server/analysis';
import { routeProvenance } from '../src/lib/math/route-provenance';
import { USDC_MINT } from '../src/lib/solana/validation';
import { pool, target, vaultA, vaultB, order } from './m1-fixtures';
import type { ModelState } from '../src/lib/contracts/model';
import { quoteFacts } from '../src/lib/contracts/quote';

vi.mock('../src/lib/server/analysis', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/server/analysis')>(), indexedPool: vi.fn(),
}));
vi.mock('../src/lib/server/providers', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/server/providers')>(), gecko: vi.fn(),
}));
vi.mock('../src/lib/server/damm-v2', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/server/damm-v2')>(), verifiedModel: vi.fn(async () => model),
}));

const clock = () => new Date().toISOString();
let model: ModelState;
const branch = (dexId: string) => ({
  data: { poolAddress: pool, dexId, dexName: 'Synthetic', indexedTvlUsd: null, base: { mint: target, nativeAmount: null, indexedUsd: null },
    quote: { mint: USDC_MINT, nativeAmount: null, indexedUsd: null } },
  retrievedAt: clock(), observedAt: null, expiresAt: clock(),
}) as unknown as Awaited<ReturnType<typeof indexedPool>>;
const mockedCoordinator = () => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://synthetic.upstash.io');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic-token');
  const coordinator = new Coordinator(AbortSignal.timeout(1200), Date.now() + 1200);
  vi.spyOn(coordinator, 'cached').mockImplementation(async (_key, _valid, loader) => (await loader({
    key: 'synthetic-key', token: 'synthetic-owner',
  })).value);
  return coordinator;
};
const at = () => new Date(Date.now() - 5000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  const now = Date.now();
  model = { version: 'damm-v2-compounding-v1', poolAddress: pool, inputMint: target, outputMint: USDC_MINT, targetVault: vaultA,
    outputVault: vaultB, authority: pool, slot: '200', inputDecimals: 6, outputDecimals: 6, supply: '9000000',
    inputReserve: '1000000', outputReserve: '1000000', physicalInput: '1000001', physicalOutput: '1000001',
    fee: '10000000', suggestedInput: '1000', retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 25_000).toISOString() } as ModelState;
});
afterEach(() => vi.unstubAllEnvs());

it('bounds cursor traversal and marks repeated cursors as incomplete', async () => {
  vi.mocked(gecko).mockResolvedValue({ body: { data: [], meta: { next_cursor: 'repeated' } }, httpStatus: 200, retrievedAt: clock() });
  const result = await fetchPages(mockedCoordinator(), 'trades', target, { startMs: 0, endMs: 3600_000 }, {});
  expect(result.pagination).toEqual({ pages: 2, end: 'failed' });
  expect(gecko).toHaveBeenCalledTimes(2);
});

it('keeps holder failure independent of bounded token trades and a usable removal', async () => {
  vi.mocked(indexedPool).mockResolvedValue(branch('meteora-damm-v2'));
  vi.mocked(gecko).mockImplementation(async (_coord, resource, _key, _opts, data) => {
    if (resource === 'holders') throw new ServiceError('ENTITLEMENT_REQUIRED');
    const trade = { id: 'solana_duplicate', attributes: { block_timestamp: at(),
      from_token_address: USDC_MINT, to_token_address: target, volume_in_usd: '25', tx_from_address: vaultA } };
    const lp = { id: 'solana_removal', attributes: { block_timestamp: at(), kind: 'remove',
      base_token_address: target, quote_token_address: USDC_MINT, base_token_amount: '0.5', quote_token_amount: '0.3', volume_in_usd: '20' } };
    return { retrievedAt: clock(), httpStatus: 200,
      body: { data: resource === 'events' ? [lp] : [trade], meta: { next_cursor: resource === 'trades' && !data?.cursor ? 'page2' : null } } };
  });
  const result = await evidence(mockedCoordinator(), target, pool, 'synthetic');
  expect(result.trades.data).toMatchObject({ observedVolumeUsd: '25',
    coverage: { duplicates: 1, pages: 2 }, anomalyPercent: { unknown: '100' }, directionPercent: { buy: '100' } });
  expect(result.holders).toMatchObject({ status: 'unsupported', reasonCode: 'ENTITLEMENT_REQUIRED', data: null });
  expect(result.liquidity.data).toMatchObject({ netNative: '-0.3', events: [{ kind: 'remove', usd: '20' }] });
  expect(result.model!.data?.slot).toBe('200');
});

it('distinguishes empty event coverage from unsupported DEXes and preserves holder denominators', async () => {
  vi.mocked(indexedPool).mockResolvedValueOnce(branch('orca')).mockResolvedValueOnce(branch('meteora-damm-v2'));
  vi.mocked(gecko).mockImplementation(async (_coord, resource) => ({
    retrievedAt: clock(), httpStatus: 200,
    body: resource === 'holders' ? { data: { attributes: { holders: [
      { rank: 1, address: vaultA, percentage: 21.5 },
      { rank: 2, address: USDC_MINT, percentage: '3.5', label: 'Provider entity' },
    ] } } } : { data: [], meta: { next_cursor: null } },
  }));
  const unsupported = await evidence(mockedCoordinator(), target, pool, 'first');
  expect(unsupported.liquidity.status).toBe('unsupported');
  expect(unsupported.model?.reasonCode).toBe('UNSUPPORTED_PROTOCOL');
  expect(vi.mocked(gecko).mock.calls.some(call => call[1] === 'events')).toBe(false);
  const empty = await evidence(mockedCoordinator(), target, pool, 'second');
  expect(empty.liquidity).toMatchObject({ status: 'empty', data: null });
  expect(empty.holders.data).toMatchObject({ denominator: 'provider_supply', topSharePercent: '25', validRows: 2,
    included: [{ classification: 'verified_vault' }, { classification: 'unknown', label: 'Provider entity' }] });
});

it('keeps dated out-of-window liquidity rows out of the observed sample and reports the coverage', async () => {
  vi.mocked(indexedPool).mockResolvedValue(branch('pumpswap'));
  vi.mocked(gecko).mockImplementation(async (_coord, resource) => ({
    retrievedAt: clock(), httpStatus: 200,
    body: resource === 'holders' ? { data: { attributes: { holders: [] } } } : {
      data: resource === 'events' ? [{ id: 'solana_old', attributes: {
        block_timestamp: new Date(Date.now() - 2 * 86_400_000).toISOString(), kind: 'remove',
        base_token_address: target, quote_token_address: USDC_MINT, base_token_amount: '1', quote_token_amount: '1',
      } }] : [],
      meta: { next_cursor: null },
    },
  }));
  const result = await evidence(mockedCoordinator(), target, pool, 'window');
  expect(result.liquidity).toMatchObject({ status: 'empty', reasonCode: 'OUTSIDE_WINDOW', data: null,
    coverage: { complete: true, pages: 1, rows: 1 } });
});

it('matches exact pool-and-asset identity while retaining conflicting, unmatched and multi-leg information', () => {
  const facts = quoteFacts.parse({ inputMint: target, outputMint: USDC_MINT, inputAtomic: '100', outputAtomic: '90', router: 'metis',
    swapMode: order(100n, 90n).swapMode, route: [
      { inputMint: target, outputMint: USDC_MINT, ammKey: pool, bps: 5000 },
      { inputMint: target, outputMint: vaultB, ammKey: pool, bps: 5000 },
      { inputMint: vaultB, outputMint: USDC_MINT, ammKey: vaultA },
      { inputMint: target, outputMint: USDC_MINT },
    ] });
  const legs = routeProvenance(facts, model);
  expect(legs.map(leg => leg.match)).toEqual(['verified', 'conflict', 'unmatched', 'unknown']);
  expect(legs[2].inputMint).toBe(vaultB);
  expect(routeProvenance(facts, null)[0].match).toBe('unmatched');
});
