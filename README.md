# perp-funding-radar

[![npm version](https://img.shields.io/npm/v/perp-funding-radar)](https://www.npmjs.com/package/perp-funding-radar)
[![CI](https://github.com/harbourlark/perp-funding-radar/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/perp-funding-radar/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A zero-config TypeScript CLI and library for comparing live perpetual futures funding rates, annualised APR, cross-exchange spreads, and spot-perp basis across Hyperliquid and 9 major crypto exchanges in parallel.

No API keys are required. All requests use public market data endpoints through the typed [Siebly](https://siebly.io) crypto exchange SDKs.

## Architecture

```text
  perp-funding-radar BTC ETH SOL [--exchanges=...] [--json] [--watch=30]
                                |
                                v
               fetchFundingRadar() (Promise.allSettled + timeout)
       +------------+-----------+-----------+------------+-----------+
       |            |           |           |            |           |
  Hyperliquid    Binance      Bybit        OKX        Bitget     (+ Gate.io,
  (1h rate)     (8h rate)   (8h rate)   (8h rate)   (8h rate)     KuCoin,
       |            |           |           |            |        Kraken 1h,
       +------------+-----------+-----------+------------+        HTX 8h,
                                |                                 Coinbase 1h)
                                v
         Normalise funding interval -> annualised APR (%) + cross-exchange spreads
                                |
                   +------------+------------+
                   |                         |
            Terminal table            JSON (--json) / TS API
```

## Supported exchanges (all 10 active Siebly SDKs)

| Exchange ID | Venue | Contract format | Interval | Siebly TypeScript SDK |
| --- | --- | --- | --- | --- |
| `hyperliquid` | Hyperliquid Perps | `BTC` | 1h | [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) |
| `binance` | Binance USD-M | `BTCUSDT` | 8h | [`binance`](https://github.com/sieblyio/binance) |
| `bybit` | Bybit Linear | `BTCUSDT` | 8h | [`bybit-api`](https://github.com/sieblyio/bybit-api) |
| `okx` | OKX Swap | `BTC-USDT-SWAP` | 8h | [`okx-api`](https://github.com/sieblyio/okx-api) |
| `bitget` | Bitget USDT-M | `BTCUSDT` | 8h | [`bitget-api`](https://github.com/sieblyio/bitget-api) |
| `gateio` | Gate.io USDT | `BTC_USDT` | 8h | [`gateio-api`](https://github.com/sieblyio/gateio-api) |
| `kucoin` | KuCoin Futures | `XBTUSDTM` | 8h (dynamic) | [`kucoin-api`](https://github.com/sieblyio/kucoin-api) |
| `kraken` | Kraken Futures | `PF_XBTUSD` | 1h | [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api) |
| `htx` | HTX Linear Swap | `BTC-USDT` | 8h | [`@siebly/htx-api`](https://github.com/sieblyio/htx-api) |
| `coinbase` | Coinbase perpetual-style futures | `BIP-20DEC30-CDE` | 1h | [`coinbase-api`](https://github.com/sieblyio/coinbase-api) |

## Install

Run directly with `npx`:

```bash
npx perp-funding-radar BTC ETH SOL
```

Install globally for the `perp-funding-radar` command:

```bash
npm install -g perp-funding-radar
perp-funding-radar --help
```

Or install as a library in a TypeScript / Node.js project:

```bash
npm install perp-funding-radar
```

## Quick start from source

```bash
git clone https://github.com/harbourlark/perp-funding-radar.git
cd perp-funding-radar
npm install
npm run build
node dist/cli.js BTC ETH SOL
```

Run the live mainnet smoke suite (zero API keys required):

```bash
npm run smoke
```

## CLI options

| Option | Description | Default |
| --- | --- | --- |
| `[SYMBOLS...]` | Base asset symbols to query (case-insensitive, deduplicated) | `BTC ETH SOL` |
| `--exchanges <list>` | Comma-separated exchange IDs (`--exchanges=a,b` also supported) | All 10 exchanges |
| `--json` | Print raw JSON output for scripts, pipelines, or AI agents | `false` |
| `--basis` | Also fetch spot prices and show spot-perp basis per exchange (bps and simple annualised) | `false` |
| `--watch <seconds>` | Refresh continuously every N seconds (minimum `5`) | Off |
| `--timeout <ms>` | Per-exchange request timeout in milliseconds (minimum `500`) | `12000` |
| `-v, --version` | Print the package version | - |
| `-h, --help` | Show help text | - |

### CLI and `jq` recipes

```bash
# Compare BTC and ETH across Hyperliquid, Binance, Bybit, and OKX
perp-funding-radar BTC ETH --exchanges=hyperliquid,binance,okx,bybit

# Print only cross-exchange spreads sorted highest first with jq
perp-funding-radar BTC ETH SOL --json | jq '.spreads | sort_by(-.aprSpreadPct)[] | {symbol, spread: (.aprSpreadPct | round), high: .highest.exchange, low: .lowest.exchange}'

# Extract Hyperliquid vs Binance funding snapshots as compact JSON
perp-funding-radar BTC ETH --exchanges=hyperliquid,binance --json | jq '.snapshots[] | {symbol, exchange, apr: .annualisedAprPct, mark: .markPrice}'

# Spot-perp basis table, refreshed every 30 seconds
perp-funding-radar BTC ETH --basis --watch 30

# Basis rows as JSON
perp-funding-radar BTC --basis --json | jq '.basis'

# Continuous terminal watch every 30 seconds
perp-funding-radar BTC ETH SOL --watch 30
```

## Spot-perp basis (`--basis`)

`--basis` adds a second table that compares each exchange's perpetual price with its own spot price for the same base asset:

- `basisBps = (perpPrice - spotPrice) / spotPrice * 10000`. A positive value means the perpetual trades above spot on that venue.
- `basisAnnualisedPct = basisBps / 10000 * 365 * 100`, a simple annualisation for comparing magnitudes. It ignores compounding, fees, borrow costs and time to any settlement, and it is not a forecast or a return estimate.

Price sources:

- Perpetual price: the venue mark price. OKX, KuCoin and HTX funding endpoints do not return a mark price, so the latest perpetual trade price is used instead. If only an index price is available, the row records `perpPriceSource: "index"`.
- Spot price: the latest spot trade price on the same exchange. Quote currency is USDT on Binance, Bybit, OKX, Bitget, Gate.io, KuCoin and HTX, USD on Coinbase and Kraken, and USDC on Hyperliquid spot (BTC, ETH and SOL trade there as the UBTC, UETH and USOL unit tokens). Small differences between USD, USDT and USDC quotes are part of the basis figure.

With `--json`, the output keeps the funding fields and adds `basis` rows. With `--watch`, both tables refresh together.

## Funding interval normalisation

Every snapshot reports the raw interval rate (`fundingRate`), the settlement interval (`intervalHours`), the same rate rescaled to 8 hours (`fundingRate8h`) and the annualised percentage (`annualisedAprPct`):

- `fundingRate8h = fundingRate * (8 / intervalHours)`
- `annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100`

This puts 1 hour venues (Hyperliquid, Kraken, Coinbase) and 8 hour venues on one scale. Cross-exchange APR spreads compare the highest and lowest annualised rate for each symbol.

## Programmatic TypeScript API

```ts
import { fetchFundingRadar, ALL_EXCHANGES } from "perp-funding-radar";
import type { RadarResult, FundingSnapshot, SymbolSpread } from "perp-funding-radar";

const result: RadarResult = await fetchFundingRadar({
  symbols: ["BTC", "ETH", "SOL"],
  exchanges: ["hyperliquid", "binance", "bybit", "okx"],
  timeoutMs: 10_000,
});

for (const spread of result.spreads) {
  console.log(
    `${spread.symbol}: ${spread.aprSpreadPct.toFixed(2)}% APR spread (${spread.highest.exchange} vs ${spread.lowest.exchange})`
  );
}
```

Exported symbols:
- `fetchFundingRadar(options?: RadarOptions): Promise<RadarResult>`
- `ALL_EXCHANGES`: readonly array of all 10 supported `ExchangeId` values
- `EXCHANGE_FETCHERS`: per-exchange fetcher map if you want to invoke a single venue directly
- `DEFAULT_SYMBOLS`: `["BTC", "ETH", "SOL"]`
- `fetchBasis(options?: RadarOptions)`: funding result plus `basis` rows (same data as `--basis`)
- `computeBasis(snapshots, spots)`: pure basis calculation
- `toRate8h(rate, intervalHours)`: rescale an interval funding rate to 8 hours
- `SPOT_FETCHERS`: per-exchange spot price fetchers
- Types: `ExchangeId`, `FundingSnapshot`, `SymbolSpread`, `ExchangeError`, `RadarOptions`, `RadarResult`, `BasisRow`, `BasisResult`, `SpotPrice`

## Rate normalisation

See also [Funding interval normalisation](#funding-interval-normalisation) for the 8 hour rescaled rate.

Funding settlement intervals differ by venue (for example, 1h on Hyperliquid, Kraken Futures, and Coinbase Perpetuals versus 8h on most centralised perpetual venues). Every snapshot normalises the periodic rate to an annualised percentage for side-by-side comparison:

```text
annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100
```

## Security and API keys

`perp-funding-radar` reads public market data only and never asks for API keys, private keys, or wallet credentials.

If you extend this project to read private positions or place orders through any of the Siebly SDKs:
- Apply strict IP whitelists to every exchange API key.
- Grant only the minimum permissions needed for the task (for example, read-only or trading without withdrawals).
- On Hyperliquid, use a dedicated API/agent wallet with no withdrawal rights rather than your master wallet key.

## Troubleshooting

- **A venue returns 0 rows or appears under `Skipped / unavailable venues`**: Some exchanges geo-restrict perpetual futures endpoints by IP region (for example, Coinbase perpetuals are only returned in eligible jurisdictions). Other exchanges still complete normally because every venue is isolated via `Promise.allSettled`.
- **Slow networks or timeouts**: Raise the per-exchange timeout with `--timeout 20000` (or `timeoutMs: 20_000` in TypeScript).
- **Invalid flag or exchange typo**: The CLI exits with status code `2` and prints the available exchange IDs so scripts fail fast instead of silently dropping a venue.

## Siebly ecosystem and related tools

Built with the typed TypeScript crypto exchange SDKs from [Siebly](https://siebly.com) ([siebly.io](https://siebly.io)):

- [Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)
- Video walkthrough: [Hyperliquid Funding Rate Bot in TypeScript: SDK Tutorial](https://youtu.be/4jxw8wyjiEI)
- Full multi-exchange SDK documentation: [docs.siebly.com](https://docs.siebly.com/)
- Related open-source tools built on Siebly SDKs:
  - [`hyperliquid-api-mcp`](https://github.com/harbourlark/hyperliquid-api-mcp) (MCP server for Hyperliquid)
  - [`crypto-exchange-mcp-server`](https://github.com/harbourlark/crypto-exchange-mcp-server) (10-exchange MCP server)
  - [`hyperliquid-ws-stream`](https://github.com/harbourlark/hyperliquid-ws-stream) (live Hyperliquid WebSocket CLI & NDJSON streamer)
  - [`hyperliquid-live-chart`](https://github.com/harbourlark/hyperliquid-live-chart) (real-time Lightweight Charts v5 candlestick & L2 order book app)
  - [`hyperliquid-cli`](https://github.com/harbourlark/hyperliquid-cli) (Hyperliquid terminal CLI)
  - [`tradingview-hyperliquid-webhook`](https://github.com/harbourlark/tradingview-hyperliquid-webhook) (TradingView alert webhook to Hyperliquid)

## Licence

MIT
