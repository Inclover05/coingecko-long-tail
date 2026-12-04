import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../src/lib/server/m0-search-handler';

const dependencies = vi.hoisted(() => ({
  eval: vi.fn(),
  set: vi.fn(),
}));

vi.mock('@upstash/redis', () => ({
  Redis: class {
    eval = dependencies.eval;
    set = dependencies.set;
  },
}));

const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const pair = 'So11111111111111111111111111111111111111112';
const pool = '11111111111111111111111111111111';

function configure() {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://synthetic.upstash.io');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'synthetic-redis');
  vi.stubEnv('COINGECKO_API_KEY', 'synthetic-gecko');
}

const request = () => new Request('http://localhost/api/search?query=example');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('M0 search smoke route', () => {
  it('rejects duplicate, undersized or cross-origin requests', async () => {
    const invalid = [
      new Request('http://localhost/api/search?query=short&query=twice'),
      new Request('http://localhost/api/search?query=a'),
      new Request('http://localhost/api/search?query=example', { headers: { Origin: 'https://example.com' } }),
    ];
    for (const input of invalid) expect((await GET(input)).status).toBe(400);
    expect(dependencies.eval).not.toHaveBeenCalled();
  });

  it('fails closed when the coordinator is unconfigured', async () => {
    configure();
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    expect((await GET(request())).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('fails closed if the coordinator call fails', async () => {
    configure();
    dependencies.eval.mockRejectedValue(new Error('synthetic secret-bearing provider error'));
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('synthetic secret-bearing');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rate limits before upstream dispatch', async () => {
    configure();
    dependencies.eval.mockResolvedValue(9_500);
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const response = await GET(request());
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('10');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('uses the same Redis budgets regardless of supplied forwarding headers', async () => {
    configure();
    dependencies.eval.mockResolvedValue(9_500);
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const forged = new Request(request().url, { headers: {
      'X-Forwarded-For': '203.0.113.8',
      'X-Vercel-Forwarded-For': '203.0.113.9',
    } });
    expect((await GET(request())).status).toBe(429);
    expect((await GET(forged)).status).toBe(429);
    expect(dependencies.eval.mock.calls[0]).toEqual(dependencies.eval.mock.calls[1]);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('bounds Redis and CoinGecko and returns a redacted response and log on timeout', async () => {
    configure();
    dependencies.eval.mockResolvedValue(0);
    const providerError = new Error('synthetic secret-bearing timeout');
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(providerError));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const upstream = vi.fn(async (_url: URL, options: RequestInit) => {
      options.signal?.throwIfAborted();
      throw new Error('expected an aborted provider request');
    });
    vi.stubGlobal('fetch', upstream);
    const response = await GET(request());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({ status: 'unavailable', requestId: expect.any(String) });
    expect(timeout.mock.calls).toEqual([[3_000], [5_000]]);
    expect(warn.mock.calls).toEqual([['m0 search unavailable', { requestId: body.requestId }]]);
  });

  it('shares a backoff when the provider throttles', async () => {
    configure();
    dependencies.eval.mockResolvedValue(0);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {
      status: 429,
      headers: { 'Retry-After': '75' },
    })));
    const response = await GET(request());
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('75');
    expect(dependencies.set).toHaveBeenCalledWith(expect.any(String), '1', { ex: 75 });
  });

  it('returns normalized Solana identities for both pool sides', async () => {
    configure();
    dependencies.eval.mockResolvedValue(0);
    const upstream = vi.fn().mockResolvedValue(Response.json({
      data: [{
        attributes: { address: pool, reserve_in_usd: '12.3', secret: 'provider-only' },
        relationships: {
          base_token: { data: { id: 'solana_' + mint } },
          quote_token: { data: { id: 'solana_' + pair } },
          dex: { data: { id: 'demo-dex' } },
        },
      }],
      included: [mint, pair].map(address => ({
        id: 'solana_' + address, type: 'token', attributes: { address, name: 'Example', symbol: 'EX' },
      })),
    }));
    vi.stubGlobal('fetch', upstream);
    const response = await GET(request());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(body.data.map((item: { mint: string }) => item.mint)).toEqual([mint, pair]);
    expect(JSON.stringify(body)).not.toContain('provider-only');
    const [url, options] = upstream.mock.calls[0];
    expect(url.hostname).toBe('pro-api.coingecko.com');
    expect(url.searchParams.get('network')).toBe('solana');
    expect(options.headers['x-cg-pro-api-key']).toBe('synthetic-gecko');
  });
});
