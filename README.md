# ExitDepth

A displayed token price can value a position at thousands of dollars even when selling that position would return much less. ExitDepth compares a CoinGecko reference valuation with size-specific Jupiter quotes to USDC, shows the underlying market evidence, and lets traders stress-test a verified Solana pool.

It is designed for traders who want to size a potential exit in a long-tail Solana market, where liquidity can be thin and a reference price may be a poor guide to proceeds. The application is read-only and non-custodial. No wallet or transaction is needed.

Built during the December 2026 CoinGecko Long Tail hackathon for the Trading & Financial Markets track.

[Open ExitDepth](https://coingecko-long-tail.vercel.app)

## 60-second judge walkthrough

1. Open ExitDepth, review the agreement, and select **Liquidity simulation**. It loads **2,500,000 LOAD**. Choose **Analyse exit value** to request the custom quote first and then up to three other sizes.
2. Compare the **CoinGecko reference** with Jupiter's estimated **USDC proceeds**. Look for the signed **valuation gap** and **size effect** in the ladder. If a reference expires, choose **Analyse exit value** again.
3. In **What if liquidity drops?**, compare 0% and 50% reserve reductions. The native SOL output uses a verified pool snapshot and integer math. The parity suite recorded **32 live and 16 synthetic comparisons with zero atomic-unit differences** against the pinned Meteora SDK. [Production capture](DEMO-READINESS.md#production-capture--12-december-2026) · [Recorded parity](DEMO-READINESS.md#independent-parity) · [Parity suite](tests/m3-damm.test.ts)
4. Try **Thin pool** for 100,000 GLIDEPUP and compare its indexed reserve composition and unsupported-model state. Try **Deep control** for 100 JUP and check which quote sizes are available at the time.

## Analyse a position

1. **Exit Analysis** uses a verified mint and an input in dollars or tokens. It compares a fixed reference valuation with up to four bounded token-to-USDC quotes. The chart and numerical table preserve missing points and signed value gaps. Start with **Liquidity simulation** to see the quote ladder, market evidence and Stress Lab in a single analysis.
2. **Market Evidence** adds indexed pool composition, sampled token-wide trades, holder concentration and supported liquidity events. Each view shows its scope and freshness or explains why data is unavailable.
3. **Liquidity Stress Lab** models a fixed token amount after a proportional reduction in both tracked reserves of one verified pool. The slider uses local calculations and reports native output. An indexed removal can anchor a new hypothetical against a verified current reserve when it has a compatible quantity inside the reported window.

### How CoinGecko API is used

Search uses `GET /onchain/search/pools` scoped to Solana. `GET /onchain/networks/solana/tokens/{mint}` supplies reference pricing and top pools. `GET /onchain/networks/solana/pools/{pool}` supplies the selected pool's indexed reserve composition, oriented by mint. Token `/trades/range` and `/top_holders` add a bounded one-hour trade sample and the top 20 reported holders. Pool `/liquidity_events` supplies bounded indexed LP observations for supported venues. Holder concentration uses the provider-reported denominator. Indexed reserves describe the selected venue. [Powered by CoinGecko API](https://www.coingecko.com/en/api/) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com/)

### How Solana is used

`getAccountInfo` reads mint state and discovers pool account references. `getMultipleAccounts` checks mint, pool, vault and clock state in a confirmed batch for the verified Stress Lab. `getEpochSchedule` and the bounded `getEpochInfo` fallback help resolve supported Token-2022 fee schedules at an observed slot. Supply and vault balances use exact atomic units. The selected vault's verified balance and its same-slot mint supply can support an upper-bound warning. [Solana RPC](https://solana.com/docs/rpc)

### Jupiter and Meteora

Jupiter provides read-only ExactIn estimates to canonical Solana USDC. The same policy excludes JupiterZ RFQ from each ladder point because taker-free RFQ can arrive without a verifiable expiry. The comparison assumes nominal 1 USDC = $1 and freezes the reference valuation for each cohort. The **valuation gap** is the signed difference from that reference. **Size effect** compares USDC per token against the smallest comparable quote. Provider-reported **price impact** is shown separately when supplied. Actual fills can differ. An estimated **10% crossing** interpolates within a fresh, compatible sampled bracket.

The Stress Lab uses a pinned, independently checked Meteora DAMM v2 compounding model for supported A→B pools with a terminal linear time fee schedule. It reports hypothetical native output separately from the routed USDC quote. Unsupported, stale or unverified pool state suppresses the model. [Jupiter order](https://developers.jup.ag/docs/api-reference/swap/order) · [Pinned Meteora program](https://github.com/MeteoraAg/damm-v2/tree/ca5cc75a691520751e0942808a2ec02602ce5380)

## Screenshots

This LOAD ladder was captured on public Production at 12:42 UTC on 12 December 2026. The other views show the initial screen and labelled synthetic analysis fixtures.

![Recorded Production ladder for 2,500,000 LOAD showing four quotes and a verified pool leg](docs/screenshots/live-load-2026-12-12.png)

![ExitDepth first visit with token search and four presets](docs/screenshots/first-visit.png)

![ExitDepth desktop analysis with a synthetic numerical exit ladder](docs/screenshots/desktop.png)

![ExitDepth mobile analysis with the same labeled synthetic fixture](docs/screenshots/mobile.png)

## Run locally

1. Use Node.js 24.x and npm 11.19.0. Run `npm ci` from the repository root.
2. Copy the [empty environment template](.env.example) to `.env.local` for live use. Supply the credentials below. The app keeps them on the server.
3. Run `npm run dev` and open `http://localhost:3000`.

| Variable | Purpose |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko Pro API key with the relevant endpoint entitlements |
| `JUPITER_API_KEY` | Jupiter read-only quote API key |
| `SOLANA_RPC_URL` | Optional approved HTTPS Solana mainnet RPC endpoint. The public cluster endpoint is the default. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash REST credentials for shared limits, cached observations and coalescing |
| `RATE_LIMIT_SALT` | Required for the public agreement and salted Vercel client buckets. Optional on local loopback with the agreement disabled. |
| `EXITDEPTH_AGREEMENT_VERSION` | Optional local or Preview override to exercise the agreement. Set a test version and a private `RATE_LIMIT_SALT` together. |

Live local requests use the same Upstash coordinator as deployment. Missing Redis credentials make provider endpoints fail closed. For a credential-free run, use the mocked browser suite below. It exercises the built app using labelled synthetic observations and covers agreement navigation on a separate loopback port.

## Verify

Install Chromium once with `npx playwright install chromium`, then run these commands sequentially on a low-memory machine:

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e -- --workers=1
```

Mocked regressions and the synthetic SDK cases require no live credentials. The pinned SDK runs only in tests. The opt-in `EXITDEPTH_LIVE_DAMM=1` test makes three read-only RPC calls and expects the local environment file. [Recorded demo and reproducible parity cases](DEMO-READINESS.md)

## Data access and expiry

The competition’s complimentary CoinGecko Analyst access ends 31 December 2026. CoinGecko’s Demo documentation lists basic on-chain search, token details and pool details. The app currently uses the approved Pro API host. A Demo key uses a different host and header, and is a separate configuration change. Bounded historical trades, top holders and liquidity events depend on the applicable provider entitlement.

If CoinGecko access is unavailable, examples still allow token-quantity quotes when Solana and Jupiter are reachable. Reference USD, valuation gaps, and dependent indexed evidence show an unavailable state. The app only enables simulations on independently verified pool data for a confirmed indexed pair. Quote and evidence timestamps preserve original retrieval dates. The solver cannot guarantee routed liquidity or actual proceeds.

Quotes stay current for up to 30 seconds or until an earlier provider expiry. Market and model snapshots expire within 30 seconds. Trades expire at 60 seconds and cover a bounded one-hour sample. Holders expire at 120 seconds and use the returned top 20. Indexed liquidity events expire within 30 seconds and show the bounded 24-hour sample. Empty or incomplete observations do not prove there was no activity.

[CoinGecko Demo endpoints](https://docs.coingecko.com/demo/reference/endpoint-overview) · [CoinGecko access terms](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/) · [Jupiter order](https://developers.jup.ag/docs/api-reference/swap/order)

## Project references

[Product requirements](PRD.md) · [Calculations](CALCULATIONS.md) · [Architecture](ARCHITECTURE.md) · [Plan](PLAN.md) · [Contributor instructions](AGENTS.md) · [Demo methodology and recorded examples](DEMO-READINESS.md)
