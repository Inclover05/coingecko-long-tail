# ExitDepth

ExitDepth compares an indicative Solana token position value with a current Jupiter quote to USDC. CoinGecko pool composition and sampled activity provide context. For verified Meteora DAMM v2 pools, the Stress Lab estimates single-pool native output after a hypothetical proportional reserve reduction.

The application is read-only. No wallet or transaction is needed.

## Run locally

1. Use Node.js 24.x and npm 11.19.0. Run `npm ci` from the repository root.
2. Copy `.env.example` to `.env.local` for live use. Supply the credentials below. The app keeps them on the server.
3. Run `npm run dev` and open `http://localhost:3000`.

| Variable | Purpose |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko Pro API key with the relevant endpoint entitlements |
| `JUPITER_API_KEY` | Jupiter read-only quote API key |
| `SOLANA_RPC_URL` | Optional approved HTTPS Solana mainnet RPC endpoint. The public cluster endpoint is the default. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash REST credentials for shared limits, cached observations and coalescing |
| `RATE_LIMIT_SALT` | Private random value used to hash trusted platform client addresses |

## Verify

`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npm run test:e2e -- --workers=1` run sequentially on a low-memory machine. Install Chromium once with `npx playwright install chromium`. Mocked regression and SDK calculations require no live credentials. The pinned SDK runs only in tests. The opt-in `EXITDEPTH_LIVE_DAMM=1` test makes three read-only RPC calls and expects the local environment file.

## Data access and expiry

The competition’s complimentary CoinGecko Analyst access ends 31 December 2026. CoinGecko’s Demo documentation lists basic on-chain search, token details and pool details. The app currently uses the approved Pro API host. A Demo key uses a different host and header, and is a separate configuration change. Bounded historical trades, top holders and liquidity events depend on the applicable provider entitlement.

If CoinGecko access is unavailable, examples still allow token-quantity quotes when Solana and Jupiter are reachable. Reference USD, valuation gaps, and dependent indexed evidence show an unavailable state. The app only enables simulations on independently verified pool data for a confirmed indexed pair. Quote and evidence timestamps preserve original retrieval dates. The solver cannot guarantee routed liquidity or actual proceeds.

[CoinGecko Demo endpoints](https://docs.coingecko.com/demo/reference/endpoint-overview) · [CoinGecko access terms](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/) · [Jupiter order](https://developers.jup.ag/docs/api-reference/swap/order)

## Project references

[Product requirements](PRD.md) · [Calculations](CALCULATIONS.md) · [Architecture](ARCHITECTURE.md) · [Plan](PLAN.md) · [Contributor instructions](AGENTS.md)
