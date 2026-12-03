import 'server-only';

import { isAddress } from '@solana/kit';
import { Redis } from '@upstash/redis';
import { z } from 'zod';

const rowId = z.object({ id: z.string() });
const providerSearch = z.object({
  data: z.array(z.object({
    attributes: z.object({
      address: z.string(),
      reserve_in_usd: z.string().nullable().optional(),
    }),
    relationships: z.object({
      base_token: z.object({ data: rowId }),
      quote_token: z.object({ data: rowId }),
      dex: z.object({ data: rowId }),
    }),
  })),
  included: z.array(z.object({ id: z.string(), type: z.string(), attributes: z.unknown() })).default([]),
});
const token = z.object({ address: z.string(), name: z.string(), symbol: z.string() });
const dex = z.object({ name: z.string() });

// All smoke deployments for this provider account share these keys. The
// anonymous bucket deliberately ignores forwarding headers during M0.
const globalKey = 'm0:coingecko:search:daily';
const anonymousKey = 'm0:coingecko:search:anonymous';
const reserve = `
  local current = tonumber(redis.call('GET', KEYS[1]) or '0')
  if current >= 100 then return redis.call('PTTL', KEYS[1]) end
  local allowed = redis.call('SET', KEYS[2], '1', 'NX', 'PX', 10000)
  if not allowed then return redis.call('PTTL', KEYS[2]) end
  if redis.call('INCR', KEYS[1]) == 1 then redis.call('PEXPIRE', KEYS[1], 86400000) end
  return 0
`;

export async function searchSolana(query: string) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const apiKey = process.env.COINGECKO_API_KEY;
  if (!url || !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/.test(url) || !redisToken || !apiKey) {
    return { status: 'unavailable' } as const;
  }

  const redis = new Redis({ url, token: redisToken, retry: false, signal: AbortSignal.timeout(3_000) });
  const wait = await redis.eval(reserve, [globalKey, anonymousKey], []);
  if (typeof wait !== 'number' || !Number.isSafeInteger(wait) || wait < 0) {
    return { status: 'unavailable' } as const;
  }
  if (wait !== 0) {
    return { status: 'throttled', retryAfter: Math.max(1, Math.ceil(wait / 1_000)) } as const;
  }

  const upstream = new URL('https://pro-api.coingecko.com/api/v3/onchain/search/pools');
  upstream.search = new URLSearchParams({ query, network: 'solana', include: 'base_token,quote_token,dex' }).toString();
  const response = await fetch(upstream, {
    headers: { 'x-cg-pro-api-key': apiKey },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 429) {
    const value = response.headers.get('retry-after');
    const retryAfter = value !== null && /^\d{1,5}$/.test(value) ? Math.max(60, Number(value)) : 60;
    await new Redis({ url, token: redisToken, retry: false, signal: AbortSignal.timeout(2_000) })
      .set(anonymousKey, '1', { ex: retryAfter });
    return { status: 'throttled', retryAfter } as const;
  }
  if (!response.ok) return { status: 'unavailable' } as const;

  const { data, included } = providerSearch.parse(await response.json());
  const resources = new Map(included.map(item => [item.id, item]));
  const results = new Map();
  for (const pool of data) {
    if (!isAddress(pool.attributes.address)) continue;
    const { base_token, quote_token, dex: dexRef } = pool.relationships;
    const dexEntry = resources.get(dexRef.data.id);
    const dexInfo = dex.safeParse(dexEntry?.attributes);
    for (const side of [base_token, quote_token]) {
      if (!side.data.id.startsWith('solana_') || results.size >= 12) continue;
      const resource = resources.get(side.data.id);
      const candidate = token.safeParse(resource?.attributes);
      if (resource?.type !== 'token' || !candidate.success) continue;
      const { address, name, symbol } = candidate.data;
      if (!isAddress(address) || side.data.id !== 'solana_' + address || results.has(address)) continue;
      results.set(address, {
        mint: address, name, symbol, poolAddress: pool.attributes.address,
        dex: dexRef.data.id, dexName: dexInfo.data?.name ?? null,
        indexedTvlUsd: pool.attributes.reserve_in_usd ?? null,
      });
    }
  }
  return { status: 'ok', results: [...results.values()] } as const;
}
