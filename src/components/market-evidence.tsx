'use client';

import { useMemo, useState } from 'react';
import type { z } from 'zod';
import type { evidenceResult } from '../lib/contracts/evidence';
import type { marketResult } from '../lib/contracts/analysis';
import type { coverage } from '../lib/contracts/common';
import { modelCurve, scenarioDisplay, historicalScenario } from '../lib/math/damm-v2';
import { USDC_MINT, WRAPPED_SOL_MINT } from '../lib/solana/validation';

export type Evidence = z.infer<typeof evidenceResult>;
type Event = NonNullable<NonNullable<Evidence['liquidity']['data']>['events']>[number];
type Capture = { status: string; reasonCode?: string; expiresAt: string | null; retrievedAt: string | null; observedAt: string | null;
  coverage?: z.infer<typeof coverage> };

export const evidenceFresh = (capture: Capture | undefined, now: number) =>
  !!capture?.expiresAt && Date.parse(capture.expiresAt) > now;

function status(capture: Capture | undefined, now: number) {
  if (!capture) return 'Unavailable';
  if (capture.expiresAt && !evidenceFresh(capture, now)) return 'Stale · refresh to update';
  if (capture.reasonCode === 'ENTITLEMENT_REQUIRED') return 'Provider access unavailable for this endpoint';
  if (capture.reasonCode === 'OUTSIDE_WINDOW') return 'Indexed events are older than this window';
  return ({ unsupported: 'Unsupported', unavailable: 'Unavailable', throttled: 'Rate limited', partial: 'Partial sample',
    empty: 'No observations returned', ok: 'Indexed' } as Record<string, string>)[capture.status] ?? 'Unavailable';
}

const date = (when: string) => new Date(when).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
const pct = (value: string | null | undefined) => value == null ? '—' : /^0\.00\d*[1-9]/.test(value)
  ? '<0.01%' : value.split('.').map((part, i) => i ? part.slice(0, 2) : part).join('.') + '%';
function display(value: string | null, max = 9) {
  if (value === null) return '—';
  const [whole, fraction] = value.split('.');
  const digits = fraction?.slice(0, max);
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (digits ? '.' + digits : '');
}

function EvidenceStamp({ capture, now }: { capture: Capture | undefined; now: number }) {
  return <p className="muted evidence-stamp">{status(capture, now)}
    {capture?.retrievedAt && <> · Fetched {date(capture.retrievedAt)}</>}
    {capture?.observedAt && <> · Provider update {date(capture.observedAt)}</>}</p>;
}

function EmptySample({ capture, now }: { capture: Capture | undefined; now: number }) {
  const sample = capture?.coverage;
  if (!evidenceFresh(capture, now) || !sample || sample.pages === undefined) return null;
  return <p className="muted">{sample.pages} {sample.pages === 1 ? 'page' : 'pages'} checked · {sample.rows} indexed {sample.rows === 1 ? 'row' : 'rows'}
    {sample.complete === false && ' · incomplete sample'}. Activity may fall outside this indexed sample.</p>;
}

const unit = (mint: string, target: string, label: string) =>
  mint === WRAPPED_SOL_MINT ? 'SOL' : mint === USDC_MINT ? 'USDC' : mint === target ? label : mint.slice(0, 6) + '…' + mint.slice(-4);

export function MarketEvidence({ result, loading, now, target, label, refresh }: {
  result: Evidence | null; loading: boolean; now: number; target: string; label: string; refresh: () => void;
}) {
  const [details, setDetails] = useState(false);
  const t = evidenceFresh(result?.trades, now) ? result?.trades.data : null;
  const h = evidenceFresh(result?.holders, now) ? result?.holders.data : null;
  const l = evidenceFresh(result?.liquidity, now) ? result?.liquidity.data : null;
  return <section className="panel evidence" aria-labelledby="market-evidence-title">
    <div className="panel-title"><div><h2 id="market-evidence-title">Market activity</h2><p>Observed trades, holders and pool liquidity</p></div>
      <button className="inline-link evidence-refresh" disabled={loading} onClick={refresh}>Refresh evidence</button></div>
    {loading && !result && <p className="notice" role="status">Loading CoinGecko market evidence…</p>}
    <div className="evidence-block">
      <h3>Token trades · 1 hour</h3>
      {t && <><p className="evidence-value">{t.observedVolumeUsd === null ? '—' : '$' + display(t.observedVolumeUsd, 2)}</p>
        <dl className="evidence-metrics"><div><dt>Buy share of known direction</dt><dd>{pct(t.directionPercent.buy)}</dd></div>
          <div><dt>Volume with known direction</dt><dd>{pct(t.directionPercent.classifiedCoverage)}</dd></div>
          <div><dt>Buy / sell balance</dt><dd>{pct(t.directionPercent.imbalance)}</dd></div>
          <div><dt>Reported senders</dt><dd>{t.distinctReportedSenders}</dd></div>
          <div><dt>Flagged / unknown volume</dt><dd>{pct(t.anomalyPercent.flagged)} / {pct(t.anomalyPercent.unknown)}</dd></div></dl>
        <p className="muted">{t.coverage.retained} retained of {t.coverage.rows} rows · {t.coverage.pages} pages · {t.coverage.termination}</p>
        <p className="muted">{t.coverage.requestedFrom && date(t.coverage.requestedFrom)} – {t.coverage.requestedTo && date(t.coverage.requestedTo)}</p></>}
      {(!loading || result) && <EvidenceStamp capture={result?.trades} now={now} />}
      {!t && <EmptySample capture={result?.trades} now={now} />}
    </div>
    <div className="evidence-block"><h3>Top holders</h3>
      {h && <><p>{pct(h.topSharePercent)} of provider-reported supply · {h.validRows} of {h.received} rows included</p>
        {!!h.classifiedRows && result?.vaultTags.slot && <p className="muted">{h.classifiedRows} verified vault or authority {h.classifiedRows === 1 ? 'match' : 'matches'} at recorded Solana slot {result.vaultTags.slot}.</p>}</>}
      {(!loading || result) && <EvidenceStamp capture={result?.holders} now={now} />}
    </div>
    <div className="evidence-block"><h3>Pool liquidity events · 24 hours</h3>
      {l && <p>Observed net {display(l.netNative)} {unit(l.outputMint, target, label)} · {l.validRows} valid rows · {l.coverage.termination}</p>}
      {(!loading || result) && <EvidenceStamp capture={result?.liquidity} now={now} />}
      {!l && <EmptySample capture={result?.liquidity} now={now} />}
    </div>
    {(t || h || l?.events?.length) && <details onToggle={event => setDetails(event.currentTarget.open)}>
      <summary>View sample coverage and sources</summary>
      {details && <>{t && <p>Known-sender volume coverage {pct(t.senderPercent.knownCoverage)}. Top five share of known-sender volume {pct(t.senderPercent.topFive)}.
        {' '}{t.coverage.duplicates} duplicates removed and {t.coverage.uncertainEventIds} event IDs unverified. Flags are supplied by the index.</p>}
      {h && <ul className="evidence-list">{h.included.map(row => <li key={row.address}>
        <a href={'https://explorer.solana.com/address/' + row.address}>{row.address.slice(0, 8)}…</a>
        {' · '}{pct(row.supplyPercent)}{' · '}{row.classification === 'verified_vault' ? 'Verified pool vault'
          : row.classification === 'verified_authority' ? 'Verified pool authority' : row.label ? 'Provider label: ' + row.label : 'Unclassified'}
      </li>)}</ul>}
      {l?.events?.map(event => <p key={event.id}>{event.kind === 'remove' ? 'Removed' : 'Added'} · {date(event.timestamp)} ·
        {' '}{event.legs.map(leg => display(leg.amount) + ' ' + unit(leg.mint, target, label)).join(' / ')}
        {event.usd !== null && ' · $' + display(event.usd, 2) + ' indexed event USD'}
        {event.tx && <> · <a href={'https://explorer.solana.com/tx/' + event.tx}>Transaction</a></>}</p>)}</>}
    </details>}
    <p className="source-links"><a href="https://www.coingecko.com/en/api/">Powered by CoinGecko API</a> · <a href="https://www.geckoterminal.com/">On-chain data provided by GeckoTerminal</a></p>
  </section>;
}

const modelReasons: Record<string, string> = {
  UNSUPPORTED_PROTOCOL: 'Verified simulation currently covers supported Meteora DAMM v2 compounding pools.',
  UNSUPPORTED_DIRECTION: 'The selected token is on the unsupported side of this pool.',
  UNSUPPORTED_POOL_LAYOUT: 'The pool owner or account layout could not be verified.',
  UNSUPPORTED_POOL_CONFIGURATION: 'The pool’s layout, status or fee configuration is outside the verified model.',
  FEE_SCHEDULER_ACTIVE: 'The fee schedule has not reached a verified fixed rate.',
  UNSUPPORTED_FEE_SCHEDULER: 'This pool uses a fee schedule outside the verified linear time model.',
  UNSUPPORTED_MINT: 'The model cannot verify this mint’s transfer behaviour.',
  POOL_IDENTITY_UNAVAILABLE: 'The selected pool identity could not be verified.',
};

export function StressLab({ result, now, loading, input, label, refresh, preset, outputPrice }: {
  result: Evidence | null; now: number; loading: boolean; input: bigint | null; label: string; refresh: () => void; preset: () => void;
  outputPrice?: z.infer<typeof marketResult>['outputReferencePrice'];
}) {
  const [shock, setShock] = useState(0);
  const [anchor, setAnchor] = useState<{ event: Event; mint: string } | null>(null);
  const model = evidenceFresh(result?.model, now) ? result?.model?.data ?? null : null;
  const curve = useMemo(() => model && input !== null ? modelCurve(model, input) : null, [model, input]);
  const price = model && outputPrice?.data?.mint === model.outputMint && evidenceFresh(outputPrice, now) ? outputPrice : null;
  const values = curve && model ? scenarioDisplay(curve, shock, model.outputDecimals, price?.data?.priceUsd) : null;
  const sourceEvent = anchor && model && evidenceFresh(result?.liquidity, now)
    && result?.liquidity.data?.events?.some(event => event.id === anchor.event.id) ? anchor : null;
  const scenario = sourceEvent && model ? historicalScenario(sourceEvent.mint,
    sourceEvent.event.legs.find(leg => leg.mint === sourceEvent.mint)?.amount ?? null, model) : null;
  const withdrawals = model && evidenceFresh(result?.liquidity, now)
    ? result?.liquidity.data?.events?.filter(event => event.kind === 'remove').slice(0, 3) ?? [] : [];
  const native = model ? unit(model.outputMint, model.inputMint, label) : '';
  return <section className="panel stress-lab" aria-labelledby="stress-title">
    <div className="panel-title"><div><h2 id="stress-title">What if liquidity drops?</h2><p>Liquidity Stress Lab · Current-pool hypothetical</p></div>
      <button className="inline-link evidence-refresh" disabled={loading} onClick={refresh}>Refresh model</button></div>
    {!values || !model ? <>
      <p className="notice" role="status">{loading && !result ? 'Verifying pool state…'
        : result?.model?.data && !model ? 'This model snapshot expired. Refresh to simulate with current reserves.'
          : model && input === null ? 'Enter a supply-valid position to simulate.'
            : model ? 'The position is outside the verified model bounds or below atomic resolution.'
              : modelReasons[result?.model?.reasonCode ?? ''] ?? 'Verified simulation is unavailable for this selection.'}</p>
      {!model && !loading && <button className="chip" onClick={preset}>Select a verified DAMM v2 preset</button>}
    </> : <>
      <div className="stress-grid">
        <div className="stress-controls">
          <label htmlFor="reserve-shock">Reduce pool reserves by <output htmlFor="reserve-shock">{shock / 100}%</output></label>
          <input id="reserve-shock" type="range" min={0} max={5000} step={1} value={shock}
            aria-valuetext={(shock / 100) + ' percent'} onChange={event => { setShock(Number(event.target.value)); setAnchor(null); }} />
          <div className="stress-presets">{[0, 1000, 2500, 5000].map(bps => <button key={bps} className="chip"
            aria-pressed={shock === bps} onClick={() => { setShock(bps); setAnchor(null); }}>{bps / 100}%</button>)}</div>
        </div>
        <dl className="stress-results">
          <div><dt>Baseline</dt><dd title={values.baseline}>{display(values.baseline)} {native}</dd></div>
          <div><dt>After reduction</dt><dd data-testid="stress-output" title={values.stressed}>{display(values.stressed)} {native}</dd></div>
          <div><dt>Output decrease vs. baseline</dt><dd className="gap">{pct(values.decrease)}</dd></div>
        </dl>
      </div>
      {values.indicativeUsd && price?.retrievedAt && <p className="muted">Indicative USD · baseline ${display(values.indicativeUsd[0], 6)}
        {' · after reduction $'}{display(values.indicativeUsd[1], 6)} · CoinGecko price retrieved {date(price.retrievedAt)}</p>}
      <p className="muted">Verified DAMM v2 compounding model · <a href={'https://explorer.solana.com/address/' + model.poolAddress}>Pool account</a>
        {' · Slot '}{model.slot}{' · '}{date(model.retrievedAt)}</p>
      <p className="muted">Model validation recorded 32 live comparisons with the pinned Meteora SDK and zero atomic-unit differences. <a href="https://github.com/Inclover05/coingecko-long-tail/blob/main/DEMO-READINESS.md#independent-parity">Recorded evidence</a> · <a href="https://github.com/Inclover05/coingecko-long-tail/blob/main/tests/m3-damm.test.ts">Parity tests</a></p>
      <p className="muted">Fixed input of {input?.toString()} atomic units. Proportional scaling preserves the starting reserve ratio before integer rounding.
        A real withdrawal or sell-off can also change prices and routes.</p>
      {input !== null && input > BigInt(model.supply) - BigInt(model.physicalInput)
        && <p className="notice">This hypothetical input exceeds the supply outside the selected pool’s known vault at this slot.</p>}
      <div className="event-anchors">
        <h3>Anchor to an observed removal</h3>
        {withdrawals.length === 0 ? <p className="muted">No usable recent removal is available for this verified pool.</p>
          : withdrawals.map(event => <div key={event.id} className="event-anchor">
            <p className="muted">{date(event.timestamp)} · CoinGecko observed removal</p>
            <div className="stress-presets">{event.legs.map(leg => {
              const derived = historicalScenario(leg.mint, leg.amount, model);
              return <button key={leg.mint} className="chip" disabled={!derived}
                onClick={() => { if (derived) { setShock(derived.basisPoints); setAnchor({ event, mint: leg.mint }); } }}>
                {display(leg.amount)} {unit(leg.mint, model.inputMint, label)}{!derived && ' · outside model range'}
              </button>;
            })}</div>
          </div>)}
        {scenario && sourceEvent && <p className="notice">Hypothetical today: {scenario.atomic} atomic units of {unit(sourceEvent.mint, model.inputMint, label)}
          {' / '}{scenario.currentReserve} current tracked atomic reserve, rounded down to {scenario.basisPoints} bps on both sides.</p>}
        {anchor && !scenario && <p className="muted">The event anchor expired. The slider value is now a manual scenario.</p>}
        <p className="muted">The historical reserve denominator is unavailable. The proportional scenario uses today’s reserve and does not recreate an asymmetric removal.</p>
      </div>
    </>}
    <p className="source-links"><a href="https://solana.com/">Solana account state</a> · <a href="https://docs.meteora.ag/">Meteora</a> · <a href="https://www.coingecko.com/en/api/">CoinGecko events</a></p>
  </section>;
}
