# ExitDepth demonstration readiness

These are recorded verification observations. Quotes and verified models expire on the live application. The examples below use public market identifiers and derived measurements. Raw provider responses are excluded.

## Production capture — 12 December 2026

Public ExitDepth returned four usable Metis estimates for LOAD at 12:42 UTC. CoinGecko reference pricing was retrieved at 12:42:18.517 UTC. The four quote retrievals spanned 4.007 seconds. The full-precision amounts were used to calculate the signed gap at nominal USDC/USD parity.

| LOAD ladder | CoinGecko reference USD | Jupiter estimate USDC | Valuation gap |
|---|---:|---:|---:|
| Small preset | ≈250 | 242.966577 | 2.813369% |
| Mid preset | ≈1,000 | 946.596360 | 5.340364% |
| 2,500,000 LOAD | 1,186.00607025 | 1,115.449435 | 5.949096% |
| Large preset | ≈5,000 | 4,156.675323 | 16.866494% |

The app identified Jupiter route leg 1 as a match to the verified Meteora pool. At confirmed slot `480609190`, the same user position had a modeled output of **19.322818040 SOL** at baseline, **19.063080191 SOL** at 25% reserve reduction, and **18.564004480 SOL** at 50%. The model was retrieved at 12:42:19.126 UTC. [LOAD quote capture](docs/screenshots/live-load-2026-12-12.png) · [Stress Lab capture](docs/screenshots/live-stress-2026-12-12.png) · [Solana pool account](https://explorer.solana.com/address/DCyrA6dumbKmSZk77cWv1wfZfjtBDYQjLjoHwvBxK3U1)

The GLIDEPUP contrast uses a separate 12:42 UTC capture. The 100,000-token position returned an estimated **0.110311 USDC** against a pool with **$55.31 of indexed output-side reserves**. The USD reference was unavailable. The selected PumpSwap pool showed the unsupported-model state. [Indexed pool](https://www.geckoterminal.com/solana/pools/2VXrHBZjLpf7PoLaLi6h8xJiExRid4nVLAWLHhHMGxRj)

The JUP search ranked the exact JUP symbol first. At 12:43 UTC the 100 JUP custom position had a **$19.49374101** reference and a **19.245939 USDC** estimate, a **1.271188%** recorded valuation gap. All four sizes returned usable Metis quotes.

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

The older WETH preset returned an unavailable quote with unverified expiry in this run. The release candidate uses JUP for its deep control. The native SOL sample was rejected by the existing mint-supply gate. The deep and thin quotes have distinct positions and routes. Their gaps describe the recorded samples.

## Recording sequence

1. In the first minute, show the problem, the LOAD walkthrough, one verified numerical comparison and the Stress Lab. Start at the [public landing page](https://coingecko-long-tail.vercel.app), review and accept the agreement, then select **Liquidity simulation** and **Analyse exit value** for 2,500,000 LOAD. Use at least 1280 px width at 100% zoom.
2. Capture the whole ladder while the comparison is current. Identify the reference valuation, estimated USDC proceeds, and signed valuation gap on one row. Use the largest usable row to illustrate the size effect when supported by the capture. Independently check `100 × (reference USD − quoted USDC) / reference USD` using the displayed timestamps and full-precision values. Treat the review's $24,999.99 and 12,969.910678 USDC example as an unverified historical observation until a fresh capture supports the numbers used in the video.
3. Show native SOL outputs at 0%, 25%, and 50% on one current model with a visible slot. The precise proof claim is **32 recorded live and 16 synthetic comparisons with zero atomic-unit differences against Meteora SDK 1.5.1**. Use the [LOAD pool account](https://explorer.solana.com/address/DCyrA6dumbKmSZk77cWv1wfZfjtBDYQjLjoHwvBxK3U1) for the on-chain reference. Mention a verified route leg only when ExitDepth identifies one in that capture.
4. For contrast, show the indexed output-side reserves and unsupported simulation for **Thin pool** on GLIDEPUP. **Deep control** starts with 100 JUP. The ladder applies the same JupiterZ RFQ exclusion to every point. Use the visible statuses for unavailable routes and incomplete observations.
5. Use an event anchor only when a compatible removal appears within the indexed window. An incomplete or empty sample leaves activity outside the sample unknown. Keep the public video within three minutes.

[Preview verification in PLAN](PLAN.md) · [App preset and quote flow](src/components/exit-depth.tsx) · [Stress UI](src/components/market-evidence.tsx) · [Independent parity suite](tests/m3-damm.test.ts)
