# Product Requirements Document (PRD)

**Working title:** Solana Exit Liquidity Intelligence (Concept 2B)  
**Version:** 0.3 — post-review corrections, 3 December 2026  
**Competition:** CoinGecko × Superteam Long Tail, Trading & Financial Markets  
**Budget:** $0 additional spend | **Internal submission target:** 14 December 2026 | **Sponsor deadline:** 15 December 2026 (confirm exact cutoff in listing)  
**Decision:** GO WITH MODIFICATIONS; scope approved in principle after feasibility, approved with the corrections recorded here. No final brand or visual identity selected.

## 1. Product purpose

A quoted token price multiplied by quantity does not establish the proceeds a trader can obtain. Long-tail Solana markets may have thin, fragmented or rapidly changing liquidity. A single position-sized quote gives useful immediate information, but does not explain the pool composition, sampled activity or sensitivity to changes in a supported pool's reserves.

The product is a read-only, single-token decision-support tool that connects three questions:

1. **Exitability:** What is this position worth at the reference price, and what is a current token-to-USDC exit quote for that quantity?
2. **Market evidence:** What observable pool-side reserves, trade activity and holder information help contextualize that quote?
3. **Stress Lab:** How would a fixed quantity's modeled single-pool proceeds change under a hypothetical proportional reserve reduction, if the selected pool's model is verified?

The value is in the integrated workflow, not in a new token price table, a generic safety scanner, a swap interface or a prediction. CoinGecko drives market valuation, pool selection/composition, trading and holder evidence; Jupiter complements it with read-only quotes; direct Solana reads establish mint supply, decimals, restrictions and eligible pool state. No investment recommendations or claims of guaranteed safety, profit, fraud detection or executed proceeds.

### Target users

Primary: prospective and existing retail traders of long-tail Solana tokens, using either a hypothetical dollar position or a known token balance. Secondary: researchers comparing liquidity conditions. No institutional portfolio, automated trading or full analytics terminal in MVP.

### Success criteria

- A visitor without a wallet can select a token, supply a position and understand the quote/reference gap without reading documentation.
- Every reported result has a source, a unit, appropriate freshness and coverage status; unsupported or invalid values never masquerade as zero.
- The full three-module experience is demonstrable on at least one newly verified, supply-valid preset; deeper and thin/no-route examples make contrasts clear. A preset failing live verification is honestly downgraded, not represented as current.
- Calculations and model eligibility pass reproducible automated tests; another developer can run the project from README instructions with their own credentials.
- Public demo, repository and submission meet sponsor rules; no secrets, fabricated data or paid dependencies.

## 2. Scope and priorities

P0 is required for MVP. P1 is attempted only after P0 passes acceptance and deployment checks. P2 is explicitly deferred until core delivery is secure.

| ID | Priority | Requirement |
|---|---|---|
| F01 | P0 | Solana token discovery, mint lookup and identity confirmation |
| F02 | P0 | Three or four curated, refreshable demonstration presets |
| F03 | P0 | USD / token-amount input, on-chain decimals and supply bounds |
| F04 | P0 | Current read-only Jupiter USDC quotes and a bounded quote ladder |
| F05 | P0 | Reference valuation, shortfall, effective price and size-related degradation |
| F06 | P0 | Chart/table and guarded, interpolated threshold when justified |
| F07 | P0 | CoinGecko pool composition and output-side reserve comparison |
| F08 | P0 | Sampled trade activity, sender concentration and directional balance |
| F09 | P0 | Raw holder concentration, known-vault matching and classification coverage |
| F10 | P0 | Coverage-aware indexed liquidity events |
| F11 | P0 | Direct mint checks, Token-2022 restriction and transfer-fee detection |
| F12 | P0 | Verified DAMM v2 compounding single-pool stress model and unsupported-pool fallback |
| F13 | P0 | Progressive loading, freshness, source labels, failure states and responsive accessible UI |
| F14 | P0 | Shared provider rate coordination, short caches, bounded requests, server-only secrets |
| F15 | P0 | Reproducible deployment, evidence-based demo and linked attribution |
| F16 | P1 | Optional public wallet-address balance prefill, then wallet connection if time permits |
| F17 | P2 | Supplementary holder PnL with explicit coverage; additional stress-model adapters; report export |

Excluded: swap execution, signing, seed phrases/private keys, custom programs, logins, full portfolio manager, background chain indexing, AI chatbot, fraud/rug scores, buy/sell/hold recommendations, universal stress coverage, paid subscriptions. No hidden or disabled controls advertising deferred features.

## 3. User journeys and page hierarchy

### A. Prospective trader (primary)

1. Open the app; see a short purpose statement and token search, plus one-click examples. No authentication wall.
2. Paste a mint or search a token name/symbol; select an explicitly identified Solana mint.
3. Set a hypothetical USD valuation or token quantity; see the normalized quantity, reference price and validation status.
4. Request analysis explicitly. Display the custom quote first, then additional bounded ladder points as they arrive. Market evidence loads independently.
5. Review headline quoted USDC proceeds versus reference valuation, size-related degradation and quote timestamps; expand chart/table and routes.
6. Inspect pool composition and sampled market context. If a model is eligible, adjust the stress slider locally; if not, inspect eligibility and optionally open a verified stress-ready preset.

### B. Existing holder

Same journey using the token-amount toggle; no wallet connection required. If P1 is implemented, paste a public address or connect an available wallet only to select one holding and prefill the exact RPC-derived quantity. Never request a signature or transaction. Keep the manual path equally capable. Clear imported state when changing address, disconnecting or switching accounts. Do not persist addresses unnecessarily.

### C. Judge / first-time visitor

Presets should include a deep-liquidity control, a thin/no-route archetype and a verified stress-ready pool; a fourth intermediate example is optional. Use freshly verified mint addresses and valid amounts, not a claim that historical conditions persist. Start with a meaningful summary, not a dashboard of unrelated charts. Provide an easily discoverable explanation of how CoinGecko, Jupiter and Solana are used. The demo must work without a wallet.

### D. Partial service availability

Keep previously successful modules available with visible timestamps. Failed quote retrieval must not erase pool evidence. A missing holder feed must not erase the quote. Never silently switch a live view to historical data. A recorded/synthetic mode, if allowed by provider terms, is explicitly selected or clearly labeled and does not replace the working live app.

## 4. Feature behaviors and acceptance criteria

### F01–F03: Identity, presets and input

- Search server-side through CoinGecko `/onchain/search/pools` with `network=solana&include=base_token,quote_token,dex` and documented `query` parameter. Resolve both sides; group results by distinct mint, retain representative pool(s). Validate returned network, actual mint account/program and pool relationships. Debounce/cancel obsolete searches. Show symbol/name, shortened mint with full copyable address, DEX and indexed pool TVL. Distinguish duplicate names; do not claim authenticity from TVL or symbol. When a pool address is pasted, offer its two identified token choices rather than guessing. An unindexed but valid mint receives a clear unsupported-data state.
- Presets use verified addresses, meaningful roles and supply-valid sizes. Revalidate before demo; seek 2–3 healthier compounding pools during setup. Do not promise a preset will always produce a specific quote.
- USD and token quantity are editable modes; preserve the actual atomic quantity through toggle conversion, using a timestamped reference price. Use verified supported decimals (0–18) and supply, positive finite decimal input, integer atomic amounts and deterministic rounding down. No scientific notation for micro-cap prices; avoid rounding nonzero values to zero. Show sufficient significant digits or a clearly marked tiny-value format. CALCULATIONS.md defines canonical arithmetic and display rounding.
- Reject amounts above current total mint supply or u64 bounds; skip impossible ladder points instead of silently quoting them. Where verified vault balances are available, warn about positions larger than supply outside those known vaults, without calling that quantity verified circulating supply. Do not estimate wallet-available balances from supply. If supply/decimals cannot be verified, do not request a position-sized quote. If reference price is unavailable, token-mode quotes may still work; USD input, reference valuation, shortfall and shortfall threshold are unavailable. Custom amount must remain visible if invalid.

**Acceptance:** identical-symbol mints remain distinguishable; stale search cannot replace a newer selection; invalid mint/pool is handled; negative, zero, nonfinite and over-supply input are rejected; tiny-price and large-atomic-value cases retain precision; toggling units never increases atomic quantity due to display rounding.

### F04–F06: Exitability module

- Obtain taker-free Jupiter Swap V2 `/order` token-to-USDC quotes, never execute or assemble transactions. Validate returned input/output mints, ExactIn swap mode, requested amount, positive output and provider error state. Canonical USDC identity needs no Jupiter call. Separate transport/HTTP success from usable quote. Use a maximum of four distinct supply-valid sizes per standard analysis including the custom size, adapting reference sizes for microcaps. Do not trigger quote calls on each slider movement/keystroke. Prioritize custom size, progressively fill the rest; cache/coalesce identical requests subject to freshness and terms.
- Show reference value (CoinGecko price × actual normalized token quantity), quoted USDC, effective USDC/token, valuation shortfall vs reference, and size-related degradation vs smallest valid comparable quote. Retain signed results. If showing USD equivalent, identify observed USDC/USD conversion or explicit USDC parity assumption. Do not label these differences pure slippage or price impact. Fee information and provider impact fields, if displayed, use documented units and remain separate. Explain that route, fee and timestamp differences affect comparisons.
- Chart x-axis uses actual numeric position valuation, or normalized token quantity if the reference price is unavailable; valid observations are discrete points, with a reference line and optional explicitly interpolated segments only across valid comparable points. No connection across gaps or implied extrapolation. Table provides exact observed quantities, quote outputs and statuses, including skipped sizes.
- Threshold: default 10% valuation shortfall (not a safe limit). Estimate a crossing only between valid, comparable, sufficiently fresh points bracketing it; identify interval, metric and approximate nature. If all tested values are below/above, report that observation, not a maximum. Missing, stale or ambiguous crossing data suppresses an estimate; minor nonmonotonic noise entirely on one side of the threshold is permitted by CALCULATIONS.md. Max 30 s cohort span and freshness; display elapsed span. CALCULATIONS.md will specify precise rules.

| Quote outcome | Required UI |
|---|---|
| 2+ usable quotes | Chart/table with observed points and any valid bracket; show coverage |
| 1 usable quote | Single quote and table; no curve/threshold implied |
| 0 usable quotes, all attempted eligible sizes confirmed provider no-route | “No full exit route quoted at the tested sizes” prominent state with attempted sizes; keep market evidence visible; no zero-value curve |
| Invalid supply/quantity | Clear validation error or skipped point; no provider request |
| Rate limit/timeout/provider error | Unavailable/retry state, not no-route; show last result only if marked stale |
| Mixed outcomes | Show valid points plus per-size statuses; do not fill missing amounts with zero |

**Acceptance:** no-route and 429 responses yield different states; one-point chart never implies a curve; over-supply BTV-style requests are rejected; USDC units and provider timestamps are shown; negative shortfall is possible; invalid interpolation is suppressed; rapid token/size changes never show the previous selection's quote as current.

### F07–F10: Market evidence module

- Display selected pool address, DEX, pair, total indexed TVL, target-side and opposite-side balances and USD values from CoinGecko composition. Identify output asset by mint relationship (not necessarily the field called quote token). Show a proportion visualization only when side values are comparable; explain that reserves are not executable depth. Do not merge pool TVL with Jupiter's route liquidity. Additional pools may be listed with individual scope; no misleading cross-pool sums.
- For token-wide scope and a defined recent UTC window (1 hour), fetch at most three token-level trade pages with anomaly flags, deduplicate by event ID within scope, normalize direction against target mint. Show observed volume, distinct transaction senders, volume concentration (e.g. share of top five observed senders), buy/sell directional balance, flagged/unflagged/unknown volume status. Track time window, number of rows/pages and whether cursor exhausted or truncated. Do not merge overlapping token- and pool-level feeds or call senders unique humans; no wash/fraud verdict. Zero-denominator metrics unavailable.
- Show raw concentration based on returned holder rows, coverage and identified pool accounts. Cross-match exact known token vaults and verified pool authority/owner relationships when holder schema identifies owners rather than vault accounts. Do not label unknowns as insiders or infer control. Excluding known infrastructure must be explicitly described, use a documented denominator and retain unknown classification. PnL is optional and nullable.
- Liquidity events: show timestamped add/remove events, output-side token amounts and net flow only for returned coverage and valid orientation. Distinguish supported/populated, empty, unsupported and provider failure. Empty does not prove no withdrawals; withdrawals do not prove malicious intent. Use current composition and sampled activity as fallback; no reconstruction of reserve history from OHLCV alone.

**Acceptance:** GLIDEPUP-style reserve asymmetry is displayed with correct side orientation; missing side data is not inferred from half TVL; same-transaction multiple legitimate swaps are retained; truncated trade windows labeled; known pool vault vs unknown holder distinguished; empty liquidity feed vs unsupported vs failure rendered separately.

### F11–F12: RPC and Stress Lab

- Batch read-only Solana RPC requests where practical; verify mint account owner, decimals, supply, authorities and extensions. Distinguish absent, present and unknown restriction status. For transfer-fee config, identify active epoch fee schedule/cap if reliably decoded; otherwise display presence and unknown active rate. Test a real fee-enabled mint during integration. Do not double-deduct fees or claim verified fee inclusion without evidence. Restrict model use for unverified token behavior.
- MVP model: only positively verified eligible Meteora DAMM v2 compounding pools with supported fixed output-fee semantics, verified token A → token B direction, layout_version=1, pool_status=0, collect_fee_mode=2, demonstrably static fees (including scheduler state), reserves, program/layout, pool state and physical-vault consistency. Do not infer compatibility solely from DEX name or full-range label. CALCULATIONS.md specifies exact eligibility, protocol rounding, test vectors and reserve bounds. PumpSwap and other adapters are deferred unless fully verified and approved as scope change.
- Slider 0–50% proportional reserve reduction (initial UI range); fixed user quantity, instant local scenario calculation after verified state retrieval. Show native output-token amount (SOL for verified SOL-paired presets), baseline, modeled result and percentage reduction. Show indicative USD conversion from a timestamped output-asset price when available; never merge with Jupiter's USDC quote or treat it as routed stress. Explain that a hypothetical reserve shock is not necessarily a feasible LP withdrawal. No fresh API call for every slider tick.
- Ineligible/unknown/stale state: explain specific reason, show existing observed quote ladder/composition, provide verified stress preset link. Never fabricate simulation. Preserve current token context or make switching explicit.

**Acceptance:** verified baseline and non-increasing integer output under fixed-input shocks match approved test vectors (equal outputs allowed; continuous formula strictly decreases for positive input/reserves); outputs bounded by reserves; unsupported mode or dynamic fee suppresses result; unit separation survives token/pool switches; zero withdrawal reproduces baseline; valid demo position does not exceed supply and preferably fits known outside-pool balance; slider does not call external API.

### F13–F15: Product reliability and presentation

- Visual hierarchy: answer first, then evidence, then stress details; desktop and mobile, keyboard-operable inputs, clear focus, readable micro-cap data and accessible table equivalent for charts. No dead controls; show wallet entry only after implementation. Use compact `Indexed`/`RPC verified`, `Quoted`, `Estimated`/`Interpolated`, `Simulated` and `Recorded` labels with provenance. Avoid green “safe” or red “fraud” verdicts.
- Show one concise timestamp per module, with provider/retrieval details available in expansion; preserve both separately in data. Show stale state at expiry and a refresh control; use bounded TTL, stale-state handling, request identity and cancellation. Parallelize independent CoinGecko/RPC calls; shared atomic Jupiter budget and per-client throttling across deployed instances; fail closed on coordinator failure for uncached provider calls. Retry with bounded backoff, not an uncontrolled queue. Confirm quotas/hosting terms in ARCHITECTURE.md. Target progressive useful content in a few seconds on typical connection; measure actual latency under cold/warm and 2–3 simultaneous clients rather than guarantee timing.
- Keys server-only; never accept arbitrary proxy URL, expose credentials or log full auth headers. Fresh repository, ignored secret files, secret-scan history and built assets. Use the existing locally configured credentials. Keep them server-only.
- Place linked attribution near data: [Powered by CoinGecko API](https://www.coingecko.com/en/api/) and/or [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com/) consistent with guide; separate Jupiter quote and Solana RPC source labels. No logo edits or implied endorsement. No public raw API dumps or recorded fixtures without permission; prefer clearly synthetic test fixtures where redistribution is unclear.
- Free hosting: Vercel preferred only if plan terms permit this use; verify before deployment and choose a compliant zero-cost fallback if needed. No surprise paid upgrades. Deploy initial slice early. Handle Analyst access expiry 31 December visibly; do not promise indefinite premium operation. README must document required credentials and availability limitations.

**Acceptance:** anonymized user can complete core flow on desktop/mobile; one service failure does not crash others; expired quotes cannot appear fresh; concurrent uncached requests respect global rate limits; no client secret in network requests/bundles or Git; source links visible close to relevant cards; clean clone runs with documented environment and tests.

## 5. Demo and submission acceptance

Three-minute narrative: show deep control, thin-liquidity/confirmed no-route example (if live conditions still support it), then a verified supply-valid stress preset and an observed/interpolated threshold only if valid. Use live results where possible; recorded examples explicitly labeled and permitted. The Dec 3 BTV $5,000 test exceeded inferred supply and is not a product-valid demo; even $250 may exceed estimated outside-pool supply. Recheck actual RPC supply and choose a realistic amount. The GLIDEPUP and LEAN observations are historical, not claims about today's market. Do not force outcomes for narrative effect.

Required deliverables per official listing: live app/demo URL, public GitHub repo, publicly viewable video ≤3 minutes, README with setup, `.env.example` without real keys, CoinGecko usage and Solana usage sections, 2–4 screenshots/GIFs, attribution near data. Only one track. Build during contest; no reskinned Builder Kit. Record actual deadline and timezone before submission. Internal target Dec 14; early deployment by Dec 6–7; no P1 work before P0 acceptance.

## 6. Evidence and decisions to carry into the other four specs

The existing Dec 3 feasibility archive contains SUMMARY.md, FEASIBILITY_REPORT.md, API_CAPABILITIES.md and README.md. It reports 15/19 valid sample quotes (plus one authentication control), zero observed 429s in the paced run, five composition-bearing pools, 53% null holder PnL, 95% unlabeled holders, four truncated trade feeds, empty PumpSwap liquidity feeds and populated DAMM v2 feeds, and one verified compounding model. It is a small purposive snapshot, not a general performance guarantee. Raw request ledger/scripts referenced by reports were not included in the archive; results have not been independently reproduced here.

Open implementation checks (not a new research gate): find 2–3 healthy stress-ready presets; test real Token-2022 transfer-fee mint; verify quote fee semantics if available; test shared limiter with simultaneous clients after proxy exists; verify permitted hosting, fixture rights and exact cutoff. CALCULATIONS.md owns formulas and test vectors; ARCHITECTURE.md owns endpoint schemas, stack and detailed UI/rate/cache design; PLAN.md owns task order and submission checklist; AGENTS.md owns agent guardrails. Resolve inconsistencies explicitly rather than let Codex choose silently.

### Primary references

- Official contest listing: https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/
- CoinGecko search: https://docs.coingecko.com/reference/search-pools
- CoinGecko pool details: https://docs.coingecko.com/reference/pool-address
- CoinGecko attribution: https://brand.coingecko.com/resources/attribution-guide
- Jupiter quote docs: https://developers.jup.ag/docs/swap/order-and-execute
- Jupiter rate limits: https://developers.jup.ag/docs/portal/rate-limits
- Solana RPC: https://solana.com/docs/rpc/http/getmultipleaccounts
- Meteora docs: https://docs.meteora.ag/
- Vercel fair use: https://vercel.com/docs/limits/fair-use-guidelines

**Review gate:** accept or amend this PRD before generating the master build prompt. Do not start new product ideation. CALCULATIONS.md defines numeric behavior; unresolved technical behavior stays explicitly gated.
