'use client';

import dynamic from 'next/dynamic';
import Image from 'next/image';
import Link from 'next/link';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { z } from 'zod';
import { marketResult, mintSnapshotFromWire, searchResult } from '../lib/contracts/analysis';
import type { QuoteOutcome } from '../lib/contracts/quote';
import { quoteResult } from '../lib/contracts/quote';
import { normalizePosition, planQuoteLadder, projectPositionUnit } from '../lib/math/position';
import type { NormalizedPosition, PositionUnit } from '../lib/math/position';
import { analysisKey, comparisonShare, evaluateQuoteCohort, isCurrentQuote, ladderPosition } from '../lib/math/quote';
import { USDC_MINT, WRAPPED_SOL_MINT } from '../lib/solana/validation';
import type { ChartPoint } from './exit-chart';
import { evidenceResult } from '../lib/contracts/evidence';
import { MarketEvidence, StressLab, evidenceFresh } from './market-evidence';
import { routeProvenance } from '../lib/math/route-provenance';
import { ANALYSIS_CLOCK_HEADER, ANALYSIS_START_HEADROOM_MS, hasTimeRemaining, serverTimeAtReceipt } from '../lib/contracts/analysis-time';
import { JUPITER_QUOTE_SETTINGS, QUOTE_MAX_AGE_MS } from '../lib/contracts/quote-expiry';

const ExitChart = dynamic(() => import('./exit-chart').then(module => module.ExitChart), {
  ssr: false, loading: () => <div className="chart skeleton" aria-label="Loading exit curve" />,
});
type Market = z.infer<typeof marketResult>;
type Candidate = NonNullable<z.infer<typeof searchResult>['data']>[number];
type Selection = { mint: string; poolAddress?: string; name: string | null; symbol: string | null };
type Context = Parameters<typeof evaluateQuoteCohort>[0];
type Attempt = Parameters<typeof evaluateQuoteCohort>[1][number];
type Execution = { context: Context; position: NormalizedPosition; attempts: Attempt[];
  planned: readonly bigint[]; skipped: { kind: string; reason: string; presetUsd?: string; amountAtomic?: bigint }[];
  running: boolean; timedOut?: boolean };
function marketVaults(market: Market | null, now: number) {
  const observation = market?.knownVaults;
  if (!observation?.expiresAt || Date.parse(observation.expiresAt) <= now) return [];
  return observation.data?.vaults.map(vault => ({ ...vault, slot: BigInt(vault.slot),
    balanceAtomic: BigInt(vault.balanceAtomic), verified: true })) ?? [];
}
const presets = [
  { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', name: 'Jupiter', symbol: 'JUP', label: 'Deep control', unit: 'token', amount: '100' },
  { mint: '4SiCx7VTb3iJfErGEXyAK4XKYUpntxWYoxks7NDHpump', poolAddress: '2VXrHBZjLpf7PoLaLi6h8xJiExRid4nVLAWLHhHMGxRj',
    name: 'GlidePup', symbol: 'GLIDEPUP', label: 'Thin pool', unit: 'token', amount: '100000' },
  { mint: 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo', name: 'BERN', symbol: 'BERN',
    label: 'Transfer fee', unit: 'token', amount: '100' },
  { mint: '8sWe4GzK1YqG3vyzKHf8ZyB1WB5asofw2o6TqgFePtPo', poolAddress: 'DCyrA6dumbKmSZk77cWv1wfZfjtBDYQjLjoHwvBxK3U1',
    name: 'LOAD', symbol: 'LOAD', label: 'Liquidity simulation', unit: 'token', amount: '2500000' },
] as const;
const simulationPreset = presets[3];
const skippedReason: Record<string, string> = {
  duplicate: 'Already included at the same token quantity', over_supply: 'Above verified mint supply',
  u64_overflow: 'Above the supported atomic amount', zero_amount: 'Below one atomic unit',
  invalid_amount: 'Below one atomic unit or invalid quantity',
};
const statusText: Record<string, string> = {
  no_route: 'No full route', throttled: 'Rate limited', stale: 'Expired', partial: 'Partial quote', invalid: 'Invalid position',
  incompatible: 'Incompatible quote', unsupported: 'Unsupported', unavailable: 'Unavailable', identity: 'Already in USDC',
};
const reasonText: Record<string, string> = {
  over_supply: 'This position exceeds the verified mint supply.',
  u64_overflow: 'This position exceeds the supported atomic amount.',
  price_unavailable: 'Position value is unavailable. Enter the quantity in tokens.',
  input_precision: 'Use up to eight decimal places in USD or the supported precision in token mode.',
  unsupported_precision: 'This mint uses unsupported token precision.',
  invalid_amount: 'Enter a positive amount that is at least one atomic unit.',
  invalid_supply: 'A positive mint supply could not be verified.',
};
const quoteReason: Record<string, string> = {
  INVALID_OR_UNKNOWN_EXPIRY: 'Quote expiry could not be verified.',
  INVALID_QUOTE: 'Provider amounts, assets or quote format could not be verified.',
  INPUT_AMOUNT_MISMATCH: 'The provider quoted a different input quantity.',
  PROVIDER_FAILURE: 'The quote provider rejected or could not fulfill the request.',
  TIMEOUT: 'The quote or verification timed out.',
  UNAVAILABLE: 'The request could not be verified within the analysis window.',
  UNSUPPORTED: 'The mint or provider response is unsupported.',
  EXCLUDED_ROUTER: 'The returned route falls outside this analysis’s routing policy.',
};

function amount(value: string | null | undefined, max = 2) {
  if (value == null) return '—';
  const [whole, fraction = ''] = value.split('.');
  const significant = fraction.search(/[1-9]/);
  const places = /^-?0$/.test(whole) && significant >= 0 ? Math.max(max, significant + 2) : max;
  if (whole.length > 22) return value;
  const displayed = fraction.slice(0, places);
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (displayed ? '.' + displayed : '');
}
const usd = (value: string | null | undefined, decimals = 2) => value == null ? '—' : value.startsWith('-')
  ? '−$' + amount(value.slice(1), decimals) : '$' + amount(value, decimals);
const percent = (value: string | null | undefined) => value == null ? '—' : amount(value) + '%';
const short = (address: string) => address.slice(0, 6) + '…' + address.slice(-5);
const time = (value: string) => new Date(value).toISOString().slice(11, 19) + ' UTC';
const wallTime = () => Date.now();
const monotonicTime = () => performance.now();
const capped = (value: string | null | undefined) => {
  if (value == null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && Math.abs(numeric) <= 1e18 ? numeric : null;
};

function Icon({ kind }: { kind: 'search' | 'arrow' }) {
  const paths = { search: 'm16 16 4 4 M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
    arrow: 'M5 12h14m-6-6 6 6-6 6' };
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]} /></svg>;
}

function Title({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return <div className="panel-title"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{right}</div>;
}

async function readJson(path: string, signal: AbortSignal, data?: object) {
  const started = performance.now();
  const response = await fetch(path, { signal, cache: 'no-store', ...(data ? { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}) });
  const received = performance.now();
  const clockHeader = response.headers.get(ANALYSIS_CLOCK_HEADER);
  const sentAt = serverTimeAtReceipt(clockHeader, 0);
  const serverNow = serverTimeAtReceipt(clockHeader, received - started);
  if (clockHeader && serverNow === null) throw new Error('Invalid analysis response clock');
  return { payload: await response.json(), status: response.status, retryAfter: response.headers.get('retry-after'),
    clock: serverNow === null || sentAt === null ? null : { serverNow, received, sentAt } };
}

function futureObservation(observation: { observedAt: string | null; retrievedAt: string | null }, sentAt: number | undefined) {
  return sentAt !== undefined && [observation.observedAt, observation.retrievedAt]
    .some(timestamp => timestamp !== null && Date.parse(timestamp) > sentAt);
}

export function ExitDepth({ showLegal }: { showLegal: boolean }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: {
    retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchOnMount: false, staleTime: Infinity, gcTime: 60_000,
  } } }));
  return <QueryClientProvider client={client}><Workspace showLegal={showLegal} /></QueryClientProvider>;
}

function Workspace({ showLegal }: { showLegal: boolean }) {
  const [field, setField] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selected, setSelected] = useState<Selection | null>(null);
  const [market, setMarket] = useState<Market | null>(null);
  const [marketMessage, setMarketMessage] = useState('');
  const [marketBusy, setMarketBusy] = useState(false);
  const [entry, setEntry] = useState('1000');
  const [unit, setUnit] = useState<PositionUnit>('usd');
  const [roundDown, setRoundDown] = useState(false);
  const [fixed, setFixed] = useState<NormalizedPosition | null>(null);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [now, setNow] = useState(0);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [zoom, setZoom] = useState(false);
  const marketRequest = useRef<AbortController | null>(null);
  const quoteRequest = useRef<AbortController | null>(null);
  const method = useRef<HTMLDialogElement>(null);
  const serverOffset = useRef<number | null>(null);
  const lastServerTime = useRef(0);
  const analysisTime = () => serverOffset.current === null ? wallTime()
    : Math.max(lastServerTime.current, serverOffset.current + monotonicTime());

  function syncTime(reply: Awaited<ReturnType<typeof readJson>>) {
    const previous = analysisTime();
    if (reply.clock) {
      const offset = reply.clock.serverNow - reply.clock.received;
      if (serverOffset.current !== null) lastServerTime.current = previous;
      serverOffset.current = offset;
    }
    const current = analysisTime();
    setNow(current);
    return current;
  }

  useEffect(() => {
    return () => { marketRequest.current?.abort(); quoteRequest.current?.abort(); };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(field.trim()), 360);
    return () => clearTimeout(timer);
  }, [field]);

  const query = useQuery({
    queryKey: ['token-search', searchTerm],
    enabled: !selected && searchTerm.length >= 2 && field.trim() === searchTerm,
    staleTime: 25_000,
    queryFn: async ({ signal }) => {
      const reply = await readJson('/api/search?' + new URLSearchParams({ query: searchTerm }), signal);
      const parsed = searchResult.safeParse(omitRequestId(reply.payload));
      return parsed.success ? { status: parsed.data.status, data: parsed.data.data, retry: reply.retryAfter, reason: parsed.data.reasonCode }
        : { status: String(reply.payload.status ?? 'unavailable'), data: null, retry: reply.retryAfter, reason: reply.payload.reasonCode };
    },
  });
  const searchVisible = !selected && field.trim().length >= 2;
  const pool = market?.selectedPool.data;
  const evidencePool = selected && market?.mint === selected.mint ? pool?.poolAddress ?? selected.poolAddress : undefined;
  const evidenceMint = selected?.mint;
  const evidenceQuery = useQuery({
    queryKey: ['evidence', evidenceMint, evidencePool],
    enabled: !!evidenceMint && !!evidencePool,
    queryFn: async ({ signal }) => {
      const analysisId = crypto.randomUUID();
      const reply = await readJson('/api/analyze/evidence', signal, { mint: evidenceMint, poolAddress: evidencePool, analysisId });
      const data = evidenceResult.safeParse(omitRequestId(reply.payload));
      if (!data.success || data.data.mint !== evidenceMint || data.data.poolAddress !== evidencePool || data.data.analysisId !== analysisId) {
        throw new Error('Evidence request unavailable');
      }
      if (!signal.aborted && serverOffset.current === null) syncTime(reply);
      return data.data;
    },
  });
  const evidence = evidenceQuery.data ?? null;
  useEffect(() => {
    function update() { setNow(analysisTime()); }
    const deadlines = [market?.identity, market?.referencePrice, market?.selectedPool, market?.knownVaults,
      market?.outputReferencePrice, evidence?.model, evidence?.trades, evidence?.holders, evidence?.liquidity,
      execution?.context.reference, execution?.context.verification, ...(execution?.attempts.map(attempt => attempt.outcome) ?? [])]
      .flatMap(value => value?.expiresAt ? [Date.parse(value.expiresAt)] : []);
    for (const value of [execution?.context.reference, execution?.context.verification,
      ...(execution?.attempts.map(attempt => attempt.outcome) ?? [])]) {
      if (value?.retrievedAt) deadlines.push(Date.parse(value.retrievedAt) + QUOTE_MAX_AGE_MS + 1);
      if (value?.observedAt) deadlines.push(Date.parse(value.observedAt) + QUOTE_MAX_AGE_MS + 1);
    }
    const current = analysisTime();
    const next = Math.min(...deadlines.filter(expiry => expiry > now));
    const timer = Number.isFinite(next) ? setTimeout(update, Math.max(0, Math.ceil(next - current))) : undefined;
    document.addEventListener('visibilitychange', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [market, evidence, execution, now]);
  const results = searchVisible && field.trim() === searchTerm ? query.data?.data : null;
  const identity = market?.identity.data;
  const mint = identity ? mintSnapshotFromWire(identity) : null;
  const marketFresh = market?.identity.status === 'ok' && isCurrentQuote(market.identity, now);
  const reference = market?.referencePrice;
  const price = reference?.status === 'ok' && isCurrentQuote(reference, now)
    ? reference.data.priceUsd : null;
  const normalized = mint ? normalizePosition(fixed ? { unit: 'token', value: fixed.tokenQuantity } : { unit, value: entry, roundDown },
    mint, price, marketVaults(market, now)) : null;
  const selectedSymbol = selected?.symbol ?? (selected ? short(selected.mint) : '');
  const cohort = execution ? evaluateQuoteCohort(execution.context, execution.attempts, now) : null;
  const custom = cohort?.points.find(point => point.amountAtomic === execution?.position.amountAtomic.toString());
  const customAttempt = execution?.attempts.find(point => point.amountAtomic === execution.position.amountAtomic);
  const signedGap = custom?.metrics?.shortfallPercent;
  const verifiedModel = evidence?.model?.status === 'ok' && evidenceFresh(evidence.model, now) ? evidence.model.data : null;
  const fixedAmount = execution?.position.amountAtomic ?? (normalized?.status === 'ok' ? normalized.amountAtomic : null);
  const exceedsVerifiedVaultBound = verifiedModel && mint?.decimals === verifiedModel.inputDecimals && fixedAmount !== null
    && fixedAmount > BigInt(verifiedModel.supply) - BigInt(verifiedModel.physicalInput);
  const customShare = custom?.metrics?.referenceUsd
    ? comparisonShare(custom.metrics.proceedsUsdc, custom.metrics.referenceUsd) : null;

  function stopQuote() {
    quoteRequest.current?.abort();
    setExecution(null);
    setNotice('');
    setZoom(false);
  }

  async function loadMarket(selection: Selection) {
    marketRequest.current?.abort();
    const controller = new AbortController();
    marketRequest.current = controller;
    setNow(analysisTime());
    setMarketBusy(true);
    setMarketMessage('');
    try {
      const reply = await readJson('/api/analyze/market', controller.signal,
        { mint: selection.mint, poolAddress: selection.poolAddress });
      if (controller.signal.aborted) return;
      const parsed = marketResult.safeParse(omitRequestId(reply.payload));
      if (!parsed.success || parsed.data.mint !== selection.mint
        || [parsed.data.identity, parsed.data.referencePrice].some(value => futureObservation(value, reply.clock?.sentAt))) {
        setMarketMessage(reply.status === 429 ? 'Market data is rate limited. Try again shortly.'
          : reply.status === 400 ? 'This pool does not match the selected mint.' : 'Market data is unavailable. Try again.');
        return;
      }
      syncTime(reply);
      setMarket(parsed.data);
      if (parsed.data.identity.status !== 'ok') setMarketMessage(parsed.data.identity.status === 'throttled'
        ? 'Token verification is rate limited. Try again shortly.' : 'Token supply and precision could not be verified.');
      return parsed.data;
    } catch {
      if (!controller.signal.aborted) setMarketMessage('Market data is unavailable. Try again.');
    } finally {
      if (!controller.signal.aborted) setMarketBusy(false);
    }
  }

  function select(selection: Selection, preset?: { amount: string; unit: PositionUnit }) {
    stopQuote();
    setFixed(null);
    setSelected(selection);
    setMarket(null);
    setField('');
    setCopied(false);
    if (preset) { setEntry(preset.amount); setUnit(preset.unit); }
    void loadMarket(selection);
  }

  function edit(value: string) { stopQuote(); setFixed(null); setEntry(value); }

  function changeUnit(next: PositionUnit) {
    if (next === unit) return;
    if (marketBusy) stopQuote();
    if (normalized?.status === 'ok') {
      const projected = projectPositionUnit(normalized, next);
      if (projected.value === null) { setNotice('A current reference price is needed for USD input.'); return; }
      setFixed(projected.position);
      setEntry(projected.value);
    } else stopQuote();
    setUnit(next);
  }

  async function analyze(event: FormEvent) {
    event.preventDefault();
    if (!selected || marketBusy || execution?.running) return;
    stopQuote();
    const controller = new AbortController();
    quoteRequest.current = controller;
    const start = analysisTime();
    const needsRefresh = !market?.identity.data || !hasTimeRemaining(market.identity.expiresAt, start, ANALYSIS_START_HEADROOM_MS)
      || (market.referencePrice.status === 'ok' && !hasTimeRemaining(market.referencePrice.expiresAt, start, ANALYSIS_START_HEADROOM_MS));
    const current = needsRefresh ? await loadMarket(selected) : market;
    if (controller.signal.aborted) return;
    const at = analysisTime();
    if (current?.identity.status !== 'ok' || !isCurrentQuote(current.identity, at)) {
      setNotice('Current mint verification is required. Try Analyse exit value again.');
      return;
    }
    const ref = current.referencePrice;
    const currentPrice = ref.data && ref.retrievedAt && isCurrentQuote({ ...ref, retrievedAt: ref.retrievedAt }, at)
      ? ref.data.priceUsd : null;
    const rpc = mintSnapshotFromWire(current.identity.data);
    const input = fixed ? { unit: 'token' as const, value: fixed.tokenQuantity } : { unit, value: entry, roundDown };
    const ladder = planQuoteLadder(input, rpc, currentPrice, marketVaults(current, at));
    if (ladder.status !== 'ok') { setNotice(reasonText[ladder.reason] ?? 'Enter a valid position.'); return; }
    const context: Context = { analysisId: crypto.randomUUID(), mint: selected.mint, decimals: rpc.decimals!,
      customAmountAtomic: ladder.position.amountAtomic, supplySlot: rpc.slot, poolAddress: current.selectedPool.data?.poolAddress ?? null,
      settingsKey: JUPITER_QUOTE_SETTINGS, verification: current.identity, reference: currentPrice && ref.retrievedAt
        ? { priceUsd: currentPrice, observedAt: ref.observedAt, retrievedAt: ref.retrievedAt, expiresAt: ref.expiresAt } : null };
    const planned = (selected.mint === USDC_MINT ? ladder.requests.slice(0, 1) : ladder.requests).map(point => point.amountAtomic);
    const key = analysisKey(context);
    setNow(at);
    setExecution({ context, position: ladder.position, attempts: [], planned, skipped: ladder.skipped, running: true });
    const timeout = setTimeout(() => controller.abort('cohort-window'), 30_000);
    try {
      for (const amountAtomic of planned) {
        if (controller.signal.aborted) break;
        let outcome: QuoteOutcome;
        try {
          const reply = await readJson('/api/analyze/quote', controller.signal,
            { mint: selected.mint, amountAtomic: amountAtomic.toString(), analysisId: context.analysisId });
          const parsed = quoteResult.safeParse(omitRequestId(reply.payload));
          outcome = parsed.success && parsed.data.analysisId === context.analysisId ? parsed.data.result
            : missingQuote(reply.status === 429 ? 'throttled' : 'unavailable', reply.retryAfter);
          if (futureObservation(outcome, reply.clock?.sentAt)) outcome = missingQuote('unavailable');
          if (!controller.signal.aborted) syncTime(reply);
        } catch { outcome = missingQuote('unavailable'); }
        if (controller.signal.aborted) break;
        setExecution(previous => previous?.context === context
          ? { ...previous, attempts: [...previous.attempts, { amountAtomic, outcome, analysisKey: key }] } : previous);
      }
    } finally {
      clearTimeout(timeout);
      setExecution(previous => previous?.context === context ? { ...previous, running: false,
        timedOut: controller.signal.reason === 'cohort-window' } : previous);
    }
  }

  const displayedReference = execution?.context.reference && !cohort?.comparisonExpired
    ? execution.context.reference.priceUsd : null;
  const rows = execution?.planned.map(amountAtomic => {
    const position = ladderPosition(amountAtomic, execution.context.decimals, displayedReference);
    const point = cohort?.points.find(value => value.amountAtomic === amountAtomic.toString());
    const observation = execution.attempts.find(value => value.amountAtomic === amountAtomic)?.outcome;
    const comparison = point?.metrics?.referenceUsd ? comparisonShare(point.metrics.proceedsUsdc, point.metrics.referenceUsd) : null;
    return { amountAtomic, position, point, observation, comparison };
  }) ?? [];
  const referenceAxis = displayedReference !== null;
  const chart = rows.flatMap((row): ChartPoint[] => {
    const axis = capped(referenceAxis ? row.position?.referenceUsd : row.position?.tokens);
    return axis === null ? [] : [{ size: axis, quoted: capped(row.point?.metrics?.proceedsUsdc), reference: referenceAxis ? axis : null }];
  }).sort((a, b) => a.size - b.size);
  const canChart = chart.filter(row => row.quoted !== null).length >= 2 && chart.length === rows.length
    && chart.every((row, index) => index === 0 || row.size > chart[index - 1].size);
  const comparisonMax = Math.max(100, ...rows.map(row => capped(row.comparison?.quotedPercent) ?? 0), capped(customShare?.quotedPercent) ?? 0);
  const validChart = chart.filter(point => point.quoted !== null);
  const first = validChart[0]?.size;
  const last = validChart.at(-1)?.size;
  const zoomAvailable = canChart && first !== undefined && last !== undefined && last > first
    && last - first < (chart.at(-1)!.size - chart[0].size) / 2;
  const visibleChart = zoom && zoomAvailable ? chart.filter(point => point.size >= first && point.size <= last) : chart;
  const provenance = customAttempt?.outcome.status === 'ok' && custom?.status === 'ok'
    ? routeProvenance(customAttempt.outcome.data, verifiedModel) : [];
  const matchedLegs = provenance.flatMap((leg, index) => leg.match === 'verified' ? [index + 1] : []);
  const poolCurrent = pool && market?.selectedPool.expiresAt && Date.parse(market.selectedPool.expiresAt) > now;
  const quoteStatus = execution?.running && !custom ? 'Requesting quote…'
    : custom?.status === 'ok' ? (cohort?.comparisonExpired ? 'Quote only' : 'Quoted')
      : custom?.status ? statusText[custom.status] : 'Waiting for a position';

  return <div className="exit-app">
    <div className="shell">
      <header className="masthead">
        <div className="brand"><Image className="brand-lockup" src="/exitdepth-lockup.png" width={366} height={96} alt="ExitDepth" loading="eager" unoptimized />
          <span className="brand-caption">See what you could receive when selling a token.</span></div>
        <div className="header-actions">
          <button className="quiet desktop-help" onClick={() => method.current?.showModal()}>Methodology</button>
          <button className="quiet mobile-help" onClick={() => method.current?.showModal()}>How it works</button>
        </div>
      </header>
      <main className={selected ? 'workspace' : 'welcome'}>
        {!selected ? <div className="intro"><h1>Understand your exit before selling.</h1>
          <p>Compare what your Solana position is worth at CoinGecko’s reference price with what a sale could return in USDC.</p></div>
          : <h1 className="network-label">Exit analysis <span>· Solana</span></h1>}
        <form className="panel controls" onSubmit={analyze}>
          {!selected && <h2 className="start-title">Start an analysis</h2>}
          <div className="token-control">
            <label htmlFor="token-search">Token or mint address</label>
            <div className="input-wrap token-input"><Icon kind="search" />
              <input id="token-search" autoComplete="off" maxLength={100} placeholder="Search a symbol, name or mint"
                value={selected ? [selected.symbol, selected.name].filter(Boolean).join(' · ') || short(selected.mint) : field}
                onChange={event => {
                  if (selected) { setSelected(null); setMarket(null); setFixed(null); marketRequest.current?.abort(); setMarketBusy(false); stopQuote(); }
                  setField(event.target.value);
                }} />
              {selected && <button type="button" className="quiet" onClick={() => {
                setSelected(null); setMarket(null); setFixed(null); marketRequest.current?.abort(); setMarketBusy(false); stopQuote();
                document.getElementById('token-search')?.focus();
              }}>Change</button>}
            </div>
            {searchVisible && <div className="search-results" aria-label="Token search results" aria-live="polite">
              {results?.length ? results.map((row: Candidate) => <button type="button" key={row.mint} onClick={() => select(row)}>
                <span><strong>{row.symbol ?? 'Token'}</strong> {row.name ?? ''}<small title={row.mint}>Mint {short(row.mint)} · {row.dexName ?? row.dexId ?? 'Indexed pool'}</small></span>
                <span>{usd(row.indexedTvlUsd)}<small>Indexed TVL</small></span></button>)
                : <p>{query.isFetching || field.trim() !== searchTerm ? 'Looking up Solana tokens…'
                  : query.isError ? 'Search unavailable. Edit the query to try again.'
                  : query.data?.reason === 'ENTITLEMENT_REQUIRED' ? 'CoinGecko search is unavailable with the configured access. You can still select an example token.'
                  : query.data?.status === 'unsupported' ? 'This mint is verified, but indexed data is unavailable.'
                  : query.data?.status === 'throttled' ? 'Search rate limited. Try again shortly.'
                  : query.data?.status === 'unavailable' ? 'Search unavailable. Try again.'
                  : 'No indexed token or pool matches.'}</p>}
              {!!results?.length && <p className="source-links"><a href="https://www.coingecko.com/en/api/">Powered by CoinGecko API</a></p>}
            </div>}
          </div>
          <div className="amount-control">
            <label htmlFor="position-size">Position size</label>
            <div className="amount-fields">
              <div className="segments" aria-label="Position unit">
                <button type="button" aria-pressed={unit === 'usd'} onClick={() => changeUnit('usd')}>Dollar value</button>
                <button type="button" aria-pressed={unit === 'token'} onClick={() => changeUnit('token')}>Token quantity</button>
              </div>
              <div className="input-wrap size-input"><input id="position-size" inputMode="decimal" autoComplete="off"
                maxLength={100} value={entry} onChange={event => edit(event.target.value)} /><span>{unit === 'usd' ? 'USD' : 'TOKEN'}</span></div>
            </div>
          </div>
          <button type="submit" className="primary" disabled={!selected || marketBusy || execution?.running}>
            {marketBusy ? 'Verifying market…' : execution?.running ? 'Analysing…' : 'Analyse exit value'} <Icon kind="arrow" /></button>
          <div className="presets" aria-label="Example tokens">
            <span>Start with <strong>Liquidity simulation</strong> to load 2,500,000 LOAD, then choose <strong>Analyse exit value</strong>.</span>
            {presets.map(preset => <button className="chip" key={preset.mint} type="button" aria-pressed={preset.mint === selected?.mint}
              onClick={() => select(preset, preset)}>{preset.label}</button>)}
          </div>
          {!selected && <details className="preset-guide"><summary>Compare the examples</summary>
            <p>Deep control uses JUP as a liquid reference. Thin pool shows GLIDEPUP’s indexed reserves and route limits. Transfer fee shows BERN’s fee metadata. Liquidity simulation pairs the LOAD ladder with a verified single-pool stress test when eligible.</p>
          </details>}
        </form>
        {!selected && <p className="welcome-note">No wallet needed. No trade will be placed.</p>}
        {selected && <div className="token-meta">
          <span title={selected.mint}>{selectedSymbol} · <button className="inline-link" onClick={() => {
            void navigator.clipboard.writeText(selected.mint).then(() => setCopied(true)).catch(() => setNotice(selected.mint));
          }}>{copied ? 'Mint copied' : short(selected.mint) + ' · Copy mint'}</button></span>
          <span>{marketBusy ? 'Verifying token…' : marketFresh ? 'Mint fields verified' : 'Verification unavailable or expired'}</span>
          {normalized?.status === 'ok' && <span>{amount(normalized.tokenQuantity, 18)} {selectedSymbol}</span>}
          {price && <span>{usd(price, 8)} per token</span>}
          {normalized?.status === 'ok' && normalized.roundingLoss !== '0' && <span>Rounded down by {amount(normalized.roundingLoss, 18)} {normalized.input.unit === 'usd' ? 'USD' : selectedSymbol}</span>}
        </div>}
        {reference?.reasonCode === 'ENTITLEMENT_REQUIRED' && <p className="notice" role="status">
          CoinGecko reference pricing is unavailable with the configured access. Select Token quantity to request a quote without a reference valuation.
        </p>}
        {normalized?.status === 'invalid' && unit === 'token' && normalized.reason === 'input_precision' && <label className="inline-option">
          <input type="checkbox" checked={roundDown} onChange={event => { stopQuote(); setRoundDown(event.target.checked); }} /> Preview rounded-down quantity
        </label>}
        {(notice || marketMessage || (normalized?.status === 'invalid' && !marketBusy)) && <p className="notice" role="status">
          {notice || marketMessage || (normalized?.status === 'invalid' ? reasonText[normalized.reason] ?? 'Check the position and verified mint data.' : '')}
        </p>}
        {identity?.transferFee.status === 'present' && <p className="notice" role="status">This token has a transfer fee.
          {identity.transferFee.active ? ' Active schedule: ' + identity.transferFee.active.basisPoints + ' bps, cap ' + identity.transferFee.active.maximumFeeAtomic + ' atomic units.'
            : ' The active rate is unavailable.'} The quote is shown as returned.</p>}
        {(exceedsVerifiedVaultBound || (normalized?.status === 'ok' && normalized.exceedsOutsideKnownVaults)) && <p className="notice" role="status">
          This position exceeds the upper bound on supply outside verified vaults{exceedsVerifiedVaultBound ? ` at Solana slot ${verifiedModel.slot}` : ''}.
          The bound covers the verified vaults available here. Circulating supply and wallet balances are separate measures.</p>}
        {selected && <div className="dashboard">
          <div className="panel primary-analysis">
          <section className="result">
            <Title title="What you could receive" right={<span className={'status' + (custom?.status === 'ok' ? ' current' : '')} role="status">{quoteStatus}</span>} />
            <div className="result-body">
              <div><div className="hero-number">{custom?.metrics ? amount(custom.metrics.proceedsUsdc, 6) : '—'} <span>USDC</span></div>
                <p>{custom?.status === 'identity' ? 'This position is already in USDC.' : !selected ? 'Select an example or search for a token to begin.'
                  : custom?.status === 'no_route' ? 'No full exit route was quoted for this position.'
                  : custom?.status === 'stale' ? 'This quote expired. Analyze again for a current result.'
                  : custom?.status === 'throttled' ? 'The quote was rate limited.'
                  : custom?.status === 'unavailable' || custom?.status === 'partial'
                    ? quoteReason[customAttempt?.outcome.reasonCode ?? ''] ?? 'A usable quote is unavailable.'
                  : custom?.status === 'unsupported' ? 'This mint or quote response is unsupported.'
                  : execution?.running && !custom ? 'Checking the custom position first.'
                  : custom ? 'Quoted proceeds for the selected position.' : 'Request a read-only quote for this position.'}
                  {custom?.metrics?.referenceUsd && <> From a position valued at {usd(custom.metrics.referenceUsd)}.</>}</p></div>
              <dl className="result-stats">
                <div><dt>CoinGecko reference</dt><dd>{usd(displayedReference ? execution?.position.referenceUsd : null)}</dd></div>
                <div><dt>Valuation gap</dt><dd className={signedGap?.startsWith('-') ? 'positive' : 'gap'}>{percent(signedGap)}</dd></div>
              </dl>
            </div>
            {customShare && <ShareBar share={customShare} scale={comparisonMax} />}
            {cohort?.comparisonExpired && <p className="notice" role="status">Frozen comparison expired. Any current Jupiter quotes are shown on their own. Choose Analyse exit value to refresh and compare again.</p>}
            {custom?.status === 'ok' && <p className="muted">Jupiter estimates USDC proceeds. Actual fills can differ. The valuation gap includes differences between the indexed reference and the route, at nominal 1 USDC = $1.</p>}
            <div className="result-foot">
              <span>{customAttempt?.outcome.retrievedAt ? 'Retrieved ' + time(customAttempt.outcome.retrievedAt) : 'Read-only analysis'}
                {customAttempt?.outcome.expiresAt ? ' · Expires ' + time(customAttempt.outcome.expiresAt) : ''}</span>
              {custom?.metrics?.differenceUsd != null && <span className={signedGap?.startsWith('-') ? 'positive' : 'gap'}>{usd(custom.metrics.differenceUsd)} gap</span>}
              {customAttempt?.outcome.status === 'throttled' && <span role="status">Retry in {customAttempt.outcome.retryAfterSeconds ?? 'a few'} seconds</span>}
            </div>
            {custom?.status === 'ok' && pool && <p className="muted">{matchedLegs.length
              ? `Jupiter route ${matchedLegs.length === 1 ? 'leg' : 'legs'} ${matchedLegs.join(', ')} match${matchedLegs.length === 1 ? 'es' : ''} the verified ${pool.dexName ?? 'selected'} pool.`
              : 'The CoinGecko pool is the selected market reference. Its match to a Jupiter route leg is unverified.'}</p>}
          </section>
          <section className="curve">
            <Title title="How size changes your exit" subtitle={referenceAxis ? 'Quoted proceeds vs. reference value' : 'Quoted proceeds by position size'} />
            {canChart ? <><ExitChart points={visibleChart} usd={referenceAxis} />
              <div className="legend"><span><i className="quoted-key" />Quoted USDC</span>{referenceAxis && <span><i className="reference-key" />Position value · nominal USD</span>}</div></>
              : <div className="chart-empty"><span className="curve-mark" aria-hidden="true">⌁</span>
                <strong>{cohort?.state === 'no_route' ? 'No full exit route quoted at the tested sizes'
                  : cohort?.state === 'single' ? 'One current quote' : rows.length && !execution?.running ? 'No comparable curve available' : 'Compare actual quoted points'}</strong>
                <p>{cohort?.state === 'single' ? 'The numerical table shows the observation.' : 'A curve appears when at least two positions have usable quotes.'}</p></div>}
            {zoomAvailable && <button type="button" className="inline-link evidence-refresh" aria-pressed={zoom}
              onClick={() => setZoom(!zoom)}>{zoom ? 'Show all requested sizes' : 'Zoom to current quotes'}</button>}
            {zoom && zoomAvailable && <p className="muted">Zoomed to the range of usable points. The table shows every requested size.</p>}
            {rows.length > 0 && <p className="muted table-scroll-tip">Scroll the table sideways for size effects and status.</p>}
            {rows.length > 0 && <div className="table-wrap" tabIndex={0} role="region" aria-label="Numerical quote comparison">
              <table><thead><tr><th scope="col">Position</th><th scope="col">Quote · USDC</th><th scope="col">Value gap</th><th scope="col">Size effect</th><th scope="col">Status</th></tr></thead>
                <tbody>{rows.slice().sort((a, b) => a.amountAtomic < b.amountAtomic ? -1 : a.amountAtomic > b.amountAtomic ? 1 : 0)
                  .map(row => <tr key={String(row.amountAtomic)} className={row.amountAtomic === execution?.position.amountAtomic ? 'custom-row' : undefined}>
                  <th scope="row" title={row.position?.tokens + ' tokens'}>{referenceAxis ? usd(row.position?.referenceUsd) : amount(row.position?.tokens, 18)}</th>
                  <td title={row.point?.metrics?.proceedsUsdc}>{amount(row.point?.metrics?.proceedsUsdc, 6)}
                    {row.point && row.point.status !== 'ok' && <small className="mobile-quote-status">
                      {quoteReason[row.observation?.reasonCode ?? ''] ?? 'See status'}</small>}</td>
                  <td><div className="gap-cell"><span className={row.point?.metrics?.shortfallPercent?.startsWith('-') ? 'positive' : 'gap'}>
                    {percent(row.point?.metrics?.shortfallPercent)}</span>{row.comparison && <ShareBar share={row.comparison} scale={comparisonMax} />}</div></td>
                  <td>{percent(row.point?.degradationPercent)}</td>
                  <td>{row.point?.status === 'ok' ? 'Quoted' : row.point ? statusText[row.point.status] : execution?.running ? 'Pending' : 'Unobserved'}
                    {row.observation?.reasonCode && quoteReason[row.observation.reasonCode]
                      && <small className="quote-reason">{quoteReason[row.observation.reasonCode]}</small>}</td>
                </tr>)}</tbody></table>
            </div>}
            {execution && <div className="coverage" aria-live="polite">
              <p>{cohort?.points.filter(point => point.status === 'ok').length ?? 0}/{rows.length} current quotes
                {cohort?.spanMs != null ? ' · ' + (cohort.spanMs / 1000).toFixed(1) + 's collection span' : ''}
                {cohort?.routesDiffer ? ' · Routes differ' : ''}</p>
              {cohort?.state === 'multiple' && <p>Size effect is the change in USDC per token versus the smallest comparable quote{cohort.routesDiffer ? ', across routes' : ''}.</p>}
              {rows.some(row => row.comparison) && <p>Bars show the quoted share of each position. {comparisonMax > 100 && 'Marker = 100%'}</p>}
              {cohort && !execution.running && <p>{execution.timedOut
                ? 'The analysis window ended before all sizes returned. The threshold is unavailable.' : thresholdText(cohort.threshold)}</p>}
              {execution.skipped.length > 0 && <details><summary>Skipped sizes ({execution.skipped.length})</summary>
                <ul>{execution.skipped.map((row, index) => <li key={index}>{row.presetUsd ? '$' + row.presetUsd
                  : row.amountAtomic !== undefined ? amount(ladderPosition(row.amountAtomic, execution.context.decimals, null)?.tokens, 18) + ' ' + selectedSymbol
                    : row.kind.replaceAll('_', ' ')} · {skippedReason[row.reason] ?? reasonText[row.reason] ?? row.reason.replaceAll('_', ' ')}</li>)}</ul></details>}
            </div>}
          </section>
          {execution && <details className="quote-details">
            <summary>View quote, token and fee details</summary>
            <dl className="detail-list">
              <div><dt>Position quantity</dt><dd>{amount(execution.position.tokenQuantity, 18)} {selectedSymbol}</dd></div>
              <div><dt>Effective quoted price</dt><dd>{amount(custom?.metrics?.effectiveUsdcPerToken, 12)} USDC / token</dd></div>
              <div><dt>{cohort?.comparisonExpired ? 'Recorded reference price (expired)' : 'Frozen reference price'}</dt><dd>{usd(execution.position.referencePrice, 12)}
                {execution.context.reference && <small> · {time(execution.context.reference.retrievedAt)}</small>}</dd></div>
              {execution.context.verification && <div><dt>Position verification</dt><dd>Solana slot {execution.context.supplySlot.toString()} · {time(execution.context.verification.retrievedAt)}</dd></div>}
            </dl>
            {customAttempt?.outcome.status === 'ok' && <p>
              {customAttempt.outcome.data.router ?? 'Router unavailable'}
              {customAttempt.outcome.data.route.length > 0 && ' · ' + customAttempt.outcome.data.route.map(leg => leg.label ?? 'Unlabeled leg').join(' / ')}
              {customAttempt.outcome.data.feeBps !== undefined && ' · Reported fee ' + customAttempt.outcome.data.feeBps + ' bps'}
              {customAttempt.outcome.data.slippageBps !== undefined && ' · Tolerance ' + customAttempt.outcome.data.slippageBps + ' bps'}
              {customAttempt.outcome.data.priceImpactPercent !== undefined && ' · Jupiter-reported price impact ' + customAttempt.outcome.data.priceImpactPercent + '%'}
            </p>}
            {customAttempt?.outcome.status === 'ok' && custom?.status === 'ok' && <div className="route-provenance">
              <h3>Route provenance</h3>
              {provenance.length ? <ol>{provenance.map((leg, index) => <li key={index}>
                {leg.label ?? 'Route leg'} · <span title={leg.inputMint}>{short(leg.inputMint)}</span> → <span title={leg.outputMint}>{short(leg.outputMint)}</span>
                {' · '}{leg.match === 'verified' ? 'Verified pool match' : leg.match === 'conflict' ? 'Pool and asset identities conflict'
                  : leg.match === 'unknown' ? 'Pool identifier unknown' : 'Unmatched or unverified pool'}
              </li>)}</ol> : <p>{customAttempt.outcome.data.router ? 'Router-level information only.' : 'Route metadata unavailable.'}</p>}
              <p>A pool match identifies one route leg. Total quoted proceeds depend on the full routing plan.</p>
            </div>}
          </details>}
          <p className="source-links">Quotes use Jupiter aggregator routes with JupiterZ RFQ excluded. <a href="https://www.coingecko.com/en/api/">Powered by CoinGecko API</a> · <a href="https://jup.ag/">Jupiter quote</a> · <a href="https://explorer.solana.com/">Solana mint verification</a></p>
          </div>
          <div className="evidence-column"><section className="panel pool">
            <Title title="Pool liquidity" subtitle={pool ? (pool.dexName ?? pool.dexId ?? 'Selected pool') : 'Indexed reserves for the selected pool'}
              right={pool ? <span className="status">{poolCurrent ? 'Indexed' : 'Stale'}</span> : null} />
            {pool ? <><div className="pool-total">{usd(pool.indexedTvlUsd)}</div><p className="muted">Indexed pool TVL</p>
              {pool.outputSharePercent !== null && <div className="track pool-track" style={{ '--output-share': String(capped(pool.outputSharePercent)) + '%' } as React.CSSProperties}><i /></div>}
              <dl className="pool-sides">
                <div><dt>Token reserves</dt><dd>{usd(pool.input.indexedUsd)}</dd><small>{amount(pool.input.nativeAmount, 8)} {selectedSymbol}</small></div>
                <div><dt>Output reserves</dt><dd>{usd(pool.output.indexedUsd)}</dd><small title={pool.output.mint}>{amount(pool.output.nativeAmount, 8)} {pool.output.mint === USDC_MINT ? 'USDC' : pool.output.mint === WRAPPED_SOL_MINT ? 'SOL' : short(pool.output.mint)}</small></div>
              </dl>
              <p className="muted">Pool reserves describe this venue. Executable depth depends on the quote.</p></>
              : <p className="empty-panel">{marketBusy ? 'Loading indexed reserves…' : market?.selectedPool.reasonCode === 'ENTITLEMENT_REQUIRED'
                ? 'CoinGecko pool composition is unavailable with the configured access.' : 'Pool composition is unavailable for this selection.'}</p>}
            <p className="source-links">{market?.selectedPool.retrievedAt && <span>{time(market.selectedPool.retrievedAt)} · </span>}
              <a href="https://www.coingecko.com/en/api/">Powered by CoinGecko API</a> <span>·</span> <a href="https://www.geckoterminal.com/">On-chain data provided by GeckoTerminal</a>
              {pool && <><span>·</span><a href={'https://www.geckoterminal.com/solana/pools/' + pool.poolAddress}>View pool</a></>}</p>
          </section>
          {evidencePool && selected && <MarketEvidence result={evidence} loading={evidenceQuery.isFetching} now={now}
            target={selected.mint} label={selectedSymbol} refresh={() => { void evidenceQuery.refetch(); }} />}
          </div>
          {evidencePool && <StressLab key={selected.mint + ':' + evidencePool + ':' + (evidence?.model?.retrievedAt ?? '')}
            result={evidence} now={now} loading={evidenceQuery.isFetching} outputPrice={market?.outputReferencePrice}
            input={fixedAmount} label={selectedSymbol}
            refresh={() => { void evidenceQuery.refetch(); }} preset={() => select(simulationPreset, simulationPreset)} />}
        </div>}
      </main>
      <footer className={!selected ? 'welcome-footer' : undefined}><span><a href="https://www.coingecko.com/en/api/">Powered by CoinGecko API</a> · <a href="https://www.geckoterminal.com/">GeckoTerminal</a>{showLegal && <> · <Link href="/legal#terms">Terms</Link> · <Link href="/legal#privacy">Privacy</Link></>}</span>
        <button className="inline-link" onClick={() => method.current?.showModal()}>Data sources &amp; methodology</button></footer>
    </div>
    <dialog ref={method} className="method" aria-labelledby="method-title">
      <div className="method-header"><h2 id="method-title">How ExitDepth works</h2><form method="dialog"><button className="chip" autoFocus>Close</button></form></div>
      <h3>Position value</h3><p>The normalized token quantity is multiplied by a frozen CoinGecko reference price. Amounts are checked against verified mint supply.</p>
      <h3>Estimated exit value</h3><p>Jupiter quotes the full amount in USDC without a wallet or trade. The signed gap compares quoted proceeds at nominal USDC parity with the reference valuation. Fees are shown separately when supplied.</p>
      <h3>Compare sizes</h3><p>Each bar represents the quoted share of its own reference value. A 10% gap crossing is shown only for a fresh, comparable bracket with no missing point inside it. Estimates can change as routes and market conditions change.</p>
      <h3>Liquidity Stress Lab</h3><p>The verified integer model holds the starting reserve ratio approximately constant after atomic flooring.
        An observed CoinGecko removal can anchor a new hypothetical using a selected asset and its current tracked reserve.
        Historical percentages require independently verified historical balances.</p>
      <p className="source-links"><a href="https://www.coingecko.com/en/api/">CoinGecko API</a> · <a href="https://www.geckoterminal.com/">GeckoTerminal</a> · <a href="https://jup.ag/">Jupiter</a> · <a href="https://explorer.solana.com/">Solana</a></p>
    </dialog>
  </div>;
}

function omitRequestId(payload: Record<string, unknown>) {
  const result = { ...payload };
  delete result.requestId;
  return result;
}

function missingQuote(status: 'unavailable' | 'throttled', retry: string | null = null): QuoteOutcome {
  return { status, source: 'jupiter', data: null, observedAt: null, retrievedAt: null, expiresAt: null,
    ...(status === 'throttled' && retry && /^\d{1,5}$/.test(retry) ? { retryAfterSeconds: Number(retry) } : {}) };
}

function ShareBar({ share, scale }: { share: NonNullable<ReturnType<typeof comparisonShare>>; scale: number }) {
  const portion = capped(share.quotedPercent);
  if (portion === null) return <div className="track missing" aria-label={percent(share.quotedPercent) + ' quoted'} />;
  const normal = Math.min(100, portion);
  const widths = [normal, capped(share.gapPercent) ?? 0, capped(share.excessPercent) ?? 0];
  return <div className="track" role="img" aria-label={percent(share.quotedPercent) + ' quoted'}>
    {widths.map((width, index) => width > 0 && <i key={index} className={['bar-quote', 'bar-gap', 'bar-excess'][index]}
      style={{ width: (100 * width / scale) + '%' }} />)}
    {scale > 100 && <b className="benchmark" style={{ left: (10_000 / scale) + '%' }} />}
  </div>;
}

function thresholdText(threshold: ReturnType<typeof evaluateQuoteCohort>['threshold']) {
  switch (threshold.status) {
    case 'interpolated': return 'Estimated 10% gap near ' + usd(threshold.positionUsd) + ' · sampled bracket '
      + usd(threshold.bracketUsd[0]) + '–' + usd(threshold.bracketUsd[1]) + '. The bracket is an estimate across samples. Actual execution can vary.';
    case 'observed': return '10% gap observed at ' + usd(threshold.positionUsd) + '.';
    case 'below_tested': return 'Current comparable samples are below a 10% gap.';
    case 'above_tested': return 'Current comparable samples are above a 10% gap.';
    case 'incompatible_cohort': return 'Current threshold unavailable. Quote timestamps or settings are incompatible.';
    case 'reference_unavailable': return 'Reference unavailable for the gap threshold.';
    case 'missing_bracket': return 'A missing quote interrupts the candidate threshold bracket.';
    case 'ambiguous': return 'The samples do not establish a single 10% crossing.';
    default: return 'At least two comparable quotes are needed for a threshold.';
  }
}
