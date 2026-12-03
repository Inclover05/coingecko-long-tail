# CALCULATIONS.md — Financial and market-data specification

**Version:** 0.2 — post-review corrections, 3 December 2026  
**Project:** Solana Exit Liquidity Intelligence (Concept 2B)  
**Companion:** PRD.md v0.3  
**Authority:** This file owns arithmetic, units, eligibility, precision and numeric acceptance tests. Architecture owns transport, schemas, cache implementation and UI styling. No production code yet.

## 1. Evidence and terminology

The December 3 feasibility archive reports 15 usable quotes out of 19 attempted sample sizes, 5/5 pools with side-separated composition, one DAMM v2 compounding stress model, and partial holder/trade/event coverage. Its underlying scripts and raw response ledger were not included in the archive. Do not claim independent reproduction or universal pool coverage. BTV’s $5,000 test quote exceeds its inferred total supply; its $250 and $1,000 sizes exceed estimated supply outside the tested pool. Do not use those as realistic position examples. Re-read mint supply and vault balances on-chain before selecting presets. GLIDEPUP's smallest request explicitly reported insufficient liquidity; its larger requests had a generic quote failure, not independently established no-route causes.

Use `Indexed` (CoinGecko observation), `RPC verified` (specific observed account field), `Quoted` (Jupiter estimate), `Interpolated` (derived estimate), `Simulated` (model), and `Recorded` (historical fixture). None implies future execution. No buy/sell recommendations, safety score, insider inference or guaranteed proceeds.

## 2. Canonical types and arithmetic

- Use `bigint` for all atomic token amounts, mint supply, vault quantities and protocol integer computations. U64_MAX = 18446744073709551615n. Token decimal count d is a verified mint field, raw integer 0–255; supported calculations require 0–18 inclusive. Above 18 is UNSUPPORTED_PRECISION before exponentiation or quote; use BigInt powers and bounded input. Do not infer decimals from symbol or a hardcoded list. Reject invalid/out-of-range values.
- Use exact decimal string parsing (including provider exponent notation if valid) and rational BigInt operations for conversion to atomic units and comparisons at integer boundaries. Use decimal.js with explicit precision (at least 80 significant digits, or dynamic precision when necessary) for displayed ratios, prices and financial summaries. Never calculate token amounts via `Number`, `parseFloat`, `Math.pow` or floating-point multiplication. Set precision explicitly in isolated utility module; don't change global settings across requests. For exact floor division, use integer numerator/denominator, not rounded decimal intermediates.
- Validate positive finite prices, positive amounts and nonnegative balances; numeric fields missing/null/invalid are unavailable, not zero. Parse exact integer JSON strings as BigInt. For RPC or API numeric values that can exceed JS safe integer precision, use lossless JSON parsing or documented string fields. JSON output uses decimal strings; UI chart may convert bounded display values to Number only after calculations and validation. Never round before comparison.
- Input limits: unsigned plain decimal, no exponent, no thousands separator (UI may normalize documented separators before validation), max 100 characters, at most 60 significant digits, fractional precision must not exceed mint decimals in token mode unless explicit round-down preview is shown. Reject zero after normalization. USD input may allow up to 8 fractional digits. Never silently cap a custom position. Return requested and actual normalized quantity; display rounding loss. No unsafe arbitrary giant exponent parsing from untrusted API responses.
- State key includes network, mint, input atomic amount, output mint, quote settings, analysis ID, source snapshot timestamps. No obsolete analysis result may replace new selection.

## 3. Position sizing and supply gates (F03)

Definitions: `d` mint decimals, `D=10^d`, `S` atomic mint supply at recorded RPC slot, `P` positive CoinGecko USD/token reference price, `U` requested USD value, `T` requested token units, `a` normalized atomic input, `N=a/D` human token quantity.

USD mode: `a=floor(U*D/P)` using exact rational arithmetic. Token mode: `a=floor(T*D)`. `V=N*P` is the actual normalized reference value; never keep the requested USD number as V after flooring. If P unavailable, no USD conversion; token mode can obtain a supply-valid quote and show USDC, but V/shortfall/valuation-axis are unavailable. Unit-toggle preserves a and the original P snapshot until a user explicitly edits or refreshes; use a token-quantity axis if no price. Reference valuation is not cost basis, purchase simulation, profit or guaranteed value.

Hard gate before any Jupiter call or stress calculation: valid Solana mint + supported token program + verified decimals and supply + `0<a<=min(S,U64_MAX)`. Reject or skip invalid sizes, no silent cap; supply zero invalid. Do not use FDV or top-holder percentages as authoritative supply. A supply-valid hypothetical input does not prove a user has it.

`outsideKnownVaults = S - sum(unique verified target-token pool vault atomic balances)` at consistent slot/commitment. Include only confirmed vaults for this mint, deduplicate by address; if sum exceeds S or snapshot inconsistent, unavailable. This is an upper bound on supply outside known vaults, not circulating supply and not verified user balance. Warn if a exceeds it; exclude such a from curated demos. [P1 — Deferred] For a wallet-prefilled position, aggregate exact eligible token balances by mint, distinguish frozen/restricted balances, never silently include unavailable holdings as transferable. Refresh mint supply on analysis (short bounded cache) and never present cached supply as a fresh chain read.

## 4. Quotes, reference valuation and derived metrics (F04–F06)

Read-only Jupiter Swap V2 GET /swap/v2/order, no taker or transaction execution. Exact-in token to canonical Solana USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 6 decimals; verify). Self-to-self USDC input: no swap; explain identity case, do not fabricate routed quote. Accept only expected input/output mints, documented swapMode=ExactIn, exact full input amount, positive valid output atomic amount, documented successful response/no error; retain router and route details when returned. Partial/error output not a full quote. Unknown error is not proof of no route. Keep no-route, partial, invalid input, throttled, provider failure, unsupported and stale distinct. Display returned feeBps and feeMint separately when valid; no fixed platform-fee assumption or duplicate deduction. Do not subtract returned fees again; fee semantics are provider/version-specific. The experiment did not establish transfer-fee inclusion for fee-enabled tokens.

Let `b` be output atomic USDC; `Q=b/10^6` USDC. P and V use one reference snapshot for the analysis. For MVP use explicit nominal parity `R=1 USD/USDC` for reference comparison, label it next to values; no claim of exact dollar redemption. If a reliable observed USDC/USD conversion is later used, apply same timestamped R across comparable ladder points, label conversion. `Qusd=Q*R`.

- Valuation difference USD = `V-Qusd` (signed).
- Valuation shortfall percentage = `100*(V-Qusd)/V` for V>0. Negative means quote exceeds reference; never clamp, never call realized loss or pure price impact.
- Effective price = `Q/N` in USDC/token (N>0). Compute from actual returned full input.
- Size-related execution degradation relative to smallest valid comparable quote = `100*(1-(Q_i/N_i)/(Q_base/N_base))`. Baseline = 0%; negative allowed. Not a derivative, not pure liquidity or slippage. Router/fees/time may vary. Compare same mint pair, exact-in mode, quote settings and freshness cohort. Disclose route differences. Use at least two comparable quotes for meaningful degradation.
- Do not compute a metric with missing or zero denominator. A no-route or rate-limited request has no proceeds or shortfall, not 0 USDC or 100% shortfall. A returned partial amount is diagnostic only.
- Jupiter's V2 documented `priceImpact` is a signed percentage field; deprecated `priceImpactPct` uses a ratio. Reconfirm field semantics at integration, display separately with documented sign convention; no arithmetic use in shortfall. `slippageBps` is tolerance, not realized slippage. Network/rent/priority/transfer fees and platform fees distinct. No claim of all-in net cash after all transaction costs.

### 4.1 Bounded adaptive ladder

At most 4 distinct atomic sizes per analysis, custom first. Start candidates $250, $1,000, $5,000 plus custom first; dedupe by atomic amount. If custom duplicates a preset, append $25,000 if supply-valid. Do not exceed four distinct requests; if reference prices are absent, choose up to three positive fractions of custom atomic quantity (1/4, 1/2, 2x) and apply gates. For microcaps adapt skipped presets to distinct fractions (1%, 5%, 10%) of verified outside-known-vault upper bound when positive, otherwise of mint supply; never replace invalid custom size without consent. Floor atomic units, reject zero or duplicate, validate all; do not request amounts above supply. Demo presets must fit verified outside-known-vault upper bound when known; allow user hypothetical warning per PRD. Do not imply that a theoretical amount is actually owned. Stop after at most 4 successful/failed unique requests, with bounded retry budget defined in architecture. Use custom before extra samples. No automatic quote on every keystroke or slider movement.

### 4.2 Comparability and interpolation

Initial engineering defaults: reference snapshot and quotes max 30 s old for current display and maximum 30 s between first and last quote retrieval in a ladder; all comparison points must still be individually fresh at evaluation. Show cohort span. Do not extend freshness by waiting or cache reuse. Use provider observation time where supplied, separately from local retrieval time. On expiry show stale; do not imply current. No threshold for stale or mixed analysis IDs. The reference price remains fixed within one analysis. Cache hits must meet the same cohort/freshness requirements. If routes differ, label interpolation as local and not a guarantee; if incompatible settings or significant timestamp gaps, suppress estimate.

Default threshold T=10 percentage points of **valuation shortfall**, not safety or price impact. Sort successful points by actual V (or explicitly defined token-quantity axis for other metrics; P0 threshold requires reference valuation). Need at least 2 distinct points, both valid/fresh, same analysis settings, no invalid/missing attempted point between chosen pair. Require a single clean upward crossing: all successful comparable observations before the bracketing pair strictly below T, all after strictly above T, and adjacent valid points bracket T with no missing/failed attempted point between them. Small fluctuations wholly on one side are allowed. Do not infer the first crossing across an unobserved gap; label coverage outside bracket and suppress if any observed reversal or other crossing creates ambiguity. If exact equality occurs at a single observed point, show observed threshold only with earlier points strictly below and later points strictly above T; plateau/multiple crossings: no unique estimate. If `m1<T<m2`, `V*=V1+(T-m1)*(V2-V1)/(m2-m1)`. Report interval `[V1,V2]` and approximate label. Do not claim max size or solve beyond range. If all valid tested sizes below/above threshold, report only that (and coverage); if missing points interrupt curve, suppress authoritative crossing. Never treat missing observations as zero or smooth across gaps. Baseline quote is not assumed zero-impact.

## 5. Market evidence (F07–F10)

### 5.1 Pool composition

Orient by mint, not field name. Target mint matches exactly one pool side. Opposite mint is output asset of that single-pool swap, not necessarily final USDC route output. Keep native quantities and indexed USD side values separate. `sideShare=100*Yusd/(Xusd+Yusd)` only when both valid nonnegative comparable observations and sum positive. Show provider total TVL separately; do not force sums equal, infer missing side by subtraction or divide TVL by two. Mark discrepancies with timestamps and source. Indexed balance is not executable depth or physical vault guarantee. No naive pooling of reserves from unrelated venues or double counting across search results.

### 5.2 Observed trade metrics

Use one-hour UTC interval `[start,end]`, token-wide scope via `/onchain/networks/solana/tokens/{mint}/trades/range` only, labeled “Token-wide 1h observation (up to 3 pages)”, bounded pagination (max 3 pages, documented page size). Filter to interval and selected mint. Deduplicate exact event IDs within scope; when absent, only use a documented stable composite event key including transaction and event/instruction identifier; otherwise report uncertain duplicate coverage, never dedupe on tx hash alone. Do not combine overlapping pool/token feeds. Require positive finite USD volume for volume metrics; report excluded invalid rows. `Vobs=sum(valid volumes)`. `Vflag`, `Vunflag`, `Vunknown` partition Vobs according to explicit true/false/missing flag. `flaggedShare=100*Vflag/Vobs` etc; unknown separate. Anomaly != wash trading, unflagged != organic.

Use documented trade from/to mint fields: target token received = buy; target token sent = sell; ambiguous = unknown. If direction is only provider base-relative, normalize via pool relationship; if not verifiable, unknown. `buyShare=100*B/(B+L)` for valid classified USD volume, `imbalance=100*(B-L)/(B+L)` signed; display unknown direction coverage against Vobs. Counts and volumes distinct. Unique transaction senders are unique valid reported addresses, not humans. Sum valid USD volume per known sender; `top5Share=100*sum(top min(5,n) sender volumes)/sum(known-sender volumes)` and report known-sender share of Vobs. Missing sender rows don't form a fictional whale. Ties deterministic address order; top trader PnL rankings cannot substitute for observed volume concentration. All zero denominators unavailable. Report row counts, valid volume counts, pages, requested/observed window, exhausted cursor vs truncated/failed; sampled is not complete market.

### 5.3 Holders

Display provider supply percentages for returned rows with provider denominator explicitly labeled; validate percentages and units. If calculating independent RPC supply shares, `100*balanceAtomic/S` for correctly identified same-mint account balances at compatible snapshot. Never mix denominators. Raw top-K share = sum first K valid returned ranked shares (label actual count and incomplete coverage); dedupe by appropriate holder entity identifier; do not add owner and its vault account twice. Match exact verified vault address or verified owner/authority relationship only if response semantics support it. Raw shares may include pools; show verified infrastructure tags and unknown labels. For P0 no adjusted concentration estimate unless numerator and denominator are provably consistent; showing known-vault excluded rows separately suffices. No insider assertions. PnL P2 only; null distinct from zero, never selling intent.

### 5.4 Liquidity events

For selected pool within reported time window, deduplicate stable event identifiers, match opposite mint, use positive native amount magnitudes and kind. `net= sum(add output amounts)-sum(remove output amounts)`; native output units only. Optional USD flows use event-time side price if known, not total two-sided event USD. Record coverage and truncation. No indexed events, unsupported, missing data and API failure are distinct states. No historical reserve reconstruction from OHLCV or inference that a withdrawal is malicious.

## 6. Verified single-pool Stress Lab (F11–F12)

### 6.1 Eligibility — fail closed

P0 only Meteora DAMM v2 compounding configurations explicitly verified for target->opposite side with fixed output-side fee and compatible mint behavior. Require verified program owner/IDL version, `layout_version=1`, `pool_status=0` (enabled), `collect_fee_mode=2` (verify against pinned program source), no active dynamic/unsupported fee schedule; prove any fee scheduler is at a static terminal state, `targetMint === token_a_mint` and output mint equals `token_b_mint` (B→A uses input-side fees and is unsupported in P0), tracked reserves and physical vault balances, positive reserves, valid fee fraction, matching supply and account snapshots. Recheck layout and protocol integer math with pinned official SDK/program source and test against independent baseline; a DEX label, extreme range or `concentrated_liquidity=false` alone is not enough. For token transfer fees/hooks/frozen or unsupported extensions, do not enable verified model until adapter can handle them. Mint/freeze authority presence alone is not proof of active restriction. Record slot/commitment, fee source and model version. Cross-check tracked reserve ratio vs decoded protocol price with explicitly tested tolerance, and reject material discrepancy; do not substitute CoinGecko TVL for on-chain reserves. For P0 no PumpSwap assumed-fee output, no Orca/DLMM/other modes. Unknown, stale or unsupported model gets reason, current observed evidence and stress-ready preset link. Never silently simulate another token/pool.

### 6.2 Scenario mathematics (continuous model and integer adapter)

`x` tracked input reserve in atomic target units, `y` tracked output reserve in atomic opposite units; `a` fixed normalized target atomic input. All positive. `w` reserve shock in integer basis points 0..5000 (slider UI 0–50%); `s=(10000-w)/10000`. `f` fixed total output fee fraction in [0,1). Continuous model: `gross=(s*y*a)/(s*x+a)`; `net=gross*(1-f)`. Same formula in human token units only when each side's decimals are consistently applied. Shock reduces both reserve sides proportionally; no assertion of actual LP removal, unchanged price at model start, no trade-route recalculation, no time evolution or changed fee. Fee allocation/compounding split is not an additional fee.

Integer scenario: initial planned deterministic shock reserves `xs=floor(x*(10000-w)/10000)`, `ys=floor(y*(10000-w)/10000)`; similarly scale physical vault bounds for a conservative scenario. Reject if either becomes zero. Use official pinned DAMM v2 integer swap/fee semantics for this direction and pool mode, including exact rounding and denominator. Validate gross and net bounds, and verified static fee on the recorded slot/time; do not assume a scheduler is static solely because its current value equals the minimum. Continuous preview may use `floor(ys*a*(F-fn)/((xs+a)*F))` for fixed fee numerator fn / denominator F **only as a reference rational model**, not as universal protocol exactness. Protocol may round gross and fee at different stages; never mark exact merely because a single example agrees. Establish independently verified test vectors at integration for small/large quantities and both directions if supported. If official calculation cannot be reproduced, label model as simulated approximation only when assumptions and bounds are valid, or suppress; do not claim exact protocol match. Model eligibility requires passing baseline validation and physical bounds. No output greater than scaled tracked reserve or available scaled physical vault output; no negative output. Check gross and net. Integer rounding may produce equal consecutive outputs. Require non-increasing integer output net(w2)<=net(w1) for w2>w1 for the supported adapter; suppress any violations rather than clamping results. Continuous formula is strictly decreasing for positive x,y,a and valid f. Reject zero-output scenario as below model resolution or show explicit 0 atomic units only if confirmed by model (not no-route).

`baseline=net(w=0)`, `stressed=net(w)`, `reduction=100*(baseline-stressed)/baseline` if baseline>0. Native output `netAtomic/10^d_out` primary (SOL when wrapped SOL is opposite). Indicative USD=`nativeOutput*timestamped CoinGecko output-asset USD price`; unavailable if price invalid/stale. Do not mix with Jupiter USDC or claim route-wide stress. Use fixed same input and price snapshot during slider movement; no external API per slider tick. Wallet-specific quantities not required. Display model assumption and snapshot; do not use BTV's unrealistic size as demo. Refresh model if source state changes/stales.

### 6.3 Token-2022 fee detection

Decode actual mint program, extensions and epoch fee schedule if possible; transferFeeConfig has older/newer schedule and maximum fee. Select olderTransferFee if currentEpoch < newerTransferFee.epoch, otherwise newerTransferFee; report active bps and maximumFee in atomic units. Epoch must be compatible with mint snapshot (use slot and epoch schedule or current epoch read; short cache with boundary invalidation). If uncertain mark active rate unknown. Detection does not establish route fee handling. Do not subtract fee again from Jupiter output. Require a representative fee-enabled mint in integration check; no transaction execution. For P0 disable verified stress for transfer-fee or other unverified transfer-altering extensions. Distinguish absent, present and unknown. [P1 — Deferred] Wallet prefill: account frozen status and spendable amount separate.

## 7. Deterministic acceptance vectors (synthetic unless specified)

These are test inputs, not market observations. Implement automated unit tests with explicit expected values. For displayed ratios compare to specified precision; for atomic values exact equality.

| ID | Input | Expected |
|---|---|---|
| C01 | d=6, U=500, P=0.00025, S>=2000000000000 | a=2000000000000; N=2000000; V=500 |
| C02 | d=2, U=1, P=3 | a=33, N=0.33, V=0.99; never 1.00 |
| C03 | d=9, T=9007199.254740993, S>=9007199254740993 | a=9007199254740993 exact (above JS safe integer) |
| C04 | a=S+1 or a=18446744073709551616 | rejected before quote |
| C05 | S=1000, verified distinct vaults 800 and 50, a=200 | outside-known-vault bound 150; warning, not guaranteed circulating supply |
| C06 | vault sum>S, unknown decimals, or amount rounds to zero | unavailable bound or invalid amount as appropriate; no invalid quote |
| C07 | V=500, Q=380, R=1 | shortfall 24%; difference 120 USD |
| C08 | V=100, Q=102, R=1 | shortfall -2%; no clamping |
| C09 | small N=100,Q=99; large N=1000,Q=800 | degradation 19.191919...% |
| C10 | V1=1000,m1=4; V2=5000,m2=12; T=10 | interpolated V*=4000, interval [1000,5000] |
| C11 | m=[4,12,7] or gap/stale quotes | no authoritative interpolation |
| C12 | 0 valid quotes; first explicit no route, others 429 | mixed unavailability, no zero curve, no threshold |
| C13 | pool target is named quote side, base USD=100, quote USD=900 | output-side share 10%; no assumption about route depth |
| C14 | valid trade volumes flag=true:10, false:70, unknown:20 | observed 100; 10%/70%/20%; no organic label |
| C15 | buy 60, sell 20, unknown 20 USD | buy share 75% classified; imbalance 50%; classified coverage 80% |
| C16 | events add 3 SOL, remove 1 SOL | observed net +2 SOL; empty feed -> unavailable, not zero |
| C17 | synthetic x=1,000,000 tokens, y=100 SOL, a=100,000 tokens, f=.01, w=0 | continuous net=9 SOL |
| C18 | same as C17, w=5000 | continuous net=8.25 SOL, reduction 8.333333...% |
| C19 | same pool but unsupported fee/mode or output > scaled vault | no verified model output |
| C20 | same valid model, 0 shock and no price conversion | baseline identical to stressed; native output shown, USD unavailable |
| C21 | missing anomaly flag and missing sender | unknown anomaly; exclude sender from known-sender denominator, report coverage |
| C22 | token toggle round trip with unchanged snapshot | exact original atomic amount; no extra quote |
| C23 | partial response with positive outAmount and mismatched inAmount | reject as full quote; no proceeds/shortfall |
| C24 | one valid quote / all below threshold / exact single crossing | single-point view / tested-range observation / observed threshold respectively |

| C25 | input mint equals canonical USDC | identity explanation; no Jupiter request |
| C26 | eligible compounding pool except targetMint=token_b_mint | verified stress suppressed: unsupported direction |
| C27 | older fee 25 bps, cap 1000 atomic; newer epoch 200, fee 100 bps cap 2000 atomic; current epoch 199 then 200 | older then newer schedule; display respective caps; verified stress suppressed for transfer-fee mint |
| C28 | two events share tx_hash, distinct stable event IDs | retain both; exact repeated event ID counted once |
| C29 | valid ExactIn quote with feeBps=50; then ExactOut otherwise identical | first valid, show 50 bps (0.5%) separately; second rejected |
| C30 | V=[250,1000,5000,25000], m=[0.42,0.41,2.5,12], T=10, fresh comparable and no gap | crossing 20789.473684... USD between 5000 and 25000; no claim of safe limit |
| C31 | d=18 then d=19 | supported precision then unsupported; no quote for latter |
| C32 | quote cohort span 28s, oldest retrieval age 29s, all otherwise comparable; then oldest age 31s | eligible then stale; suppress current threshold |
| C33 | integer scenario outputs [100,100,99] as w increases | non-increasing passes; [100,101,99] fails verification |
| C34 | custom=$1000, valid presets, exact atomic amounts distinct for other presets | request custom then 250,5000,25000; max four |

Integration tests must include a fresh deep token, thin token, verified stress-ready compounding preset with supply-valid and preferably outside-vault-valid amount, a Token-2022 fee-enabled mint (detection only), unsupported pool, and stale/429/timeout responses. Verify SDK integer output on multiple eligible state snapshots independently of this reference formula. The prior BTV run is evidence of a candidate formula, not the required independent production test suite.

## 8. Open decisions for architecture and plan (not a new feasibility phase)

- Choose pinned SDK/account decoder and exact fee-rounding adapter; record source version, compare against official implementation. Confirm same-slot pool/mint/vault read strategy and reserve-price tolerance.
- Specify validated API schemas, provider error mapping and cache/queue behavior; test simultaneous 2–3 clients after deployment. Confirm freshness limits with provider terms.
- Find 2–3 healthy eligible stress presets and validate realistic supply-bounded amounts; no guarantee historical examples remain live.
- Check transfer-fee mint detection, price availability and exact documented quote fields. Public demo may use explicitly synthetic fixtures for testing; no unlicensed raw data redistribution.
- Keep P1 wallet import off until all P0 tests pass. No further broad sampling needed before planning.

## 9. Sources and review gate

- Local evidence: FEASIBILITY_REPORT.md sections C–I and API_CAPABILITIES.md from December 3 feasibility ZIP.
- CoinGecko pool data: https://docs.coingecko.com/reference/pool-address
- CoinGecko trade history: https://docs.coingecko.com/reference/token-trades-contract-address-range
- CoinGecko liquidity events: https://docs.coingecko.com/reference/pool-liquidity-events-contract-address
- Jupiter order schema: https://developers.jup.ag/docs/api-reference/swap/order
- Solana batch RPC: https://solana.com/docs/rpc/http/getmultipleaccounts
- Solana transfer fees: https://solana.com/docs/tokens/extensions/transfer-fees
- Meteora accounts: https://github.com/MeteoraAg/docs/blob/main/developer-guides/damm-v2/program/accounts.mdx
- Meteora implementation: https://github.com/MeteoraAg/damm-v2

Review against PRD.md. This specification establishes required calculation behavior and explicitly gates protocol-specific implementation details; it does not certify production code or an untested pool model. Resolve material conflicts in these two authoritative documents before generating the final build prompt. No new product concepts or scope expansion.
