import 'server-only';

import { z } from 'zod';
import { evidenceResult } from '../contracts/evidence';
import { address } from '../contracts/common';
import { summarizeTrades } from '../math/trades';
import { summarizeHolders } from '../math/holders';
import { summarizeLiquidity } from '../math/liquidity';
import { formatDecimal, nonnegativeDecimal, positiveDecimal } from '../math/exact';
import { analysisFailure, indexedPool } from './analysis';
import { Coordinator, ServiceError } from './coordination';
import type { PermitOptions } from './coordination';
import { ModelRejection, verifiedModel } from './damm-v2';
import { gecko, orientedPool } from './providers';

const row = z.object({ id: z.string().min(1).max(300).optional(), attributes: z.record(z.string(), z.unknown()) });
const date = (value: unknown) => typeof value === 'string' && /Z$/.test(value) ? Date.parse(value) : NaN;
const text = (value: unknown) => typeof value === 'string' ? value : null;
const validAddress = (value: unknown) => address.safeParse(value).data ?? null;
const asset = (value: unknown) => {
  const parsed = nonnegativeDecimal(typeof value === 'number' && Number.isFinite(value) ? String(value) : value);
  return parsed ? formatDecimal(parsed) : null;
};
const fresh = (value: { expiresAt: string }) => Date.parse(value.expiresAt) > Date.now();
const clock = (retrievedAt: string, ttl: number, observedAt: string | null = null) => ({
  retrievedAt, observedAt, expiresAt: new Date(Date.parse(retrievedAt) + ttl).toISOString(),
});
const ttlLeft = (value: { expiresAt: string }) => Math.max(0, Date.parse(value.expiresAt) - Date.now());
const indexed = { source: 'coingecko' as const };
const supportedEvents = new Set(['meteora-damm-v2', 'pumpswap']);
type Timed = ReturnType<typeof clock>;

function sampleCoverage(summary: ReturnType<typeof summarizeTrades> | ReturnType<typeof summarizeLiquidity>) {
  if (!('coverage' in summary) || !summary.coverage || summary.status === 'ok' || summary.status === 'partial') return {};
  const { requestedFrom, requestedTo, observedFrom, observedTo, pages, rows, complete } = summary.coverage;
  return { coverage: { requestedFrom, requestedTo, observedFrom, observedTo, pages, rows, complete } };
}

function evidenceFailure(error: unknown) {
  return error instanceof ServiceError && error.code === 'ENTITLEMENT_REQUIRED'
    ? { ...analysisFailure('coingecko', new ServiceError('UNSUPPORTED')), status: 'unsupported' as const, reasonCode: 'ENTITLEMENT_REQUIRED' }
    : analysisFailure('coingecko', error);
}

export async function fetchPages(coordinator: Coordinator, kind: 'trades' | 'events', key: string,
  window: { startMs: number; endMs: number }, options: PermitOptions) {
  const pageSize = kind === 'trades' ? 300 : 20;
  const schema = z.object({ data: z.array(z.unknown()).max(pageSize),
    meta: z.object({ next_cursor: z.string().min(1).max(2048).nullish() }).optional() });
  const rows: z.infer<typeof row>[] = [];
  let retrievedAt = '';
  let pages = 0;
  let cursor: string | undefined;
  let end: 'exhausted' | 'truncated' | 'failed' = 'truncated';
  const seen = new Set<string>();
  while (pages < 3) {
    try {
      const response = await gecko(coordinator, kind, key, options,
        { from: window.startMs / 1000, to: window.endMs / 1000, cursor });
      const batch = schema.parse(response.body);
      pages++;
      retrievedAt ||= response.retrievedAt;
      for (const entry of batch.data) {
        const parsed = row.safeParse(entry);
        rows.push(parsed.success ? parsed.data : { attributes: {} });
      }
      const next = batch.meta?.next_cursor;
      if (!next) { end = batch.meta === undefined && batch.data.length === pageSize ? 'failed' : 'exhausted'; break; }
      if (seen.has(next)) { end = 'failed'; break; }
      seen.add(next);
      cursor = next;
    } catch (error) {
      if (!pages) throw error;
      end = 'failed';
      break;
    }
  }
  return { rows, retrievedAt, pagination: { pages, end } };
}

const windowFor = (duration: number) => {
  const endMs = Math.floor(Date.now() / 1000) * 1000;
  return { endMs, startMs: endMs - duration };
};
const eventCore = (entry: z.infer<typeof row>) => ({
  eventId: entry.id?.startsWith('solana_') ? entry.id : null, occurredAtMs: date(entry.attributes.block_timestamp),
  transaction: text(entry.attributes.tx_hash),
});

function trades(coordinator: Coordinator, mint: string) {
  return coordinator.cached('evidence:trades:' + mint,
    (value: Timed & { summary: ReturnType<typeof summarizeTrades> }) => fresh(value), async lease => {
      const window = windowFor(3_600_000);
      const raw = await fetchPages(coordinator, 'trades', mint, window, { lease });
      const summary = summarizeTrades(mint, window, raw.pagination, raw.rows.map(entry => ({
        ...eventCore(entry), fromMint: validAddress(entry.attributes.from_token_address), toMint: validAddress(entry.attributes.to_token_address),
        volumeUsd: text(entry.attributes.volume_in_usd), sender: validAddress(entry.attributes.tx_from_address),
        anomalous: typeof entry.attributes.is_anomalous === 'boolean' ? entry.attributes.is_anomalous : null,
      })));
      const value = { ...clock(raw.retrievedAt, 60_000), summary };
      return { value, ttl: ttlLeft(value) };
    });
}

const holderRow = z.object({ rank: z.number().int().min(1).max(20), address, percentage: z.unknown(),
  label: z.string().trim().min(1).max(100).nullish().catch(null) });
function holders(coordinator: Coordinator, mint: string) {
  return coordinator.cached('evidence:holders:' + mint,
    (value: Timed & { rows: { rank: number; address: string; supplyPercent: string | null; label: string | null }[] }) => fresh(value),
    async lease => {
      const response = await gecko(coordinator, 'holders', mint, { lease });
      const envelope = z.object({ data: z.object({ id: z.literal('solana_' + mint).optional(),
        attributes: z.object({ holders: z.array(z.unknown()).max(20), last_updated_at: z.string().optional() }) }) }).parse(response.body);
      const source = envelope.data.attributes;
      const rows = source.holders.map(entry => {
        const result = holderRow.safeParse(entry).data;
        return { rank: result?.rank ?? 0, address: result?.address ?? '', supplyPercent: asset(result?.percentage), label: result?.label ?? null };
      });
      const t = date(source.last_updated_at);
      const value = { ...clock(response.retrievedAt, 120_000, Number.isFinite(t) ? new Date(t).toISOString() : null), rows };
      return { value, ttl: ttlLeft(value) };
    });
}

function events(coordinator: Coordinator, poolAddress: string, pair: { input: { mint: string }; output: { mint: string }; dexId: string }) {
  if (!supportedEvents.has(pair.dexId)) throw new ServiceError('UNSUPPORTED');
  type Summary = ReturnType<typeof summarizeLiquidity>;
  type Recent = { id: string; timestamp: string; tx: string | null; kind: 'add' | 'remove'; usd: string | null;
    legs: { mint: string; amount: string }[] };
  return coordinator.cached('evidence:events:' + [poolAddress, pair.input.mint, pair.output.mint].join(':'),
    (value: Timed & { summary: Summary; recent: Recent[]; outsideWindow: boolean }) => fresh(value), async lease => {
      const window = windowFor(86_400_000);
      const raw = await fetchPages(coordinator, 'events', poolAddress, window, { lease });
      const parsed = raw.rows.map(entry => {
        const a = entry.attributes;
        const kind: 'add' | 'remove' | null = a.kind === 'add' || a.kind === 'remove' ? a.kind : null;
        const legs = [[a.base_token_address, a.base_token_amount], [a.quote_token_address, a.quote_token_amount]].flatMap(([mint, quantity]) => {
          const address = validAddress(mint);
          const value = positiveDecimal(quantity);
          return address && value ? [{ mint: address, nativeAmount: text(quantity) }] : [];
        });
        const related = legs.some(leg => leg.mint === pair.input.mint) && legs.some(leg => leg.mint === pair.output.mint);
        return { ...eventCore(entry), poolAddress, kind, legs: related ? legs : [], usd: asset(a.volume_in_usd) };
      });
      const summary = summarizeLiquidity(poolAddress, pair.output.mint, window, { status: 'indexed', pagination: raw.pagination, rows: parsed });
      const outsideWindow = raw.pagination.end === 'exhausted' && parsed.length > 0
        && parsed.every(event => Number.isFinite(event.occurredAtMs) && event.occurredAtMs < window.startMs);
      const seen = new Set<string>();
      const recent = parsed.sort((a, b) => b.occurredAtMs - a.occurredAtMs).flatMap((event): Recent[] => {
        if (!event.eventId || seen.has(event.eventId) || !event.kind || event.legs.length !== 2
          || event.occurredAtMs < window.startMs || event.occurredAtMs > window.endMs || !Number.isFinite(event.occurredAtMs)) return [];
        seen.add(event.eventId);
        return [{ id: event.eventId, timestamp: new Date(event.occurredAtMs).toISOString(),
          tx: event.transaction && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(event.transaction) ? event.transaction : null,
          kind: event.kind, usd: event.usd, legs: event.legs.map(leg => ({ mint: leg.mint, amount: asset(leg.nativeAmount)! })) }];
      }).slice(0, 8);
      const value = { ...clock(raw.retrievedAt, 30_000), summary, recent, outsideWindow };
      return { value, ttl: ttlLeft(value) };
    });
}

export async function evidence(coordinator: Coordinator, mint: string, poolAddress: string, analysisId: string) {
  const pool = await indexedPool(coordinator, poolAddress).then(result => {
    const pair = orientedPool(mint, result.data);
    if (!pair) throw new ServiceError('INVALID');
    return pair;
  }).catch(error => ({ error } as const));
  if ('error' in pool && pool.error instanceof ServiceError && pool.error.code === 'INVALID') throw pool.error;
  const poolOk = !('error' in pool);
  const [tradeResult, holderResult, rawEvents, rawModel] = await Promise.allSettled([
    trades(coordinator, mint),
    holders(coordinator, mint),
    poolOk ? Promise.resolve().then(() => events(coordinator, poolAddress, pool)) : Promise.reject(pool.error),
    poolOk && pool.dexId === 'meteora-damm-v2'
      ? verifiedModel(coordinator, poolAddress, mint, pool.output.mint)
      : Promise.reject(new ModelRejection(poolOk ? 'UNSUPPORTED_PROTOCOL' : 'POOL_IDENTITY_UNAVAILABLE')),
  ]);
  const model = rawModel.status === 'fulfilled' ? rawModel.value : null;
  const tags = model ? [{ mint, address: model.targetVault, verifiedAuthority: model.authority }] : [];
  const t = tradeResult.status === 'fulfilled' ? tradeResult.value : null;
  const h = holderResult.status === 'fulfilled' ? holderResult.value : null;
  const l = rawEvents.status === 'fulfilled' ? rawEvents.value : null;
  const holderData = h ? summarizeHolders(mint, h.rows.map(row => ({
    ...row, entityId: row.address, entityKind: row.address === model?.targetVault ? 'token_account' as const
      : row.address === model?.authority ? 'owner' as const : 'unknown' as const,
  })), tags) : null;
  const times = (v: Timed) => ({ retrievedAt: v.retrievedAt, expiresAt: v.expiresAt, observedAt: v.observedAt });
  const modelTimes = model ? { retrievedAt: model.retrievedAt, expiresAt: model.expiresAt, observedAt: null, slot: model.slot } : null;
  return evidenceResult.parse({ mint, poolAddress, analysisId,
    trades: t ? { ...indexed, ...times(t), status: t.summary.status,
      ...sampleCoverage(t.summary),
      data: t.summary.status === 'ok' || t.summary.status === 'partial' ? t.summary : null }
      : evidenceFailure(tradeResult.status === 'rejected' && tradeResult.reason),
    holders: h && holderData ? { ...indexed, ...times(h), status: holderData.status,
      data: holderData.status === 'ok' || holderData.status === 'partial' ? holderData : null }
      : evidenceFailure(holderResult.status === 'rejected' && holderResult.reason),
    liquidity: l ? { ...indexed, ...times(l), status: l.outsideWindow ? 'empty' : l.summary.status,
      ...sampleCoverage(l.summary),
      ...(l.outsideWindow ? { reasonCode: 'OUTSIDE_WINDOW' } : {}),
      data: l.summary.status === 'ok' || l.summary.status === 'partial' ? { ...l.summary, events: l.recent } : null }
      : evidenceFailure(rawEvents.status === 'rejected' && rawEvents.reason),
    vaultTags: model ? { source: 'solana', status: 'ok', data: tags, ...modelTimes } : analysisFailure('solana'),
    model: model ? { source: 'solana', status: 'ok', data: model, ...modelTimes }
      : rawModel.status === 'rejected' && rawModel.reason instanceof ModelRejection
        ? { ...analysisFailure('solana'), status: 'unsupported', reasonCode: rawModel.reason.code }
        : analysisFailure('solana', rawModel.status === 'rejected' && rawModel.reason),
  });
}
