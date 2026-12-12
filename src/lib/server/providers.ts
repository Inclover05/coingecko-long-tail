import 'server-only';

import { EXCLUDED_JUPITER_ROUTER } from '../contracts/quote-expiry';

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { address, boundedText, count, providerPrice, u64String } from '../contracts/common';
import { formatNullable, nonnegativeDecimal } from '../math/exact';
import { orientPool } from '../math/pools';
import { isSolanaAddress, parseU64, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../solana/validation';
import { Coordinator, ServiceError } from './coordination';
import type { PermitOptions, Provider } from './coordination';

const rpcMethods = ['getAccountInfo', 'getMultipleAccounts', 'getEpochSchedule', 'getEpochInfo'] as const;
type RpcMethod = (typeof rpcMethods)[number];
const geckoBase = 'https://pro-api.coingecko.com/api/v3/onchain/';
const include = 'base_token,quote_token,dex';
const solana = 'networks/solana/';
const accountConfig = { commitment: 'confirmed', encoding: 'jsonParsed' };

async function readBody(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let result = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return result + decoder.decode();
      size += chunk.value.byteLength;
      if (size > 2_000_000) {
        void reader.cancel().catch(() => undefined);
        throw new ServiceError('UNAVAILABLE');
      }
      result += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export function parseRpcJson(body: string): unknown {
  const reviver = (_: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number' || Number.isSafeInteger(value)) return value;
    return context?.source && /^\d{1,20}$/.test(context.source) ? context.source : null;
  };
  return JSON.parse(body, reviver);
}

export function providerRetrySeconds(headers: Headers, now = Date.now()) {
  const retry = headers.get('retry-after');
  const reset = headers.get('x-ratelimit-reset');
  const parsedRetry = retry && /^\d{1,6}$/.test(retry) ? Number(retry) : retry ? (Date.parse(retry) - now) / 1000 : 0;
  const parsedReset = reset && /^\d{10}$/.test(reset) ? Number(reset) - now / 1000 : 0;
  const candidates = [parsedRetry, parsedReset].filter(value => Number.isFinite(value) && value > 0);
  return candidates.length ? Math.ceil(Math.min(86_400, Math.max(...candidates))) : 60;
}

async function upstream(coordinator: Coordinator, provider: Provider, url: URL, init: RequestInit, options?: PermitOptions) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await coordinator.permit(provider, options);
    coordinator.signal.throwIfAborted();
    const timeout = AbortSignal.timeout(5000);
    const signal = AbortSignal.any([coordinator.signal, timeout]);
    let response: Response;
    let body: unknown;
    coordinator.starts.push({ provider, atMs: Date.now() });
    try {
      response = await fetch(url, { ...init, cache: 'no-store', redirect: 'error', signal });
      if (response.status === 429) {
        const delay = providerRetrySeconds(response.headers);
        await coordinator.block(provider, delay);
        throw new ServiceError('THROTTLED', delay);
      }
      if (response.status >= 500 && attempt === 0 && coordinator.deadline - Date.now() >= 6000) {
        void response.body?.cancel().catch(() => undefined);
        continue;
      }
      const raw = await readBody(response);
      body = raw ? provider === 'rpc' ? parseRpcJson(raw) : JSON.parse(raw) : null;
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE');
    }
    return { httpStatus: response.status, body, retrievedAt: new Date().toISOString() };
  }
  throw new ServiceError('UNAVAILABLE');
}

export async function jupiterOrder(coordinator: Coordinator, mint: string, output: string, amount: string, options: PermitOptions) {
  const key = process.env.JUPITER_API_KEY;
  if (!key) throw new ServiceError('UNAVAILABLE');
  const url = new URL('https://api.jup.ag/swap/v2/order');
  url.search = new URLSearchParams({ inputMint: mint, outputMint: output, amount,
    excludeRouters: EXCLUDED_JUPITER_ROUTER }).toString();
  return upstream(coordinator, 'jupiter', url, { headers: { 'x-api-key': key } }, options);
}

export function configuredRpcUrl() {
  try {
    const parsed = new URL(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port && !parsed.hash) return parsed;
  } catch { /* Configuration details remain private. */ }
  throw new ServiceError('UNAVAILABLE');
}

export async function rpc(coordinator: Coordinator, method: RpcMethod, params: unknown[], options?: PermitOptions) {
  if (!rpcMethods.includes(method)) throw new ServiceError('INVALID');
  const id = randomUUID();
  const result = await upstream(coordinator, 'rpc', configuredRpcUrl(), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  }, { ...options, method });
  const envelope = z.object({ jsonrpc: z.literal('2.0'), id: z.literal(id), result: z.unknown(), error: z.undefined().optional() }).safeParse(result.body);
  if (result.httpStatus !== 200 || !envelope.success || envelope.data.result === undefined) throw new ServiceError('UNAVAILABLE');
  return { value: envelope.data.result, retrievedAt: result.retrievedAt };
}

export const rpcU64 = z.union([u64String, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(value => String(value))]);
const mintAccount = z.object({
  owner: z.enum([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]), executable: z.literal(false),
  data: z.object({ parsed: z.object({ type: z.literal('mint'), info: z.object({
    isInitialized: z.literal(true), decimals: count(255), supply: u64String,
    mintAuthority: address.nullable().optional(), freezeAuthority: address.nullable().optional(),
    extensions: z.array(z.object({ extension: boundedText(64), state: z.unknown().optional() })).max(64).optional(),
  }) }) }),
});
const accountEnvelope = z.object({ context: z.object({ slot: rpcU64 }), value: z.unknown() });
export async function readAccounts(coordinator: Coordinator, mints: string[], options?: PermitOptions, batch = false,
  encoding: 'base64' | 'jsonParsed' = 'jsonParsed') {
  if (mints.length < 1 || mints.length > 8 || !mints.every(isSolanaAddress)) throw new ServiceError('INVALID');
  const multiple = batch || mints.length > 1;
  const response = await rpc(coordinator, multiple ? 'getMultipleAccounts' : 'getAccountInfo',
    [multiple ? mints : mints[0], { ...accountConfig, encoding }], options);
  const result = accountEnvelope.parse(response.value);
  const values = multiple ? z.array(z.unknown()).length(mints.length).parse(result.value) : [result.value];
  return { slot: result.context.slot, values, retrievedAt: response.retrievedAt };
}

export function decodeMint(value: unknown) {
  const parsed = mintAccount.safeParse(value);
  return parsed.success ? { program: parsed.data.owner, ...parsed.data.data.parsed.info } : null;
}

export function exactRpcValue(value: unknown) {
  const result = rpcU64.safeParse(value);
  return result.success ? parseU64(result.data) : null;
}

const ref = z.object({ data: z.object({ id: boundedText(100) }) });
const poolSchema = z.object({
  id: boundedText(100),
  attributes: z.object({ address, reserve_in_usd: z.unknown().optional(),
    base_token_balance: z.unknown().optional(), quote_token_balance: z.unknown().optional(),
    base_token_liquidity_usd: z.unknown().optional(), quote_token_liquidity_usd: z.unknown().optional() }),
  relationships: z.object({ base_token: ref, quote_token: ref, dex: ref }),
});
const resources = z.array(z.object({ id: boundedText(100), type: boundedText(24), attributes: z.unknown() })).max(200).default([]);
const tokenAttributes = z.object({ address, name: boundedText(100).nullish().catch(null),
  symbol: boundedText(32).nullish().catch(null), price_usd: providerPrice.nullish().catch(null) });
const dexAttributes = z.object({ name: boundedText(100) });

function solanaId(id: string) {
  const key = id.startsWith('solana_') ? id.slice(7) : '';
  return isSolanaAddress(key) ? key : null;
}

export function parsePool(raw: unknown, included: z.infer<typeof resources>) {
  const parsed = poolSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { id, attributes: a, relationships: r } = parsed.data;
  const base = solanaId(r.base_token.data.id);
  const quote = solanaId(r.quote_token.data.id);
  if (!base || !quote || base === quote || solanaId(id) !== a.address) return null;
  const names = included.find(value => value.id === r.dex.data.id && value.type === 'dex');
  const dex = dexAttributes.safeParse(names?.attributes);
  const tvl = formatNullable(nonnegativeDecimal(a.reserve_in_usd));
  const native = (mint: string, amount: unknown, value: unknown) => ({
    mint, nativeAmount: formatNullable(nonnegativeDecimal(amount)), indexedUsd: formatNullable(nonnegativeDecimal(value)),
  });
  return {
    poolAddress: a.address, dexId: r.dex.data.id, dexName: dex.data?.name ?? null, indexedTvlUsd: tvl,
    base: native(base, a.base_token_balance, a.base_token_liquidity_usd),
    quote: native(quote, a.quote_token_balance, a.quote_token_liquidity_usd),
  };
}

type Pool = NonNullable<ReturnType<typeof parsePool>>;
export function poolSummary({ poolAddress, dexId, dexName, indexedTvlUsd }: Pool) {
  return { poolAddress, dexId, dexName, indexedTvlUsd };
}

export function orientedPool(target: string, pool: Pool) {
  const value = orientPool(target, pool.base, pool.quote, pool.indexedTvlUsd, true);
  return value === null ? null : { ...poolSummary(pool), ...value };
}

export type SearchCandidate = ReturnType<typeof poolSummary> & { mint: string; name: string | null; symbol: string | null };

export function parseSearch(raw: unknown, query?: string) {
  const exact = query && isSolanaAddress(query) ? query : undefined;
  const envelope = z.object({ data: z.array(z.unknown()).max(40), included: resources }).parse(raw);
  const parsed = envelope.data.flatMap(entry => {
    const pool = parsePool(entry, envelope.included);
    return pool ? [pool] : [];
  });
  const exactPools = exact ? parsed.filter(pool => pool.poolAddress === exact) : [];
  const byMint = new Map<string, SearchCandidate>();
  for (const pool of exactPools.length ? exactPools : parsed) {
    for (const mint of [pool.base.mint, pool.quote.mint]) {
      if (exact && !exactPools.length && mint !== exact) continue;
      if (byMint.has(mint)) continue;
      const resource = envelope.included.find(item => item.type === 'token' && item.id === 'solana_' + mint);
      const token = tokenAttributes.safeParse(resource?.attributes);
      const matches = token.success && token.data.address === mint;
      if (!matches && !exactPools.length) continue;
      byMint.set(mint, { ...poolSummary(pool), mint, name: matches ? token.data.name ?? null : null,
        symbol: matches ? token.data.symbol ?? null : null });
    }
  }
  const candidates = [...byMint.values()];
  const text = query?.toLowerCase();
  if (!text || exact) return candidates.slice(0, 12);
  const ranked = candidates.flatMap(row => {
    const symbol = row.symbol?.toLowerCase();
    const name = row.name?.toLowerCase();
    const rank = symbol === text ? 0 : name === text ? 1 : symbol?.startsWith(text) ? 2
      : name?.startsWith(text) ? 3 : symbol?.includes(text) || name?.includes(text) ? 4 : null;
    return rank === null ? [] : [{ row, rank }];
  });
  return ranked.sort((a, b) => a.rank - b.rank).slice(0, 12).map(({ row }) => row);
}

export async function gecko(coordinator: Coordinator, resource: 'search' | 'token' | 'pool' | 'trades' | 'holders' | 'events',
  query: string, options?: PermitOptions, pagination?: { from?: number; to?: number; cursor?: string }) {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new ServiceError('UNAVAILABLE');
  if (resource !== 'search' && !isSolanaAddress(query)) throw new ServiceError('INVALID');
  const tokenPath = solana + 'tokens/' + query;
  const poolPath = solana + 'pools/' + query;
  const paths = { search: 'search/pools', token: tokenPath, pool: poolPath, trades: tokenPath + '/trades/range',
    holders: tokenPath + '/top_holders', events: poolPath + '/liquidity_events' };
  const url = new URL(paths[resource], geckoBase);
  const queryParams = {
    search: { query, network: 'solana', include },
    token: { include: 'top_pools', include_composition: 'true' },
    pool: { include, include_composition: 'true' },
    trades: { from: String(pagination?.from ?? ''), to: String(pagination?.to ?? ''), per_page: '300', include_anomalous: 'true' },
    holders: { holders: '20' },
    events: { per_page: '20' },
  };
  url.search = new URLSearchParams(queryParams[resource]).toString();
  if ((resource === 'trades' || resource === 'events') && pagination?.cursor && pagination.cursor.length <= 2048) {
    url.searchParams.set('cursor', pagination.cursor);
  }
  const result = await upstream(coordinator, 'gecko', url, { headers: { 'x-cg-pro-api-key': key } }, options);
  if (result.httpStatus === 404) throw new ServiceError('UNSUPPORTED');
  if (result.httpStatus === 403 || result.httpStatus === 401) throw new ServiceError('ENTITLEMENT_REQUIRED');
  if (result.httpStatus !== 200) throw new ServiceError('UNAVAILABLE');
  return result;
}

export function parseToken(raw: unknown, mint: string) {
  const envelope = z.object({ data: z.object({
    id: boundedText(100), attributes: tokenAttributes,
    relationships: z.object({ top_pools: z.object({ data: z.array(z.object({ id: boundedText(100) })).max(40) }) }).optional(),
  }), included: resources }).parse(raw);
  const { data, included } = envelope;
  if (data.attributes.address !== mint || solanaId(data.id) !== mint) throw new ServiceError('UNAVAILABLE');
  const topPools = data.relationships?.top_pools.data.map(row => solanaId(row.id)).filter(key => key !== null).slice(0, 12) ?? [];
  return { ...data.attributes, topPools, pools: included.flatMap(entry => {
    const pool = parsePool(entry, included);
    return pool && (pool.base.mint === mint || pool.quote.mint === mint) ? [poolSummary(pool)] : [];
  }).slice(0, 12) };
}

export function parsePoolResponse(raw: unknown, expected: string) {
  const envelope = z.object({ data: z.unknown(), included: resources }).parse(raw);
  const pool = parsePool(envelope.data, envelope.included);
  if (!pool || pool.poolAddress !== expected) throw new ServiceError('UNAVAILABLE');
  return pool;
}
