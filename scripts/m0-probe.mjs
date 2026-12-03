import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { quoteExpiry } from './m0-jupiter-expiry.mjs';

const phase = process.argv[3] ?? 'providers';
if (process.argv[2] !== '--live' || !['providers', 'redis', 'pools', 'jupiter-expiry'].includes(phase)) {
  console.error('Usage: npm run probe:m0 -- --live [providers|redis|pools|jupiter-expiry]');
  process.exit(2);
}

const env = process.env;
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const weth = '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs';
const bern = 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo';
const thin = '4SiCx7VTb3iJfErGEXyAK4XKYUpntxWYoxks7NDHpump';
const thinPool = '2VXrHBZjLpf7PoLaLi6h8xJiExRid4nVLAWLHhHMGxRj';
const lean = 'B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111';
const leanPool = '6VxucyJRTbi6WzX3wSZe4bpW5eHHC4EeJrCcsJXhynPw';
const caps = { CoinGecko: 18, Jupiter: 3, RPC: 5, Meteora: 2, Redis: 5 };
const counts = Object.fromEntries(Object.keys(caps).map(name => [name, 0]));
const stopped = new Set();
let lastQuoteStart;

function report(check, details) {
  console.log(JSON.stringify({ check, ...details }));
}

async function read(provider, name, url, options) {
  if (!url || stopped.has(provider) || counts[provider] >= caps[provider]) return null;
  if (provider === 'Jupiter' && lastQuoteStart !== undefined) {
    const until = lastQuoteStart + 1_300;
    while (performance.now() < until) await delay(Math.ceil(until - performance.now()));
  }
  const started = performance.now();
  const spacingMs = provider === 'Jupiter' && lastQuoteStart !== undefined
    ? Math.floor(started - lastQuoteStart) : undefined;
  if (provider === 'Jupiter') lastQuoteStart = started;
  counts[provider]++;
  try {
    const response = await fetch(url, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(7_000),
    });
    if ([401, 403, 429].includes(response.status)) stopped.add(provider);
    const unsafeIntegerFields = new Set();
    const body = JSON.parse(await response.text(), (key, value, context) => {
      if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
        && /^-?\d+$/.test(context.source ?? '')) {
        unsafeIntegerFields.add(/^[a-zA-Z_][a-zA-Z_0-9]{0,60}$/.test(key) ? key : '<index>');
        return context.source;
      }
      return value;
    });
    report(name, {
      status: response.status, spacingMs, ms: Math.round(performance.now() - started),
      rateHeaders: ['retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']
        .filter(key => response.headers.has(key)),
      unsafeIntegerFields: [...unsafeIntegerFields],
    });
    return { ok: response.ok, body, retrievedAtMs: Date.now() };
  } catch {
    stopped.add(provider);
    report(name, { result: 'transport-or-response-failure', spacingMs });
    return null;
  }
}

function privateHttps(value, hostPattern) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash
      && !url.port && (!hostPattern || hostPattern.test(url.hostname))) return url;
  } catch {
    // Config errors are reported by name only.
  }
  return null;
}

const prefix = '/onchain/networks/solana';
const include = 'base_token,quote_token,dex';

async function gecko(name, path, params) {
  if (!env.COINGECKO_API_KEY) return null;
  const url = new URL('https://pro-api.coingecko.com/api/v3' + path);
  url.search = new URLSearchParams(params);
  const result = await read('CoinGecko', name, url, { headers: { 'x-cg-pro-api-key': env.COINGECKO_API_KEY } });
  if (!result?.ok) return null;
  const { data, meta, included } = result.body;
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  const first = rows[0];
  const attributes = first?.attributes ?? first ?? {};
  report(name + '-schema', {
    rows: rows.length, includedCount: included?.length,
    fields: Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, value === null ? 'null' : typeof value])),
    eventId: typeof first?.id, relationships: Object.keys(first?.relationships ?? {}),
    dex: ['meteora-damm-v2', 'pumpswap'].includes(first?.relationships?.dex?.data?.id)
      ? first.relationships.dex.data.id : undefined,
    hasNextCursor: typeof meta?.next_cursor === 'string' && Boolean(meta.next_cursor),
    holderFields: name === 'holders' ? Object.keys(attributes.holders?.[0] ?? {}) : undefined,
    quotaFields: data === undefined && name === 'quota'
      ? Object.fromEntries(Object.entries(result.body).filter(([key, value]) => /^(current|monthly|remaining|rate|plan)/.test(key)
        && typeof value === 'number')) : undefined,
  });
  return result.body;
}

async function rpc(method, params) {
  const result = await read('RPC', method, privateHttps(env.SOLANA_RPC_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'm0', method, params }),
  });
  if (result?.ok && result.body.id === 'm0' && !result.body.error) return result.body.result;
  if (result?.ok) report(method + '-schema', { result: 'rpc-error-or-invalid-envelope' });
  return null;
}

function mintInfo(account) {
  const data = account?.data?.parsed;
  const info = data?.info;
  const tokenProgram = { splToken: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' };
  if (![tokenProgram.splToken, tokenProgram.token2022].includes(account?.owner) || data?.type !== 'mint'
    || info?.isInitialized !== true || !/^\d{1,20}$/.test(info.supply)
    || typeof info.supply !== 'string' || !Number.isInteger(info.decimals) || info.decimals < 0 || info.decimals > 18
    || BigInt(info.supply) > 18446744073709551615n) return null;
  return info;
}

async function quote(label, mint, info, amount) {
  if (!env.JUPITER_API_KEY || !info || amount <= 0n || amount > BigInt(info.supply)) return;
  const url = new URL('https://api.jup.ag/swap/v2/order');
  url.search = new URLSearchParams({ inputMint: mint, outputMint: usdc, amount: String(amount) });
  const result = await read('Jupiter', label, url, { headers: { 'x-api-key': env.JUPITER_API_KEY } });
  if (!result) return;
  const body = result.body;
  const valid = result.ok && body.inputMint === mint && body.outputMint === usdc
    && body.swapMode === 'ExactIn' && body.inAmount === String(amount)
    && typeof body.outAmount === 'string' && /^\d{1,20}$/.test(body.outAmount)
    && BigInt(body.outAmount) > 0n && BigInt(body.outAmount) <= 18446744073709551615n
    && !body.error && body.errorCode == null && !body.errorMessage && body.taker == null && body.transaction == null;
  const noRoute = [body.error, body.errorMessage].some(value => typeof value === 'string'
    && /^(insufficient liquidity|no routes? found)\.?$/i.test(value));
  const expiry = quoteExpiry(body, result.retrievedAtMs);
  report(label + '-schema', {
    result: valid && expiry.status === 'current' ? 'usable-quote'
      : valid && expiry.status === 'stale' ? 'stale' : noRoute ? 'explicit-no-route' : 'unavailable',
    amountTypes: [typeof body.inAmount, typeof body.outAmount],
    exactIn: body.swapMode === 'ExactIn', expiry: expiry.source, feeBps: typeof body.feeBps,
    router: ['metis', 'dflow', 'okx', 'jupiterz'].includes(body.router) ? body.router : 'unknown',
    transactionPresent: body.transaction != null, takerPresent: body.taker != null,
  });
  return valid && expiry.status === 'current';
}

async function providers() {
  await gecko('quota', '/key');
  await gecko('solana-search', '/onchain/search/pools', { query: lean, network: 'solana', include });
  await gecko('fee-mint-search', '/onchain/search/pools', { query: bern, network: 'solana', include });
  await gecko('thin-composition', `${prefix}/pools/${thinPool}`, { include, include_composition: 'true' });
  await gecko('damm-composition', `${prefix}/pools/${leanPool}`, { include, include_composition: 'true' });
  const to = Math.floor(Date.now() / 1000);
  const tradeParams = { from: to - 3600, to, include_anomalous: 'true', per_page: 300 };
  const tradePath = `${prefix}/tokens/${lean}/trades/range`;
  const trades = await gecko('trade-page-1', tradePath, tradeParams);
  if (trades?.meta?.next_cursor) {
    await gecko('trade-page-2', tradePath, { ...tradeParams, cursor: trades.meta.next_cursor });
  }
  await gecko('holders', `${prefix}/tokens/${lean}/top_holders`, { holders: 20 });
  await gecko('damm-lp-events', `${prefix}/pools/${leanPool}/liquidity_events`, { per_page: 20 });
  await gecko('pumpswap-lp-events', `${prefix}/pools/${thinPool}/liquidity_events`, { per_page: 20 });
  const mints = [weth, usdc, thin, bern];
  const snapshot = await rpc('getMultipleAccounts', [mints, { commitment: 'confirmed', encoding: 'jsonParsed' }]);
  const [wethInfo, usdcInfo, thinInfo, bernInfo] = mints.map((_, index) => mintInfo(snapshot?.value?.[index]));
  report('mint-read', {
    slot: Number.isSafeInteger(snapshot?.context?.slot) ? String(snapshot.context.slot) : undefined,
    wethVerified: Boolean(wethInfo), usdcDecimalsVerified: usdcInfo?.decimals === 6,
    thinVerified: Boolean(thinInfo), bernVerified: Boolean(bernInfo),
  });
  if (usdcInfo?.decimals === 6) {
    if (wethInfo) await quote('deep-weth-quote', weth, wethInfo, 10n ** BigInt(wethInfo.decimals) / 10n);
    if (thinInfo) await quote('thin-quote', thin, thinInfo, BigInt(thinInfo.supply) / 100n);
  }
  const fee = bernInfo?.extensions?.find(item => item.extension === 'transferFeeConfig')?.state;
  if (fee) {
    const schedule = await rpc('getEpochSchedule', []);
    const slot = snapshot.context.slot;
    const scheduleSafe = [slot, schedule?.firstNormalSlot, schedule?.firstNormalEpoch, schedule?.slotsPerEpoch]
      .every(value => Number.isSafeInteger(value) && value >= 0);
    const epoch = scheduleSafe && slot >= schedule.firstNormalSlot && schedule.slotsPerEpoch > 0
      ? BigInt(schedule.firstNormalEpoch) + (BigInt(slot) - BigInt(schedule.firstNormalSlot)) / BigInt(schedule.slotsPerEpoch) : null;
    const parseAtomic = value => /^(0|[1-9]\d{0,19})$/.test(String(value)) && (typeof value === 'string' || Number.isSafeInteger(value))
      && BigInt(value) <= 18446744073709551615n;
    const active = epoch !== null && parseAtomic(fee.newerTransferFee?.epoch)
      ? epoch >= BigInt(fee.newerTransferFee.epoch) ? fee.newerTransferFee : fee.olderTransferFee : null;
    const verified = Number.isInteger(active?.transferFeeBasisPoints)
      && active.transferFeeBasisPoints >= 0 && active.transferFeeBasisPoints <= 10_000 && parseAtomic(active.maximumFee);
    report('active-transfer-fee', {
      epoch: epoch?.toString(), activeBps: verified ? active.transferFeeBasisPoints : undefined,
      capAtomic: verified ? String(active.maximumFee) : undefined, verified,
    });
    if (usdcInfo?.decimals === 6) await quote('fee-mint-quote', bern, bernInfo, 100n * 10n ** BigInt(bernInfo.decimals));
  } else {
    report('active-transfer-fee', { verified: false });
  }
  const url = new URL('https://damm-v2.datapi.meteora.ag/pools');
  url.search = new URLSearchParams({ page: 1, page_size: 30, sort_by: 'tvl:desc' });
  const pools = await read('Meteora', 'damm-metadata', url);
  if (pools?.ok) {
    const rows = pools.body.data ?? pools.body.pools ?? pools.body;
    report('damm-metadata-schema', { count: Array.isArray(rows) ? rows.length : null, fields: Object.keys(rows?.[0] ?? pools.body) });
  }
}

async function redis() {
  const url = privateHttps(env.UPSTASH_REDIS_REST_URL, /^[a-z0-9-]+\.upstash\.io$/);
  if (!url || !env.UPSTASH_REDIS_REST_TOKEN) {
    report('redis-config', { ready: false });
    process.exitCode = 1;
    return;
  }
  const key = 'm0:redis-smoke:' + randomUUID();
  const script = `
    local now = redis.call('TIME')
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then redis.call('PEXPIRE', KEYS[1], 20000) end
    return {now[1], now[2], count, redis.call('PTTL', KEYS[1])}
  `;
  const evaluate = () => read('Redis', 'redis-eval', url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.UPSTASH_REDIS_REST_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(['EVAL', script, '1', key]),
  });
  const results = await Promise.all([evaluate(), evaluate()]);
  const rows = results.map(response => response?.body?.result);
  const valid = rows.every(row => Array.isArray(row) && row.length === 4
    && /^\d{10}$/.test(row[0]) && /^\d{1,6}$/.test(row[1]) && row[3] > 0 && row[3] <= 20_000)
    && rows.map(row => row[2]).sort().join(',') === '1,2';
  report('redis-time-ttl-atomic', { passed: valid });
  if (!valid) process.exitCode = 1;
}

if (phase === 'jupiter-expiry') {
  const snapshot = await rpc('getMultipleAccounts', [[weth, usdc], { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const [input, output] = [mintInfo(snapshot?.value?.[0]), mintInfo(snapshot?.value?.[1])];
  const usable = input?.decimals >= 1 && output?.decimals === 6
    && await quote('deep-weth-expiry', weth, input, 10n ** BigInt(input.decimals - 1));
  if (!usable) process.exitCode = 1;
} else if (phase === 'pools') {
  const { verifyPools } = await import('./m0-pools.mjs');
  await verifyPools({ read, rpc, report, gecko, mintInfo });
} else {
  await (phase === 'redis' ? redis() : providers());
}
report('attempts', counts);
