# Changelog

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
