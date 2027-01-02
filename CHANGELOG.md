# Changelog

## Unreleased

- Added historical funding stability analysis across all 10 exchanges, including daily variability, sign changes, streaks and pairwise differences (`--stability`, `fetchFundingStability()`).

- Added live and historical funding estimates for long and short positions across all 10 exchanges, with comparisons between exchanges and JSON or CSV export (`--position`, `--positions`, `fetchFundingPositions()`).

- Added offline analysis of NDJSON funding recordings with time-weighted statistics, gap detection, spread summaries and JSON or CSV export (`--analyse-recording`, `analyseFundingRecordings()`).

- Added a web dashboard, read-only HTTP API and Server-Sent Events for live funding, spot-perp basis, recent polls and settled history (`--serve`, `createFundingServer()`).

- Added funding threshold, cross-exchange spread and sign reversal alerts with persistent state and NDJSON recordings.

- Added historical funding rates across all 10 exchanges (`--history`, `--days`, `--start`, `--end`, `fetchFundingHistory()`), with automatic pagination, cumulative and daily UTC summaries, incomplete-data warnings, and JSON or CSV export.

- Funding intervals are now read per contract on Binance USD-M, Bybit linear, OKX swap, Bitget USDT-M, Gate.io, and HTX linear swap, instead of assuming 8h. Many contracts on those venues settle every 4h or 1h, so their 8h rate and APR were previously understated or overstated.
- Symbol normalisation: contract names (`BTCUSDT`, `BTC-USDT-SWAP`, `BTC_USDT`, `XBTUSDTM`, `PF_XBTUSD`), `XBT`, and comma-separated lists (`BTC,ETH`) now resolve to the base asset.
- Hyperliquid coin names are resolved through the SDK `nameToCoin()`; `1000PEPE` maps to `kPEPE`, HIP-3 markets such as `xyz:TSLA` are read from their DEX, and delisted markets are skipped.
- OKX funding is read for all swaps in one request, so a venue-wide failure is reported instead of silently returning no rows. KuCoin reports a venue error when every request fails for reasons other than an unknown contract.
- Venue errors that are plain response objects now show the exchange message instead of `[object Object]`.
- The extra OKX, KuCoin and HTX price lookups are bounded by the request timeout.
- Coinbase `1000PEPE` and `1000SHIB` perpetual-style contracts quote 1000 tokens; their prices are now scaled to one token.
- Small unit prices (PEPE, SHIB) are printed with enough decimals instead of `0.0000`, and table columns widen for long symbols and prices.
- The table notes requested symbols that no venue returned.
- Removed `as unknown as` casts for Coinbase products and KuCoin spot tickers.
- README: exchange interval sources, symbols, example output from public mainnet endpoints, output field reference, exit codes, and more troubleshooting. llms.txt: fixed the quick start, which used a non-existent `--coins` flag.

## 0.2.0 (2026-12-21)

- Added `--basis`: spot-perp basis per exchange, comparing the perpetual price with the same exchange's spot price, in bps and simple annualised percent, as a terminal table or JSON `basis` rows. Works with `--watch` and `--json`.
- Added `fundingRate8h` to every snapshot and an `8H RATE` table column, so 1h, 4h and 8h funding intervals can be compared on one scale alongside APR.
- Fixed Coinbase: perpetual-style futures are now returned (they are listed with `contract_expiry_type` EXPIRING and funding on `future_product_details`), so Coinbase appears again in funding and basis output.
- Filled missing perpetual prices for OKX, KuCoin and HTX from their perpetual tickers so basis covers all 10 exchanges.
- Added spot price fetchers for all 10 exchanges through the Siebly SDKs (`src/spot.ts`) and basis logic (`src/basis.ts`).
- Added unit tests (`npm test`) and extended the live smoke suite to 10 checks.

## 0.1.1 (2026-12-20)

- Run CLI entry point only when executed directly (`realpathSync` check, safe for `npx` and symlinked global installs).
- Deduplicate symbols and exchanges in both `fetchFundingRadar` and CLI argument parsing.
- Add `--version` / `-v`, `--timeout <ms>`, and space-separated option parsing (`--exchanges`, `--watch`, `--timeout`).
- Reject unknown flags and unknown exchange IDs with exit code `2` instead of silently ignoring them.
- Replace overlapping `setInterval` in `--watch` mode with a serial timeout loop and clean `SIGINT` / `SIGTERM` exit handling.
- Add `examples/smoke-radar.mjs` (`npm run smoke`) for live mainnet verification with zero API keys.
- Expand `README.md` with architecture diagram, 10-exchange SDK matrix, `jq` recipes, and troubleshooting; add `SECURITY.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.

## 0.1.0 (2026-12-20)

- Initial release comparing perpetual futures funding rates and annualised APR across 10 crypto exchanges.
