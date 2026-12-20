# perp-funding-radar

A lightweight TypeScript CLI and library for comparing live perpetual futures funding rates, annualised carry (APR), and cross-exchange spreads across 10 crypto exchanges in parallel.

No API keys are required. All requests use public market data endpoints.

## Supported exchanges

- Hyperliquid (`@siebly/hyperliquid-api`)
- Binance USD-M (`binance`)
- Bybit Linear (`bybit-api`)
- OKX Swap (`okx-api`)
- Bitget USDT-M (`bitget-api`)
- Gate.io USDT (`gateio-api`)
- KuCoin Futures (`kucoin-api`)
- Kraken Futures (`@siebly/kraken-api`)
- HTX Linear Swap (`@siebly/htx-api`)
- Coinbase Perpetuals (`coinbase-api`)

## Install from npm

Run it straight away with `npx`:

```bash
npx perp-funding-radar --help
```

Or install it globally to get the `perp-funding-radar` command:

```bash
npm install -g perp-funding-radar
perp-funding-radar --help
```

Use it as a library in your own project:

```bash
npm install perp-funding-radar
```

## Quick start

```bash
git clone https://github.com/harbourlark/perp-funding-radar.git
cd perp-funding-radar
npm install
npm run build
node dist/cli.js BTC ETH SOL
```

Or run directly with `tsx`:

```bash
npm start -- BTC ETH SOL
```

## CLI options

```text
perp-funding-radar [SYMBOLS...] [OPTIONS]

Options:
  --exchanges=list   Comma-separated exchanges (default: all 10)
                     Available: hyperliquid, binance, bybit, okx, bitget,
                     gateio, kucoin, kraken, htx, coinbase
  --json             Print JSON output for scripts, pipelines, or agents
  --watch=SECONDS    Refresh continuously every N seconds (minimum 5)
  -h, --help         Show help text
```

Examples:

```bash
# Compare BTC and ETH across Hyperliquid, Binance, Bybit, and OKX
node dist/cli.js BTC ETH --exchanges=hyperliquid,binance,bybit,okx

# Machine-readable JSON output for piping into jq or downstream tools
node dist/cli.js BTC SOL --json

# Refresh every 30 seconds
node dist/cli.js BTC ETH SOL --watch=30
```

## Programmatic usage

```ts
import { fetchFundingRadar } from "perp-funding-radar";

const result = await fetchFundingRadar({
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

## Notes on rates and venues

- Funding intervals differ by venue (for example, 1h on Hyperliquid and Kraken vs 8h on most centralised perp exchanges). All rates are normalised to an annualised APR percentage for side-by-side comparison.
- If a venue is unavailable or geo-restricted from your network, the CLI reports it under `Skipped / unavailable venues` and still prints all remaining exchanges.
- Built on the MIT-licensed TypeScript exchange SDKs from [Siebly](https://siebly.com) ([docs](https://docs.siebly.com/)).

## Licence

MIT
