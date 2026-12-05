# ExitDepth demonstration readiness

These are recorded verification observations. Quotes and verified models expire on the live application. The examples below use public market identifiers and derived measurements. Raw provider responses are excluded.

## Verified Stress Lab example

Select **Liquidity simulation** for LOAD on Meteora DAMM v2. The fixed position is 2,500,000 LOAD (`2500000000000` atomic units at six decimals). It was about 4.22% of the tracked input reserve and below the verified supply outside the selected vault. This bound describes the selected vault only. It is neither circulating supply nor evidence of ownership.

| Recorded field | Value |
|---|---|
| Solana snapshot | 4 December 2026, 22:29:33 UTC (23:29:33 WAT) |
| LOAD mint | `8sWe4GzK1YqG3vyzKHf8ZyB1WB5asofw2o6TqgFePtPo` |
| Meteora pool | `DCyrA6dumbKmSZk77cWv1wfZfjtBDYQjLjoHwvBxK3U1` |
| Confirmed slot | `477541833` |
| Tracked input / output reserves | `59230224447492` LOAD atomic / `472580134527` lamports |
| Mint supply / supply outside selected vault | `968666381707193` / `909436157259701` atomic |
| Static output fee | `15000000 / 1000000000` |
| Reference valuation | About $1,208.72, using CoinGecko’s recorded 22:30 UTC reference price |

| Hypothetical reserve reduction | Modeled proceeds |
|---:|---:|
| 0% | 18.851844322 SOL |
| 10% | 18.767393553 SOL |
| 25% | 18.600741750 SOL |
| 50% | 18.118083678 SOL |

The scenario fixes the sell quantity and scales both reserves, with atomic flooring. The results describe a single pool in native SOL. The route headline quotes USDC from Jupiter and uses a different execution model.

### Independent parity

The pinned protocol source revision is `ca5cc75a691520751e0942808a2ec02602ce5380`. The development-only Meteora SDK `1.5.1` and application decoder agreed on 32 live comparisons across two coherent batches. The app also matched 16 synthetic cases for a nonzero period linear scheduler at its terminal rate.

| Pool | Confirmed slot | Input atomic | Shock | SDK / app expected net |
|---|---:|---:|---:|---:|
| LOAD/SOL | `477541833` | `59230224447` | 2500 bps | `464871603` / `464871603` lamports |
| BTV/SOL `BYTDqF6kjSMsCCpq2WyQwKQW1fvGyWaddDZqap3LWUy7` | `477541832` | `160653887097299` | 2500 bps | `2520490` / `2520490` lamports |

Both differences were zero atomic units. [Pinned program](https://github.com/MeteoraAg/damm-v2/tree/ca5cc75a691520751e0942808a2ec02602ce5380)

## Recorded route comparison

The protected Preview returned these independent samples on 5 December 2026. Reference and quote times differ slightly, and the valuation gaps assume nominal USDC/USD parity.

| Example | Verified mint and selected pool | Slot and time | Position / quote | Observation |
|---|---|---|---|---|
| Deep control via exact search | JUP `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`, pool `C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg` | `477605885`, 02:18:15 UTC | 100 JUP, $18.37431038 reference, 18.863017 USDC quote | Signed gap about −2.66%. Indexed output-side reserves about $646,981. |
| Thin and unsupported model | GLIDEPUP `4SiCx7VTb3iJfErGEXyAK4XKYUpntxWYoxks7NDHpump`, PumpSwap pool `2VXrHBZjLpf7PoLaLi6h8xJiExRid4nVLAWLHhHMGxRj` | `477605857`, 02:18:13 UTC | 100,000 GLIDEPUP, $0.1269046833 reference, 0.107524 USDC quote | Signed gap about 15.27%. Indexed output-side reserves about $55.40. Verified simulation is unavailable for this protocol. |
| LOAD quote and evidence | Same LOAD mint and pool as above | Model slot `477604391`, 02:12:55 UTC | 2,500,000 LOAD, $1,057.11 reference, 1,000.304731 USDC quote | 4/4 available quotes, 5.37% position gap, one retained indexed trade and 20 holder rows with one verified vault match. The later retest quote was 996.701645 USDC. |

The WETH preset returned an unavailable quote with unverified expiry in this run. Use exact JUP lookup for the recorded deep comparison if WETH still lacks a usable quote. The native SOL sample was rejected by the existing mint-supply gate. The deep and thin quotes have distinct positions and routes. Their gaps describe the recorded samples.

## Recording sequence

1. Start at the protected Preview landing page in an authenticated browser. Set desktop zoom to 100%, use a viewport at least 1280 px wide, and keep the captured URL free of bearer credentials.
2. Search the exact JUP mint, select its identity and enter 100 tokens. Explain the reference value and the routed proceeds. Switch to **Thin pool**, enter 100,000 tokens, and show indexed reserve asymmetry and the returned quote or its unavailable state. Keep the actual coverage text visible.
3. Select **Liquidity simulation**, run the quote ladder once, and show the independently retrieved CoinGecko Market activity panel. Show the SOL result at 0%, 25%, and 50%. Use visible snapshot times. Refresh explicitly before a take if the model aged out.
4. Only show an event-anchored example if CoinGecko returns a compatible in-window removal. In the M4 candidate sample, BTV returned two older rows and LOAD returned 60 rows across three pages with a remaining cursor and no in-window rows. The synthetic regression exercises a compatible removal and today’s reserve denominator.
5. Use **Thin pool** to demonstrate unsupported-model behavior if useful. The model remains unavailable for GLIDEPUP’s PumpSwap pool while eligible market observations continue.

[Preview verification in PLAN](PLAN.md) · [App preset and quote flow](src/components/exit-depth.tsx) · [Stress UI](src/components/market-evidence.tsx) · [Independent parity suite](tests/m3-damm.test.ts)
