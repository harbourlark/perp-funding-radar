# Changelog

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
