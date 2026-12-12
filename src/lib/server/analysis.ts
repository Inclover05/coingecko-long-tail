import 'server-only';

import { hasTimeRemaining, MARKET_CACHE_HEADROOM_MS } from '../contracts/analysis-time';
import { EXCLUDED_JUPITER_ROUTER, JUPITER_QUOTE_SETTINGS } from '../contracts/quote-expiry';

import type { z } from 'zod';
import { marketResult, mintSnapshotFromWire, searchResult } from '../contracts/analysis';
import { normalizeJupiterOrder, quoteIntent } from '../contracts/jupiter-order';
import type { QuoteOutcome } from '../contracts/quote';
import { canReuseQuote } from '../math/quote';
import { activeTransferFee, epochAtSlot, epochFromConfirmedInterval } from '../solana/epoch';
import type { TransferFeeRate } from '../solana/epoch';
import { isSolanaAddress, parseU64, supportedTokenProgram, USDC_MINT } from '../solana/validation';
import { Coordinator, ServiceError } from './coordination';
import type { PermitOptions } from './coordination';
import { configuredRpcUrl, decodeMint, exactRpcValue, gecko, jupiterOrder, orientedPool, parsePoolResponse, parseSearch,
  parseToken, poolSummary, readAccounts, rpc } from './providers';
import { createHash } from 'node:crypto';

const iso = (time: number) => new Date(time).toISOString();
const expiry = (retrievedAt: string, ms: number) => iso(Date.parse(retrievedAt) + ms);
const alive = (value: { expiresAt: string | null }) => !!value.expiresAt && Date.parse(value.expiresAt) > Date.now();
const clocked = (retrievedAt: string, ttl: number) => ({ retrievedAt, observedAt: null, expiresAt: expiry(retrievedAt, ttl) });
const emptyClock = { observedAt: null, retrievedAt: null, expiresAt: null };
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
type Market = z.infer<typeof marketResult>;
type Identity = NonNullable<Market['identity']['data']>;
type Source = 'solana' | 'coingecko' | 'derived' | 'jupiter';

function fail(source: Source, error?: unknown) {
  const reasonCode = error instanceof ServiceError ? error.code : 'UNAVAILABLE';
  const status = reasonCode === 'THROTTLED' ? 'throttled' : reasonCode === 'UNSUPPORTED' || reasonCode === 'ENTITLEMENT_REQUIRED' ? 'unsupported'
    : reasonCode === 'INVALID' ? 'invalid' : 'unavailable';
  return { status, reasonCode, data: null, source, ...emptyClock,
    ...(status === 'throttled' && error instanceof ServiceError ? { retryAfterSeconds: Math.max(1, error.retryAfter) } : {}) } as const;
}

function authority(value: string | null | undefined) {
  if (value === undefined) return { status: 'unknown', address: null } as const;
  if (value === null) return { status: 'absent', address: null } as const;
  // The RPC decoder checked the address. Parse through the contract when serializing.
  return { status: 'present', address: value } as const;
}

function field(value: unknown, key: string) {
  return typeof value === 'object' && value !== null && key in value ? (value as Record<string, unknown>)[key] : undefined;
}

function rate(value: unknown): TransferFeeRate | null {
  const epoch = exactRpcValue(field(value, 'epoch'));
  const maximumFeeAtomic = exactRpcValue(field(value, 'maximumFee'));
  const basisPoints = field(value, 'transferFeeBasisPoints');
  return epoch !== null && maximumFeeAtomic !== null && typeof basisPoints === 'number'
    ? { epoch, maximumFeeAtomic, basisPoints } : null;
}

async function observedEpoch(coordinator: Coordinator, slot: bigint, allowFallback = true) {
  const cluster = hash(configuredRpcUrl().href);
  try {
    const cached = await coordinator.cached<{ data: unknown; expiresAt: string }>('epoch:' + cluster, alive, async lease => {
      const response = await rpc(coordinator, 'getEpochSchedule', [], { lease });
      const raw = response.value;
      const slotsPerEpoch = exactRpcValue(field(raw, 'slotsPerEpoch'));
      const leaderScheduleSlotOffset = exactRpcValue(field(raw, 'leaderScheduleSlotOffset'));
      const firstNormalEpoch = exactRpcValue(field(raw, 'firstNormalEpoch'));
      const firstNormalSlot = exactRpcValue(field(raw, 'firstNormalSlot'));
      const warmup = field(raw, 'warmup');
      if (slotsPerEpoch === null || leaderScheduleSlotOffset === null || firstNormalEpoch === null || firstNormalSlot === null
        || typeof warmup !== 'boolean' || epochAtSlot(slot, { slotsPerEpoch, leaderScheduleSlotOffset, firstNormalEpoch, firstNormalSlot, warmup }) === null) {
        throw new ServiceError('UNAVAILABLE');
      }
      return { value: { data: { slotsPerEpoch: String(slotsPerEpoch), leaderScheduleSlotOffset: String(leaderScheduleSlotOffset),
        firstNormalEpoch: String(firstNormalEpoch), firstNormalSlot: String(firstNormalSlot), warmup },
        expiresAt: expiry(response.retrievedAt, 86_400_000) }, ttl: 86_400_000 };
    });
    const raw = cached.data;
    const slotsPerEpoch = exactRpcValue(field(raw, 'slotsPerEpoch'));
    const leaderScheduleSlotOffset = exactRpcValue(field(raw, 'leaderScheduleSlotOffset'));
    const firstNormalEpoch = exactRpcValue(field(raw, 'firstNormalEpoch'));
    const firstNormalSlot = exactRpcValue(field(raw, 'firstNormalSlot'));
    const warmup = field(raw, 'warmup');
    if (slotsPerEpoch !== null && leaderScheduleSlotOffset !== null && firstNormalEpoch !== null
      && firstNormalSlot !== null && typeof warmup === 'boolean') {
      const epoch = epochAtSlot(slot, { slotsPerEpoch, leaderScheduleSlotOffset, firstNormalEpoch, firstNormalSlot, warmup });
      if (epoch !== null) return epoch;
    }
  } catch { /* A bounded confirmed interval may establish the epoch. */ }
  if (!allowFallback || coordinator.deadline - Date.now() < 2500) return null;
  try {
    const raw = (await rpc(coordinator, 'getEpochInfo', [{ commitment: 'confirmed' }])).value;
    const epoch = exactRpcValue(field(raw, 'epoch'));
    const absoluteSlot = exactRpcValue(field(raw, 'absoluteSlot'));
    const slotIndex = exactRpcValue(field(raw, 'slotIndex'));
    const slotsInEpoch = exactRpcValue(field(raw, 'slotsInEpoch'));
    return epoch === null || absoluteSlot === null || slotIndex === null || slotsInEpoch === null ? null
      : epochFromConfirmedInterval(slot, { epoch, absoluteSlot, slotIndex, slotsInEpoch });
  } catch { return null; }
}

async function mintIdentity(coordinator: Coordinator, mint: string, snapshot: Awaited<ReturnType<typeof readAccounts>>,
  index: number, enrich: boolean) {
  const account = snapshot.values[index];
  const decoded = decodeMint(account);
  const owner = field(account, 'owner');
  if (!decoded) throw new ServiceError(account === null || (typeof owner === 'string' && !supportedTokenProgram(owner))
    ? 'UNSUPPORTED' : 'UNAVAILABLE');
  const extensions = decoded.extensions?.map(item => item.extension) ?? null;
  const fee = decoded.extensions?.find(item => item.extension === 'transferFeeConfig');
  const older = rate(field(fee?.state, 'olderTransferFee'));
  const newer = rate(field(fee?.state, 'newerTransferFee'));
  const epoch = enrich && older && newer && coordinator.deadline - Date.now() > 2000
    ? await observedEpoch(coordinator, BigInt(snapshot.slot)) : null;
  const transfer = activeTransferFee(decoded.program, extensions, older && newer ? { older, newer } : null, epoch);
  const transferFee = transfer.status === 'present' ? {
    status: 'present' as const, active: transfer.active && { epoch: String(transfer.active.epoch), basisPoints: transfer.active.basisPoints,
      maximumFeeAtomic: String(transfer.active.maximumFeeAtomic) },
  } : transfer;
  return { mint, program: decoded.program, decimals: decoded.decimals, supplyAtomic: decoded.supply, slot: snapshot.slot,
    commitment: 'confirmed' as const, mintAuthority: authority(decoded.mintAuthority), freezeAuthority: authority(decoded.freezeAuthority),
    extensions, transferFee };
}

export function getVerifiedMintState(coordinator: Coordinator, mint: string, minimumRemainingMs = 0) {
  return coordinator.cached<{ identity: Identity; retrievedAt: string; expiresAt: string }>('mint:' + mint,
    value => Date.parse(value.expiresAt) - Date.now() > minimumRemainingMs, async lease => {
    const snapshot = await readAccounts(coordinator, [mint], { lease });
    const identity = await mintIdentity(coordinator, mint, snapshot, 0, false) as Identity;
    return { value: { identity, ...clocked(snapshot.retrievedAt, 30_000) }, ttl: 30_000 };
  });
}

function indexedToken(coordinator: Coordinator, mint: string, minimumRemainingMs = 0) {
  type Data = ReturnType<typeof parseToken>;
  return coordinator.cached<{ data: Data; retrievedAt: string; observedAt: null; expiresAt: string }>('gecko:token:' + mint,
    value => hasTimeRemaining(value.expiresAt, Date.now(), minimumRemainingMs), async lease => {
    const response = await gecko(coordinator, 'token', mint, { lease });
    return { value: { data: parseToken(response.body, mint), ...clocked(response.retrievedAt, 25_000) }, ttl: 25_000 };
  });
}

export function indexedPool(coordinator: Coordinator, pool: string) {
  type Data = ReturnType<typeof parsePoolResponse>;
  return coordinator.cached<{ data: Data; retrievedAt: string; observedAt: null; expiresAt: string }>('gecko:pool:' + pool, alive, async lease => {
    const response = await gecko(coordinator, 'pool', pool, { lease });
    return { value: { data: parsePoolResponse(response.body, pool), ...clocked(response.retrievedAt, 25_000) }, ttl: 25_000 };
  });
}

export async function getVerifiedPoolVaultMeta(coordinator: Coordinator, poolAddress: string, mint: string) {
  type Meta = { poolAddress: string; mints: string[]; dexId: string; vaults: []; retrievedAt: string; expiresAt: string };
  return coordinator.cached<Meta>('pool-identity:' + poolAddress, value => alive(value) && value.mints.includes(mint), async () => {
    const pool = await indexedPool(coordinator, poolAddress);
    const mints = [pool.data.base.mint, pool.data.quote.mint];
    if (!mints.includes(mint)) throw new ServiceError('INVALID');
    // Vault identity remains unknown until a protocol decoder verifies it.
    return { value: { poolAddress, mints, dexId: pool.data.dexId, vaults: [], retrievedAt: pool.retrievedAt,
      expiresAt: expiry(pool.retrievedAt, 300_000) }, ttl: Math.max(0, Date.parse(expiry(pool.retrievedAt, 300_000)) - Date.now()) };
  });
}

export function getVerifiedMarketSnapshot(coordinator: Coordinator, mint: string, pool: string | null, opposite: string | null) {
  const key = 'market-snapshot:' + [mint, pool, opposite].join(':');
  return coordinator.cached<{ identity: Identity; retrievedAt: string; expiresAt: string }>(key,
    value => hasTimeRemaining(value.expiresAt, Date.now(), MARKET_CACHE_HEADROOM_MS), async lease => {
    const addresses = pool && opposite ? [pool, mint, opposite] : [mint];
    const snapshot = await readAccounts(coordinator, addresses, { lease }, true);
    const identity = await mintIdentity(coordinator, mint, snapshot, addresses.length === 3 ? 1 : 0, true) as Identity;
    return { value: { identity, ...clocked(snapshot.retrievedAt, 25_000) }, ttl: Math.max(0, Date.parse(expiry(snapshot.retrievedAt, 25_000)) - Date.now()) };
  });
}

export async function market(coordinator: Coordinator, mint: string, requestedPool?: string) {
  const [tokenResult, initialPool] = await Promise.allSettled([
    indexedToken(coordinator, mint, MARKET_CACHE_HEADROOM_MS),
    requestedPool ? indexedPool(coordinator, requestedPool) : Promise.resolve(null),
  ]);
  const token = tokenResult.status === 'fulfilled' ? tokenResult.value : null;
  const poolAddress = requestedPool ?? token?.data.topPools[0];
  let pool = initialPool.status === 'fulfilled' ? initialPool.value : null;
  let poolError = initialPool.status === 'rejected' ? initialPool.reason : null;
  if (poolAddress && !requestedPool) {
    try { pool = await indexedPool(coordinator, poolAddress); } catch (error) { poolError = error; }
  }
  const oriented = pool && orientedPool(mint, pool.data);
  if (requestedPool && pool && !oriented) throw new ServiceError('INVALID');
  const [chain, outputToken] = await Promise.all([
    getVerifiedMarketSnapshot(coordinator, mint, oriented ? oriented.poolAddress : null,
      oriented ? oriented.output.mint : null).catch(error => ({ error } as const)),
    oriented && pool?.data.dexId === 'meteora-damm-v2'
      ? indexedToken(coordinator, oriented.output.mint).catch(() => null) : Promise.resolve(null),
  ]);
  const listed = [...(oriented && pool ? [poolSummary(pool.data)] : []), ...(token?.data.pools ?? [])];
  const deduped = [...new Map(listed.map(row => [row.poolAddress, row])).values()].slice(0, 12);
  return marketResult.parse({ mint,
    identity: 'identity' in chain ? { status: 'ok', source: 'solana', data: chain.identity, slot: chain.identity.slot,
      ...clocked(chain.retrievedAt, 25_000) } : fail('solana', chain.error),
    referencePrice: token?.data.price_usd ? { status: 'ok', source: 'coingecko', data: { mint, priceUsd: token.data.price_usd },
      ...clocked(token.retrievedAt, 25_000) } : fail('coingecko', tokenResult.status === 'rejected' ? tokenResult.reason : null),
    pools: deduped.length ? { status: 'ok', source: 'coingecko', data: deduped,
      ...clocked(iso(Math.min(...[token?.retrievedAt, pool?.retrievedAt].filter(t => t !== undefined).map(Date.parse))), 25_000) }
      : fail('coingecko', poolError),
    selectedPool: pool && oriented ? { status: 'ok', source: 'coingecko', data: oriented, ...clocked(pool.retrievedAt, 25_000) }
      : fail('coingecko', poolError),
    knownVaults: fail('solana'), stress: fail('derived'),
    outputReferencePrice: oriented && outputToken?.data.price_usd
      ? { status: 'ok', source: 'coingecko', data: { mint: oriented.output.mint, priceUsd: outputToken.data.price_usd },
        ...clocked(outputToken.retrievedAt, 25_000) } : fail('coingecko'),
  });
}

export async function search(coordinator: Coordinator, query: string) {
  type Result = z.infer<typeof searchResult>;
  const cacheKey = isSolanaAddress(query) ? query : query.toLowerCase();
  return coordinator.cached<Result>('search:ranked:' + hash(cacheKey), alive, async lease => {
    const response = await gecko(coordinator, 'search', query, { lease });
    let data = parseSearch(response.body, query);
    if (isSolanaAddress(query)) {
      if (data.length === 0) {
        const token = await indexedToken(coordinator, query).catch(() => null);
        const choice = token && (token.data.pools[0] ?? (token.data.topPools[0]
          ? await indexedPool(coordinator, token.data.topPools[0])
            .then(p => orientedPool(query, p.data) ? poolSummary(p.data) : null).catch(() => null) : null));
        if (token && choice) data = [{ ...choice, mint: query, name: token.data.name ?? null, symbol: token.data.symbol ?? null }];
        else {
          const exactPool = await gecko(coordinator, 'pool', query, { lease }).catch(() => null);
          if (exactPool) {
            const pool = parsePoolResponse(exactPool.body, query);
            data = [pool.base.mint, pool.quote.mint].map(mint => ({ ...poolSummary(pool), mint, name: null, symbol: null }));
          } else {
            const mint = await getVerifiedMintState(coordinator, query).catch(() => null);
            if (mint) throw new ServiceError('UNSUPPORTED');
          }
        }
      }
    }
    const value = searchResult.parse({ status: data.length ? 'ok' : 'empty', source: 'coingecko',
      data: data.length ? data : null, ...clocked(response.retrievedAt, 30_000) });
    return { value, ttl: Math.max(0, Date.parse(expiry(response.retrievedAt, 30_000)) - Date.now()) };
  });
}

export async function quote(coordinator: Coordinator, mint: string, amount: string, client: string): Promise<QuoteOutcome> {
  const amountAtomic = parseU64(amount);
  if (!amountAtomic) return fail('derived', new ServiceError('INVALID'));
  let verified = await getVerifiedMintState(coordinator, mint);
  const intent = quoteIntent(mintSnapshotFromWire(verified.identity), amountAtomic);
  if (intent.status === 'invalid') {
    return { ...fail('derived', new ServiceError('INVALID')), reasonCode: intent.reason.toUpperCase() };
  }
  if (intent.status === 'identity') return {
    source: 'derived', status: 'identity', observedAt: null, retrievedAt: verified.retrievedAt,
    expiresAt: verified.expiresAt, data: { mint: USDC_MINT, amountAtomic: amount },
  };
  return coordinator.cached<QuoteOutcome>(JUPITER_QUOTE_SETTINGS + ':exact-in:' + mint + ':' + amount,
    item => item.status === 'ok' && canReuseQuote(item, Date.now()), async lease => {
      if (Date.parse(verified.expiresAt) - Date.now() < 6000) verified = await getVerifiedMintState(coordinator, mint, 6000);
      const preflight: PermitOptions = { client, lease, fresh: () => alive(verified)
        && quoteIntent(mintSnapshotFromWire(verified.identity), amountAtomic).status === 'routed' };
      const response = await jupiterOrder(coordinator, intent.inputMint, intent.outputMint, amount, preflight);
      const result = normalizeJupiterOrder(intent, { status: 'response', ...response }, response.retrievedAt);
      if (result.status === 'ok' && result.data.router?.toLowerCase() === EXCLUDED_JUPITER_ROUTER) {
        return { value: { ...fail('jupiter'), reasonCode: 'EXCLUDED_ROUTER' }, ttl: 0 };
      }
      return { value: result, ttl: result.status === 'ok' ? Math.max(0, Date.parse(result.expiresAt) - Date.now()) : 0 };
    });
}

export { fail as analysisFailure };
