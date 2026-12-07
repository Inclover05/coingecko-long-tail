# ExitDepth

A displayed token price can value a position at thousands of dollars even when selling that position would return much less. ExitDepth compares a CoinGecko reference valuation with size-specific Jupiter quotes to USDC, shows the underlying market evidence, and lets traders stress-test a verified Solana pool.

It is designed for traders who want to size a potential exit in a long-tail Solana market, where liquidity can be thin and a reference price may be a poor guide to proceeds. The application is read-only and non-custodial. No wallet or transaction is needed.

Built during the December 2026 CoinGecko Long Tail hackathon for the Trading & Financial Markets track.

[ExitDepth release candidate](https://coingecko-long-tail.vercel.app) · Vercel sign-in required during release review.

## Analyse a position

1. **Exit Analysis** uses a verified mint and an input in dollars or tokens. It compares a fixed reference valuation with up to four bounded token-to-USDC quotes. The chart and numerical table preserve missing points and signed value gaps. Start with **Liquidity simulation** to see the quote ladder, market evidence and Stress Lab in a single analysis.
2. **Market Evidence** adds indexed pool composition, sampled token-wide trades, holder concentration and supported liquidity events. Each view shows its scope and freshness or explains why data is unavailable.
3. **Liquidity Stress Lab** models a fixed token amount after a proportional reduction in both tracked reserves of one verified pool. The slider uses local calculations and reports native output. An indexed removal can anchor a new hypothetical against a verified current reserve when it has a compatible quantity inside the reported window.

### CoinGecko integration

CoinGecko drives token and pool discovery, USD reference valuation, pool reserve composition and indexed trade, holder and liquidity observations. Pool sides are matched by mint. Trade pages are bounded and deduplicated, and holder percentages retain the provider's supply denominator. Indexed observations do not establish an executable amount or an actual vault balance. [Powered by CoinGecko API](https://www.coingecko.com/en/api/) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com/)

### Solana integration

Read-only Solana RPC verifies mint identity, decimals and supply, and detects supported Token-2022 fee information. One confirmed batch supplies the pool, mint and vault account state used by the verified Stress Lab. The UI distinguishes those specific checks from CoinGecko's indexed observations. [Solana RPC](https://solana.com/docs/rpc)

### Jupiter and Meteora

Jupiter provides read-only ExactIn estimates to canonical Solana USDC. The comparison assumes nominal 1 USDC = $1 and freezes the reference valuation for each cohort. The gap includes differences between the indexed reference and routed quote, so it does not isolate slippage.

The Stress Lab uses a pinned, independently checked Meteora DAMM v2 compounding model for supported A→B pools with a terminal linear time fee schedule. It reports hypothetical native output separately from the routed USDC quote. Unsupported, stale or unverified pool state suppresses the model. [Jupiter order](https://developers.jup.ag/docs/api-reference/swap/order) · [Pinned Meteora program](https://github.com/MeteoraAg/damm-v2/tree/ca5cc75a691520751e0942808a2ec02602ce5380)

## Screenshots

The analysis screenshots use labeled synthetic fixtures for reproducible layout checks.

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
| `RATE_LIMIT_SALT` | Private random value used to hash trusted platform client addresses |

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
