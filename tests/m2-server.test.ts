import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as market } from '../src/app/api/analyze/market/route';
import { GET as search } from '../src/app/api/search/route';
import { POST as quote } from '../src/app/api/analyze/quote/route';
import { agreementConfig, agreementCookie } from '../src/lib/server/agreement';
import { Coordinator } from '../src/lib/server/coordination';
import { getVerifiedMarketSnapshot, getVerifiedMintState, getVerifiedPoolVaultMeta } from '../src/lib/server/analysis';
import { clientBucket } from '../src/lib/server/http';
import { decodeMint, jupiterOrder, parsePoolResponse, parseRpcJson, parseSearch, providerRetrySeconds } from '../src/lib/server/providers';
import { pool, target, vaultA } from './m1-fixtures';
import { TOKEN_PROGRAM, USDC_MINT } from '../src/lib/solana/validation';

const redis = vi.hoisted(() => ({ eval: vi.fn(), get: vi.fn(), set: vi.fn(), pttl: vi.fn() }));
vi.mock('@upstash/redis', () => ({ Redis: class { eval = redis.eval; get = redis.get; set = redis.set; pttl = redis.pttl; } }));
const origin = 'http://localhost';
const controller = () => new AbortController();
const coordinator = (signal = controller().signal, deadline = Date.now() + 12_000) => new Coordinator(signal, deadline);
const request = (body: unknown, headers: Record<string, string> = { 'Content-Type': 'application/json' }) =>
  new Request(origin + '/api/analyze/quote', { method: 'POST', headers, body: JSON.stringify(body) });
const input = { mint: target, amountAtomic: '10', analysisId: 'm2-test' };
const mintAccount = (decimals = 6) => ({ owner: TOKEN_PROGRAM, executable: false, data: { parsed: {
  type: 'mint', info: { isInitialized: true, decimals, supply: '1000', mintAuthority: null },
} } });
const relationship = (id: string) => ({ data: { id } });
const rawPool = { id: 'solana_' + pool, attributes: { address: pool, reserve_in_usd: '125',
  base_token_balance: '42.2', quote_token_balance: '75', base_token_liquidity_usd: '50', quote_token_liquidity_usd: '75' },
relationships: { base_token: relationship('solana_' + target), quote_token: relationship('solana_' + USDC_MINT),
  dex: relationship('synthetic-dex') } };

beforeEach(() => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://synthetic.upstash.io');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic-redis');
  vi.stubEnv('COINGECKO_API_KEY', 'synthetic-cg');
  vi.stubEnv('JUPITER_API_KEY', 'synthetic-jup');
  vi.stubEnv('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com');
  vi.stubEnv('VERCEL', '');
  redis.get.mockResolvedValue(null);
  redis.set.mockResolvedValue('OK');
  redis.pttl.mockResolvedValue(-2);
  redis.eval.mockImplementation(async (script: string) =>
    script.includes('slot-now}') ? [Date.now(), 0] : script.includes("KEYS[2],ARGV[2]") ? 1 : 0);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetAllMocks(); });

describe('M2 request contracts and provider normalization', () => {
  it('rejects oversized streamed bodies, foreign origins, extras and incorrect media types before coordination', async () => {
    const cases = [
      [request(input, { 'Content-Type': 'text/plain' }), 415],
      [request(input, { 'Content-Type': 'application/json', Origin: 'https://other.invalid' }), 400],
      [request({ ...input, outputMint: USDC_MINT }), 400],
      [request({ ...input, amountAtomic: '18446744073709551616' }), 400],
      [request({ ...input, extra: 'a'.repeat(8192) }), 413],
    ] as const;
    for (const [req, status] of cases) expect((await quote(req)).status).toBe(status);
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('fails closed and uses only a valid platform-provided address for a salted bucket', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    expect((await search(new Request(origin + '/api/search?query=SOL'))).status).toBe(503);
    expect(clientBucket(new Headers({ 'x-forwarded-for': '192.0.2.1', 'x-vercel-forwarded-for': '192.0.2.3' }))).toBe('anonymous');
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('RATE_LIMIT_SALT', 'synthetic-salt');
    const first = clientBucket(new Headers({ 'x-forwarded-for': '192.0.2.1', 'x-vercel-forwarded-for': '192.0.2.3' }));
    const second = clientBucket(new Headers({ 'x-forwarded-for': '192.0.2.2', 'x-vercel-forwarded-for': '192.0.2.3' }));
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).toBe(second);
    expect(clientBucket(new Headers({ 'x-vercel-forwarded-for': '192.0.2.3, 192.0.2.4' }))).toBe('anonymous');
  });

  it('allows the system production hostname only in production and rejects opaque or foreign origins', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_URL', 'generated.vercel.app');
    vi.stubEnv('VERCEL_BRANCH_URL', 'branch.vercel.app');
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'coingecko-long-tail.vercel.app');
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('RATE_LIMIT_SALT', 'synthetic-origin-test-salt');
    vi.stubEnv('VERCEL_ENV', 'production');
    const config = agreementConfig();
    if (config?.status !== 'ready') throw new Error('Expected a configured Production agreement');
    const check = (origin?: string) => quote(request(input, { 'Content-Type': 'application/json',
      Cookie: agreementCookie + '=' + config.token,
      ...(origin === undefined ? {} : { Origin: origin }) }));

    for (const origin of ['https://coingecko-long-tail.vercel.app', 'https://generated.vercel.app', undefined]) {
      // Valid input reaches the configuration check and fails closed without Redis.
      expect((await check(origin)).status).toBe(503);
    }
    for (const origin of ['null', 'http://coingecko-long-tail.vercel.app', 'https://foreign.example']) {
      expect((await check(origin)).status).toBe(400);
    }
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect((await check('https://branch.vercel.app')).status).toBe(503);
    expect((await check('https://coingecko-long-tail.vercel.app')).status).toBe(400);
  });

  it('reuses a short shared route denial locally without extending it or bypassing later Redis admission', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('RATE_LIMIT_SALT', 'synthetic-m5-test-salt');
    redis.eval.mockResolvedValueOnce(5000).mockResolvedValueOnce(5000).mockResolvedValueOnce(5000);
    const attempt = (ip: string) => quote(request(input, {
      'Content-Type': 'application/json', 'x-vercel-forwarded-for': ip,
    }));
    const first = await attempt('192.0.2.10');
    expect(first.status).toBe(429);
    expect(first.headers.get('retry-after')).toBe('5');
    await vi.advanceTimersByTimeAsync(2000);
    const repeated = await attempt('192.0.2.10');
    expect(repeated.status).toBe(429);
    expect(repeated.headers.get('retry-after')).toBe('3');
    expect(redis.eval).toHaveBeenCalledTimes(1);
    await attempt('192.0.2.11');
    await vi.advanceTimersByTimeAsync(3000);
    await attempt('192.0.2.10');
    expect(redis.eval).toHaveBeenCalledTimes(3);
  });

  it('distinguishes identical symbols by exact mint and requires pool address agreement', () => {
    const included = [target, USDC_MINT].map(mint => ({ id: 'solana_' + mint, type: 'token',
      attributes: { address: mint, name: 'Synthetic', symbol: 'SAME' } }));
    expect(parseSearch({ data: [rawPool], included }).map(row => [row.symbol, row.mint]))
      .toEqual([['SAME', target], ['SAME', USDC_MINT]]);
    const earlier = { ...rawPool, id: 'solana_' + vaultA, attributes: { ...rawPool.attributes, address: vaultA } };
    expect(parseSearch({ data: [earlier, rawPool], included: included.slice(0, 1) }, pool)
      .map(row => [row.poolAddress, row.mint])).toEqual([[pool, target], [pool, USDC_MINT]]);
    expect(() => parsePoolResponse({ data: rawPool }, vaultA)).toThrow();
    expect(parseSearch({ data: [{ ...rawPool, id: 'ethereum_' + pool }], included })).toHaveLength(0);
  });

  it('retains unsafe integer source text and refuses unparsed or unsupported mint accounts', () => {
    expect(parseRpcJson('{"slot":9007199254740993,"cap":18446744073709551615,"bps":25}'))
      .toEqual({ slot: '9007199254740993', cap: '18446744073709551615', bps: 25 });
    expect(decodeMint({ ...mintAccount(), data: ['AA==', 'base64'] })).toBeNull();
    expect(decodeMint({ ...mintAccount(), owner: pool })).toBeNull();
    expect(decodeMint(mintAccount(19))).toMatchObject({ decimals: 19 });
  });

  it('handles exact symbols, duplicate symbols, and missing assets without surfacing unrelated counterparts', () => {
    const response = { data: [rawPool, { ...rawPool, id: 'solana_' + vaultA,
      attributes: { ...rawPool.attributes, address: vaultA }, relationships: { ...rawPool.relationships,
        base_token: relationship('solana_' + vaultA) } }], included: [
      [target, 'JUP', 'Jupiter'], [vaultA, 'JupUSD', 'Jupiter USD'], [USDC_MINT, 'USDC', 'USD Coin'],
    ].map(([mint, symbol, name]) => ({ id: 'solana_' + mint, type: 'token', attributes: { address: mint, symbol, name } })) };
    expect(parseSearch(response, 'JUP').map(row => row.symbol)).toEqual(['JUP', 'JupUSD']);
    expect(parseSearch(response, 'USDC').map(row => row.mint)).toEqual([USDC_MINT]);
    expect(parseSearch(response, target).map(row => row.mint)).toEqual([target]);
    expect(parseSearch(response, 'nonexistent')).toEqual([]);
    for (const row of response.included.slice(0, 2)) row.attributes.symbol = 'GLIDEPUP';
    expect(parseSearch(response, 'glidepup').map(row => row.mint)).toEqual([target, vaultA]);
  });

  it('admits the same read-only Jupiter routing policy before dispatch', async () => {
    const service = coordinator();
    const permit = vi.spyOn(service, 'permit').mockResolvedValue(undefined);
    const fetch = vi.fn(async (url: URL, init: RequestInit) => {
      expect(permit).toHaveBeenCalledWith('jupiter', { client: 'synthetic' });
      expect(url.origin + url.pathname).toBe('https://api.jup.ag/swap/v2/order');
      expect(Object.fromEntries(url.searchParams)).toEqual({ inputMint: target, outputMint: USDC_MINT,
        amount: '10', excludeRouters: 'jupiterz' });
      expect(init.method ?? 'GET').toBe('GET');
      return Response.json({ router: 'metis' });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(jupiterOrder(service, target, USDC_MINT, '10', { client: 'synthetic' }))
      .resolves.toMatchObject({ httpStatus: 200, body: { router: 'metis' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects above-supply and RPC errors before Jupiter, and handles the USDC identity', async () => {
    let rpcError = false;
    const fetch = vi.fn(async (_url: URL, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      expect(request.method).toBe('getAccountInfo');
      return Response.json({ jsonrpc: '2.0', id: request.id, ...(rpcError ? { error: { code: -32000 } }
        : { result: { context: { slot: 10 }, value: mintAccount() } }) });
    });
    vi.stubGlobal('fetch', fetch);
    redis.get.mockImplementation(async (key: string) => key.endsWith(':lock') ? 'owned' : null);
    redis.set.mockImplementation(async (key: string, token: string) => {
      redis.get.mockImplementation(async (asked: string) => asked === key ? token : null);
      return 'OK';
    });
    await expect(getVerifiedMintState(coordinator(), target)).resolves.toMatchObject({ identity: { supplyAtomic: '1000' } });
    const over = await quote(request({ ...input, amountAtomic: '1001' }));
    expect((await over.json()).result).toMatchObject({ status: 'invalid', reasonCode: 'OVER_SUPPLY' });
    const self = await quote(request({ ...input, mint: USDC_MINT }));
    expect((await self.json()).result).toMatchObject({ status: 'identity', data: { amountAtomic: '10' } });
    rpcError = true;
    const unavailable = await quote(request(input));
    expect(unavailable.status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('does not read Solana state for an indexed pool with the wrong target mint', async () => {
    const fetch = vi.fn(async (url: URL) => url.pathname.includes('/pools/')
      ? Response.json({ data: rawPool }) : new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const locks = new Map<string, string>();
    redis.get.mockImplementation(async (key: string) => locks.get(key) ?? null);
    redis.set.mockImplementation(async (key: string, value: string) => { locks.set(key, value); return 'OK'; });
    const result = await market(new Request(origin + '/api/analyze/market', { method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ mint: vaultA, poolAddress: pool }) }));
    expect(result.status).toBe(400);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([-1, 4000])('refreshes a market batch with %i ms remaining independently from mint and metadata reads', async remaining => {
    const values = new Map<string, string>([
      ['exitdepth:v2:solana:cache:market-snapshot:' + [target, pool, USDC_MINT].join(':'),
        JSON.stringify({ expiresAt: new Date(Date.now() + remaining).toISOString(), identity: { slot: '1' } })],
    ]);
    redis.get.mockImplementation(async (key: string) => values.get(key) ?? null);
    redis.set.mockImplementation(async (key: string, value: string) => {
      if (values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    });
    redis.eval.mockImplementation(async (script: string, keys: string[], args: string[]) => {
      if (script.includes("redis.call('SET',KEYS[2],ARGV[2]")) {
        if (values.get(keys[0]) !== args[0]) return 0;
        values.set(keys[1], args[1]);
        values.delete(keys[0]);
        return 1;
      }
      return 0;
    });
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
      if (url.pathname.includes('/pools/')) return Response.json({ data: rawPool });
      const body = JSON.parse(String(init.body));
      methods.push(body.method);
      const multiple = body.method === 'getMultipleAccounts';
      return Response.json({ jsonrpc: '2.0', id: body.id, result: {
        context: { slot: multiple ? 21 : 20 },
        value: multiple ? [null, mintAccount(), mintAccount()] : mintAccount(),
      } });
    }));
    const [batch, single, meta] = await Promise.all([
      getVerifiedMarketSnapshot(coordinator(), target, pool, USDC_MINT),
      getVerifiedMintState(coordinator(), target),
      getVerifiedPoolVaultMeta(coordinator(), pool, target),
    ]);
    expect(batch.identity.slot).toBe('21');
    expect(single.identity.slot).toBe('20');
    expect(meta).toMatchObject({ poolAddress: pool, mints: [target, USDC_MINT], vaults: [] });
    expect(meta).not.toHaveProperty('balanceAtomic');
    expect(methods.sort()).toEqual(['getAccountInfo', 'getMultipleAccounts']);
    await getVerifiedMarketSnapshot(coordinator(), target, pool, vaultA);
    expect(methods).toHaveLength(3);
  });

  it('uses the longer documented provider backoff hint', () => {
    const now = 1_800_000_000_000;
    expect(providerRetrySeconds(new Headers({ 'Retry-After': '8', 'x-ratelimit-reset': '1800000010' }), now)).toBe(10);
    expect(providerRetrySeconds(new Headers({ 'Retry-After': 'junk' }), now)).toBe(60);
  });
});

describe('M2 shared coordinator control paths', () => {
  it('fails closed for actual Redis operation errors without starting an uncached provider call', async () => {
    redis.eval.mockRejectedValueOnce(new Error('Synthetic Redis failure'));
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await quote(request(input));
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ status: 'unavailable', reasonCode: 'UNAVAILABLE' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks the mint again after the final Redis round trip', async () => {
    const fresh = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(coordinator().permit('jupiter', { fresh })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(fresh).toHaveBeenCalledTimes(2);
  });

  it('runs a bounded new admission after a missed slot and shares the reservation and dispatch keys', async () => {
    redis.eval.mockResolvedValueOnce([Date.now(), 0]).mockResolvedValueOnce(-1250)
      .mockResolvedValueOnce([Date.now() + 1250, 0]).mockResolvedValueOnce(0);
    const other = coordinator();
    await other.permit('jupiter');
    expect(redis.eval).toHaveBeenCalledTimes(4);
    expect(redis.eval.mock.calls[1][0]).toContain('last+1250 > now then return -1250');
    expect(redis.eval.mock.calls[0][1]).toEqual(redis.eval.mock.calls[2][1]);
    expect(redis.eval.mock.calls[1][1]).toEqual(redis.eval.mock.calls[3][1]);
  });

  it('denies a saturated queue without running the dispatch guard', async () => {
    redis.eval.mockResolvedValueOnce([-1, 6200]);
    await expect(coordinator().permit('jupiter')).rejects.toMatchObject({ code: 'THROTTLED', retryAfter: 7 });
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it('cancels a waiting reservation without reclaiming or dispatching it', async () => {
    vi.useFakeTimers();
    const abort = controller();
    redis.eval.mockResolvedValueOnce([Date.now() + 1250, 1250]);
    const instance = coordinator(abort.signal);
    const handled = expect(instance.permit('jupiter')).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(50);
    abort.abort();
    await handled;
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it('uses the final guard for late wake, backoff and lost ownership', async () => {
    for (const delay of [1250, 30_000, 1250]) {
      redis.eval.mockResolvedValueOnce([Date.now(), 0]).mockResolvedValueOnce(delay);
      await expect(coordinator().permit('jupiter', { lease: { key: 'cohort-lock', token: 'owner' } }))
        .rejects.toMatchObject({ code: 'THROTTLED', retryAfter: Math.ceil(delay / 1000) });
      expect(redis.eval.mock.lastCall?.[0]).toContain("now-slot > 200");
      expect(redis.eval.mock.lastCall?.[1]).toContain('cohort-lock');
    }
  });

  it('uses a cached value after one bounded duplicate wait', async () => {
    vi.useFakeTimers();
    redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce(JSON.stringify({ mark: 'coalesced' }));
    redis.set.mockResolvedValueOnce(null);
    const load = vi.fn();
    const pending = coordinator().cached('dup', () => true, load);
    await vi.advanceTimersByTimeAsync(750);
    expect(await pending).toEqual({ mark: 'coalesced' });
    expect(load).not.toHaveBeenCalled();
  });

  it('checks domain expiry and refuses to publish after losing a lease', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ expired: true }));
    redis.eval.mockResolvedValueOnce(0);
    const load = vi.fn(async () => ({ value: { expired: false }, ttl: 20 }));
    await expect(coordinator().cached('expired', (row: { expired: boolean }) => !row.expired, load))
      .rejects.toMatchObject({ code: 'THROTTLED' });
    expect(load).toHaveBeenCalledOnce();
    expect(redis.eval.mock.lastCall?.[0]).toContain("redis.call('DEL',KEYS[1])");
  });
});
