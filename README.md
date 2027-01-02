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
        normalise symbols -> fetchFundingRadar() (Promise.allSettled + timeout)
       +------------+-----------+-----------+------------+-----------+
       |            |           |           |            |           |
  Hyperliquid    Binance      Bybit        OKX        Bitget     (+ Gate.io,
  (1h rate)    (contract    (contract    (contract    (contract    KuCoin,
       |        interval)    interval)    interval)    interval)   Kraken 1h,
       +------------+-----------+-----------+------------+         HTX, Coinbase 1h)
                                |
                                v
         Normalise funding interval -> annualised APR (%) + cross-exchange spreads
                                |
                   +------------+------------+
                   |                         |
            Terminal table            JSON (--json) / TS API
```

## Supported exchanges (all 10 active Siebly SDKs)

| Exchange ID | Venue | Contract format | Funding interval | Interval source | Siebly TypeScript SDK |
| --- | --- | --- | --- | --- | --- |
| `hyperliquid` | Hyperliquid perps, including HIP-3 DEX markets | `BTC`, `kPEPE`, `xyz:TSLA` | 1h | Fixed | [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) |
| `binance` | Binance USD-M | `BTCUSDT` | 8h, 4h or 1h per contract | Funding interval adjustments endpoint | [`binance`](https://github.com/sieblyio/binance) |
| `bybit` | Bybit linear | `BTCUSDT` | 8h, 4h or 1h per contract | `fundingIntervalHour` on the ticker | [`bybit-api`](https://github.com/sieblyio/bybit-api) |
| `okx` | OKX swap | `BTC-USDT-SWAP` | 8h, 4h, 2h or 1h per contract | Gap between `fundingTime` and `nextFundingTime` | [`okx-api`](https://github.com/sieblyio/okx-api) |
| `bitget` | Bitget USDT-M | `BTCUSDT` | 8h, 4h or 1h per contract | `fundInterval` in the contract config | [`bitget-api`](https://github.com/sieblyio/bitget-api) |
| `gateio` | Gate.io USDT settled | `BTC_USDT` | 8h, 4h or 1h per contract | `funding_interval` (seconds) in the contract list | [`gateio-api`](https://github.com/sieblyio/gateio-api) |
| `kucoin` | KuCoin Futures | `XBTUSDTM` | 8h, 4h or 1h per contract | `granularity` (milliseconds) on the funding rate | [`kucoin-api`](https://github.com/sieblyio/kucoin-api) |
| `kraken` | Kraken Futures | `PF_XBTUSD` | 1h | Fixed | [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api) |
| `htx` | HTX linear swap | `BTC-USDT` | 8h, 4h or 1h per contract | `settlement_period` (hours) in the contract info | [`@siebly/htx-api`](https://github.com/sieblyio/htx-api) |
| `coinbase` | Coinbase perpetual-style futures | `BIP-20DEC30-CDE` | 1h | `funding_interval` on the product | [`coinbase-api`](https://github.com/sieblyio/coinbase-api) |

Only USDT margined perpetuals are read on Binance, Bybit, OKX, Bitget, Gate.io, KuCoin and HTX. Kraken uses the USD margined `PF_` perpetuals.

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
| `[SYMBOLS...]` | Base assets (`BTC`), contract names (`BTCUSDT`, `BTC-USDT-SWAP`, `PF_XBTUSD`), comma lists (`BTC,ETH`) or Hyperliquid HIP-3 markets (`xyz:TSLA`); case-insensitive, deduplicated | `BTC ETH SOL` |
| `--exchanges <list>` | Comma-separated exchange IDs (`--exchanges=a,b` also supported) | All 10 exchanges |
| `--json` | Print raw JSON output for scripts, pipelines, or AI agents | `false` |
| `--basis` | Also fetch spot prices and show spot-perp basis per exchange (bps and simple annualised) | `false` |
| `--history` | Show settled funding history instead of live funding (default: last 7 days) | `false` |
| `--days <n>` | History for the last N days (1 to 90); enables history mode | `7` |
| `--start <time>` | Inclusive history start: `YYYY-MM-DD` (UTC) or ISO date-time with zone | Calculated from `--days` |
| `--end <time>` | Inclusive history end: `YYYY-MM-DD` (UTC) or ISO date-time with zone | Now |
| `--stability` | Analyse daily historical funding variability, sign changes and pairwise differences over full UTC days; supports `--json` and `--csv` | Off |
| `--csv` | Export individual historical funding records as CSV; enables history mode | `false` |
| `--watch <seconds>` | Refresh continuously every N seconds (minimum `5`) | Off |
| `--serve <port>` | Start the web dashboard, HTTP API and live event stream (requires running from source) | Off |
| `--host <address>` | Server listening address; requires `--serve` | `127.0.0.1` |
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

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Finished. Venues that failed are listed under `Skipped / unavailable venues` (or in `errors` with `--json`), and the other venues are still shown. |
| `1` | Unexpected failure outside the per-venue error handling. |
| `2` | Usage error: unknown flag, unknown exchange ID, or an invalid `--watch` or `--timeout` value. |

## Symbols

Symbols are reduced to the upper-case base asset before any venue is queried, in both the CLI and `fetchFundingRadar()`:

- Contract names are accepted: `BTCUSDT`, `BTC-USDT`, `BTC_USDT`, `BTC/USDT`, `BTC-USDT-SWAP`, `XBTUSDTM` and `PF_XBTUSD` all become `BTC`.
- `XBT` becomes `BTC`, because Kraken and KuCoin use XBT for Bitcoin.
- Comma-separated lists work as one argument: `BTC,ETH,SOL`.
- Duplicates are removed after normalisation, so `BTC BTCUSDT` queries BTC once.

Hyperliquid names are resolved with the SDK `nameToCoin()`:

- Case-insensitive `k` names: `kPEPE`, `KPEPE` and `kpepe` all resolve to `kPEPE`.
- `1000PEPE` (the Binance and Bybit contract name) also resolves to Hyperliquid `kPEPE`, because both quote 1000 tokens. Plain `PEPE` is not mapped to `kPEPE`, because most venues quote PEPE per token.
- HIP-3 markets on separate Hyperliquid perp DEXs use the `dex:COIN` form, for example `xyz:TSLA` or `XYZ:GOLD`. Only Hyperliquid lists these markets.
- Delisted Hyperliquid markets (for example `MATIC`) are skipped instead of being shown with a zero funding rate.
- A spot pair such as `HYPE/USDC` is read as its base asset `HYPE`, and the perpetual funding for `HYPE` is shown.

## Example output

Captured from the public read-only mainnet endpoints on 27 Dec 2026 at about 16:55 UK.

Default run (`perp-funding-radar BTC ETH SOL`):

```text
Perp Funding Radar (2026-12-27T16:54:55.111Z)

SYMBOL    EXCHANGE      CONTRACT          INTERVAL          RATE      8H RATE         APR          MARK
-------------------------------------------------------------------------------------------------------
BTC       hyperliquid   BTC               1h            +0.0013%     +0.0100%     +10.95%      49887.00
BTC       kucoin        XBTUSDTM          8h            +0.0100%     +0.0100%     +10.95%      49920.20
BTC       coinbase      BIP-20DEC30-CDE   1h            +0.0007%     +0.0056%      +6.13%      49900.00
BTC       bybit         BTCUSDT           8h            +0.0044%     +0.0044%      +4.82%      49883.70
BTC       binance       BTCUSDT           8h            +0.0007%     +0.0007%      +0.79%      49883.00
BTC       gateio        BTC_USDT          8h            +0.0004%     +0.0004%      +0.49%      49882.70
BTC       htx           BTC-USDT          8h            -0.0003%     -0.0003%      -0.36%      49873.80
BTC       bitget        BTCUSDT           8h            -0.0016%     -0.0016%      -1.75%      49882.70
BTC       okx           BTC-USDT-SWAP     8h            -0.0022%     -0.0022%      -2.38%      49880.40
BTC       kraken        PF_XBTUSD         1h            -0.0012%     -0.0099%     -10.79%      49869.57
ETH       coinbase      ETP-20DEC30-CDE   1h            +0.0015%     +0.0120%     +13.14%       1594.50
ETH       kucoin        ETHUSDTM          8h            +0.0100%     +0.0100%     +10.95%       1595.72
ETH       bybit         ETHUSDT           8h            +0.0074%     +0.0074%      +8.05%       1595.20
ETH       hyperliquid   ETH               1h            +0.0006%     +0.0047%      +5.17%       1595.10
ETH       binance       ETHUSDT           8h            +0.0037%     +0.0037%      +4.05%       1595.15
ETH       gateio        ETH_USDT          8h            +0.0027%     +0.0027%      +2.90%       1595.14
ETH       bitget        ETHUSDT           8h            +0.0008%     +0.0008%      +0.88%       1595.06
ETH       okx           ETH-USDT-SWAP     8h            +0.0003%     +0.0003%      +0.35%       1594.98
ETH       kraken        PF_ETHUSD         1h            -0.0014%     -0.0110%     -12.09%       1594.48
ETH       htx           ETH-USDT          8h            -0.0288%     -0.0288%     -31.57%       1594.82
SOL       kraken        PF_SOLUSD         1h            +0.0020%     +0.0157%     +17.22%       60.5805
SOL       kucoin        SOLUSDTM          8h            +0.0100%     +0.0100%     +10.95%       60.6010
SOL       htx           SOL-USDT          8h            +0.0100%     +0.0100%     +10.95%       60.6219
SOL       hyperliquid   SOL               1h            +0.0010%     +0.0079%      +8.62%       60.5880
SOL       coinbase      SLP-20DEC30-CDE   1h            +0.0009%     +0.0072%      +7.88%       60.5600
SOL       gateio        SOL_USDT          8h            +0.0047%     +0.0047%      +5.12%       60.5800
SOL       bybit         SOLUSDT           8h            +0.0044%     +0.0044%      +4.79%       60.5900
SOL       binance       SOLUSDT           8h            +0.0034%     +0.0034%      +3.71%       60.5900
SOL       bitget        SOLUSDT           8h            +0.0023%     +0.0023%      +2.52%       60.5870
SOL       okx           SOL-USDT-SWAP     8h            +0.0022%     +0.0022%      +2.36%       60.5900

Cross-exchange APR spreads:
  BTC    21.74% APR spread (high: hyperliquid +10.95%, low: kraken -10.79%)
  ETH    44.71% APR spread (high: coinbase +13.14%, low: htx -31.57%)
  SOL    14.86% APR spread (high: kraken +17.22%, low: okx +2.36%)
```

Different funding intervals per contract (`perp-funding-radar GTC FLOW --exchanges=binance,bybit,okx,bitget,gateio,kucoin,htx,kraken`). GTC and FLOW settle every 4h on several venues, so their 4h `RATE` is doubled in `8H RATE`:

```text
Perp Funding Radar (2026-12-27T16:55:00.804Z)

SYMBOL    EXCHANGE      CONTRACT          INTERVAL          RATE      8H RATE         APR          MARK
-------------------------------------------------------------------------------------------------------
GTC       binance       GTCUSDT           4h            +0.0050%     +0.0100%     +10.95%      0.099420
GTC       kucoin        GTCUSDTM          4h            +0.0050%     +0.0100%     +10.95%      0.098700
FLOW      kraken        PF_FLOWUSD        1h            +0.0092%     +0.0736%     +80.55%      0.012325
FLOW      binance       FLOWUSDT          4h            +0.0050%     +0.0100%     +10.95%      0.012314
FLOW      bybit         FLOWUSDT          8h            +0.0100%     +0.0100%     +10.95%      0.012350
FLOW      okx           FLOW-USDT-SWAP    4h            +0.0050%     +0.0100%     +10.95%      0.012320
FLOW      kucoin        FLOWUSDTM         4h            +0.0050%     +0.0100%     +10.95%      0.012320
FLOW      gateio        FLOW_USDT         8h            +0.0046%     +0.0046%      +5.06%      0.012310

Cross-exchange APR spreads:
  GTC    0.00% APR spread (high: binance +10.95%, low: kucoin +10.95%)
  FLOW   75.49% APR spread (high: kraken +80.55%, low: gateio +5.06%)
```

Contract names and Hyperliquid names (`perp-funding-radar BTCUSDT xyz:TSLA kPEPE`):

```text
Perp Funding Radar (2026-12-27T16:55:03.579Z)

SYMBOL    EXCHANGE      CONTRACT          INTERVAL          RATE      8H RATE         APR          MARK
-------------------------------------------------------------------------------------------------------
BTC       hyperliquid   BTC               1h            +0.0013%     +0.0100%     +10.95%      49887.00
BTC       kucoin        XBTUSDTM          8h            +0.0100%     +0.0100%     +10.95%      49920.20
BTC       coinbase      BIP-20DEC30-CDE   1h            +0.0007%     +0.0056%      +6.13%      49900.00
BTC       bybit         BTCUSDT           8h            +0.0044%     +0.0044%      +4.82%      49883.65
BTC       binance       BTCUSDT           8h            +0.0007%     +0.0007%      +0.79%      49882.50
BTC       gateio        BTC_USDT          8h            +0.0005%     +0.0005%      +0.59%      49882.70
BTC       htx           BTC-USDT          8h            -0.0003%     -0.0003%      -0.36%      49873.80
BTC       bitget        BTCUSDT           8h            -0.0016%     -0.0016%      -1.75%      49881.50
BTC       okx           BTC-USDT-SWAP     8h            -0.0022%     -0.0022%      -2.38%      49883.70
BTC       kraken        PF_XBTUSD         1h            -0.0012%     -0.0099%     -10.79%      49869.68
xyz:TSLA  hyperliquid   xyz:TSLA          1h            +0.0006%     +0.0050%      +5.48%        392.63
KPEPE     hyperliquid   kPEPE             1h            -0.0067%     -0.0537%     -58.80%     0.0038000

Cross-exchange APR spreads:
  BTC    21.74% APR spread (high: hyperliquid +10.95%, low: kraken -10.79%)
```

Spot-perp basis (`perp-funding-radar BTC --basis`):

```text
Perp Funding Radar (2026-12-27T16:54:57.728Z)

SYMBOL    EXCHANGE      CONTRACT          INTERVAL          RATE      8H RATE         APR          MARK
-------------------------------------------------------------------------------------------------------
BTC       hyperliquid   BTC               1h            +0.0013%     +0.0100%     +10.95%      49887.00
BTC       kucoin        XBTUSDTM          8h            +0.0100%     +0.0100%     +10.95%      49920.20
BTC       coinbase      BIP-20DEC30-CDE   1h            +0.0007%     +0.0056%      +6.13%      49900.00
BTC       bybit         BTCUSDT           8h            +0.0044%     +0.0044%      +4.82%      49883.73
BTC       binance       BTCUSDT           8h            +0.0007%     +0.0007%      +0.79%      49882.90
BTC       gateio        BTC_USDT          8h            +0.0004%     +0.0004%      +0.49%      49882.70
BTC       htx           BTC-USDT          8h            -0.0003%     -0.0003%      -0.36%      49873.80
BTC       bitget        BTCUSDT           8h            -0.0016%     -0.0016%      -1.75%      49882.00
BTC       okx           BTC-USDT-SWAP     8h            -0.0022%     -0.0022%      -2.38%      49880.40
BTC       kraken        PF_XBTUSD         1h            -0.0012%     -0.0099%     -10.79%      49869.17

Cross-exchange APR spreads:
  BTC    21.74% APR spread (high: hyperliquid +10.95%, low: kraken -10.79%)

Spot-perp basis (perp mark vs spot last price on the same exchange):

SYMBOL    EXCHANGE                PERP SPOT PAIR               SPOT   BASIS BPS   ANN BASIS
-------------------------------------------------------------------------------------------
BTC       coinbase            49900.00 BTC-USD             49874.37       +5.14     +18.76%
BTC       kucoin              49920.20 BTC-USDT            49908.80       +2.28      +8.34%
BTC       htx                 49873.80 BTCUSDT             49863.90       +1.99      +7.25%
BTC       kraken              49869.17 XXBTZUSD            49869.40       -0.05      -0.17%
BTC       hyperliquid         49887.00 @142                49887.50       -0.10      -0.37%
BTC       binance             49882.90 BTCUSDT             49905.38       -4.50     -16.44%
BTC       bitget              49882.00 BTCUSDT             49906.30       -4.87     -17.77%
BTC       okx                 49880.40 BTC-USDT            49904.70       -4.87     -17.77%
BTC       bybit               49883.73 BTCUSDT             49908.20       -4.90     -17.90%
BTC       gateio              49882.70 BTC_USDT            49910.30       -5.53     -20.18%
```

JSON (`perp-funding-radar BTC --json --exchanges=hyperliquid,binance`):

```json
{
  "fetchedAt": "2026-12-27T16:55:05.642Z",
  "symbols": [
    "BTC"
  ],
  "snapshots": [
    {
      "exchange": "hyperliquid",
      "symbol": "BTC",
      "contract": "BTC",
      "fundingRate": 0.0000125,
      "intervalHours": 1,
      "annualisedAprPct": 10.950000000000001,
      "markPrice": 49887,
      "indexPrice": 49906.8,
      "fundingRate8h": 0.0001
    },
    {
      "exchange": "binance",
      "symbol": "BTC",
      "contract": "BTCUSDT",
      "fundingRate": 0.00000723,
      "intervalHours": 8,
      "annualisedAprPct": 0.791685,
      "markPrice": 49891.1,
      "indexPrice": 49908.74891304,
      "nextFundingTime": 1798416000000,
      "fundingRate8h": 0.00000723
    }
  ],
  "spreads": [
    {
      "symbol": "BTC",
      "highest": {
        "exchange": "hyperliquid",
        "symbol": "BTC",
        "contract": "BTC",
        "fundingRate": 0.0000125,
        "intervalHours": 1,
        "annualisedAprPct": 10.950000000000001,
        "markPrice": 49887,
        "indexPrice": 49906.8,
        "fundingRate8h": 0.0001
      },
      "lowest": {
        "exchange": "binance",
        "symbol": "BTC",
        "contract": "BTCUSDT",
        "fundingRate": 0.00000723,
        "intervalHours": 8,
        "annualisedAprPct": 0.791685,
        "markPrice": 49891.1,
        "indexPrice": 49908.74891304,
        "nextFundingTime": 1798416000000,
        "fundingRate8h": 0.00000723
      },
      "aprSpreadPct": 10.158315000000002
    }
  ],
  "errors": []
}
```

A venue that exceeds the timeout is listed separately and the others still print (`perp-funding-radar BTC --timeout 500`):

```text
Perp Funding Radar (2026-12-27T16:55:06.743Z)

SYMBOL    EXCHANGE      CONTRACT          INTERVAL          RATE      8H RATE         APR          MARK
-------------------------------------------------------------------------------------------------------
BTC       kucoin        XBTUSDTM          8h            +0.0100%     +0.0100%     +10.95%      49920.20
BTC       coinbase      BIP-20DEC30-CDE   1h            +0.0007%     +0.0056%      +6.13%      49900.00
BTC       bitget        BTCUSDT           8h            -0.0016%     -0.0016%      -1.75%      49888.40
BTC       okx           BTC-USDT-SWAP     8h            -0.0021%     -0.0021%      -2.34%      49887.50
BTC       kraken        PF_XBTUSD         1h            -0.0012%     -0.0099%     -10.79%      49876.05

Cross-exchange APR spreads:
  BTC    21.74% APR spread (high: kucoin +10.95%, low: kraken -10.79%)

Skipped / unavailable venues:
  hyperliquid: hyperliquid timed out after 500ms
  binance: binance timed out after 500ms
  bybit: bybit timed out after 500ms
  gateio: gateio timed out after 500ms
  htx: htx timed out after 500ms
```

## Output fields

Terminal table:

| Column | Meaning |
| --- | --- |
| `SYMBOL` | Normalised base asset, or HIP-3 `dex:COIN` name. |
| `EXCHANGE` | Exchange ID. |
| `CONTRACT` | Venue contract or coin name, for example `XBTUSDTM`, `PF_XBTUSD` or `kPEPE`. |
| `INTERVAL` | Funding settlement interval of that contract in hours. |
| `RATE` | Funding rate for one settlement interval, as a percentage. |
| `8H RATE` | The same rate rescaled to 8 hours. |
| `APR` | The same rate annualised (simple, 365 days), as a percentage. |
| `MARK` | Perpetual mark price. For OKX, KuCoin and HTX this is the latest perpetual trade price, because their funding endpoints do not return a mark price. |

JSON (`--json`):

| Field | Meaning |
| --- | --- |
| `fetchedAt` | ISO 8601 time of the request. |
| `symbols` | Normalised symbols in request order. |
| `snapshots[]` | One row per symbol and venue. |
| `snapshots[].fundingRate` | Interval funding rate as a decimal (`0.0001` = 0.01%). |
| `snapshots[].intervalHours` | Settlement interval in hours. |
| `snapshots[].fundingRate8h` | `fundingRate * (8 / intervalHours)`. |
| `snapshots[].annualisedAprPct` | `fundingRate * (24 / intervalHours) * 365 * 100`. |
| `snapshots[].markPrice`, `indexPrice` | Perpetual mark (or last trade) and index price, when the venue returns them. |
| `snapshots[].nextFundingTime` | Next funding time in milliseconds, when the venue returns it (Binance, Bybit, OKX, KuCoin, HTX). |
| `spreads[]` | For each symbol with at least two venues: `highest` and `lowest` snapshots by annualised rate, and `aprSpreadPct`, the difference in percentage points. |
| `errors[]` | `{ exchange, message }` for each venue that failed or timed out. With `--basis`, spot failures are prefixed with `spot:`. |
| `basis[]` | Only with `--basis`: see below. |

Basis rows (`basis[]` and the basis table): `exchange`, `symbol`, `contract`, `perpPrice`, `perpPriceSource` (`mark` or `index`), `spotPair`, `spotPrice`, `spotQuote`, `basisBps` and `basisAnnualisedPct`.

## Spot-perp basis (`--basis`)

`--basis` adds a second table that compares each exchange's perpetual price with its own spot price for the same base asset:

- `basisBps = (perpPrice - spotPrice) / spotPrice * 10000`. A positive value means the perpetual trades above spot on that venue.
- `basisAnnualisedPct = basisBps / 10000 * 365 * 100`, a simple annualisation for comparing magnitudes. It ignores compounding, trading costs, borrow costs and time to any settlement, and it is not a forecast or a return estimate.

Price sources:

- Perpetual price: the venue mark price. OKX, KuCoin and HTX funding endpoints do not return a mark price, so the latest perpetual trade price is used instead. If only an index price is available, the row records `perpPriceSource: "index"`.
- Spot price: the latest spot trade price on the same exchange. Quote currency is USDT on Binance, Bybit, OKX, Bitget, Gate.io, KuCoin and HTX, USD on Coinbase and Kraken, and USDC on Hyperliquid spot (BTC, ETH and SOL trade there as the UBTC, UETH and USOL unit tokens). Small differences between USD, USDT and USDC quotes are part of the basis figure.
- Coinbase perpetual-style contracts named `1000PEPE` and `1000SHIB` quote 1000 tokens, so their prices are divided by 1000 before they are shown or compared with spot.

With `--json`, the output keeps the funding fields and adds `basis` rows. With `--watch`, both tables refresh together.

## Funding interval normalisation

Every snapshot reports the raw interval rate (`fundingRate`), the settlement interval (`intervalHours`), the same rate rescaled to 8 hours (`fundingRate8h`) and the annualised percentage (`annualisedAprPct`):

- `fundingRate8h = fundingRate * (8 / intervalHours)`
- `annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100`

This puts 1 hour venues (Hyperliquid, Kraken, Coinbase) and venues with 8 hour funding on one scale, and it also handles contracts that settle every 4 hours or 2 hours.

Per exchange:

- **Hyperliquid**: funding is paid every hour, including HIP-3 markets. The rate from `metaAndAssetCtxs` is the hourly rate.
- **Binance USD-M**: 8h by default, but many contracts use 4h or 1h. The funding interval adjustments endpoint lists the contracts that differ from 8h.
- **Bybit linear**: `fundingIntervalHour` on each ticker gives the interval.
- **OKX swap**: the interval is the time between `fundingTime` and `nextFundingTime`.
- **Bitget USDT-M**: `fundInterval` in the contract configuration, in hours.
- **Gate.io**: `funding_interval` in the contract list, in seconds.
- **KuCoin Futures**: `granularity` on the current funding rate, in milliseconds.
- **Kraken Futures**: hourly. The ticker `fundingRate` is an absolute amount per contract, so it is divided by the mark price to get the relative rate.
- **HTX linear swap**: `settlement_period` in the contract info, in hours.
- **Coinbase perpetual-style futures**: `funding_interval` on the product, currently `3600s`.

If an interval lookup fails, the venue falls back to 8h (1h for Coinbase) rather than dropping the venue. Cross-exchange APR spreads compare the highest and lowest annualised rate for each symbol.

## Historical funding rates (`--history`)

Download settled perpetual funding rates over a date range and compare them across all 10 exchanges:

```bash
# The last 7 days (default)
perp-funding-radar BTC --history

# The last 30 days, with up to 30 seconds per exchange
perp-funding-radar BTC ETH --days 30 --timeout 30000

# An inclusive date range, exported as CSV
perp-funding-radar BTC --start 2026-12-01 --end 2026-12-08 --csv > btc-funding.csv

# Daily UTC totals from JSON
perp-funding-radar BTC --days 7 --exchanges hyperliquid --json | jq '.series[0].daily'
```

`--days`, `--start`, `--end` and `--csv` enable history mode automatically. Ranges can cover up to 90 days and are paginated automatically. `--days` counts back from `--end`, or from now when no end is given. Dates without a time mean 00:00 UTC; date-times must include `Z` or a UTC offset, for example `2026-12-01T08:00:00Z`. Both boundaries are inclusive, using the timestamps returned by each exchange.

| Exchange | Siebly SDK and historical data |
| --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api`: hourly history, including HIP-3 markets |
| Binance | `binance`: USD-M funding rate history |
| Bybit | `bybit-api`: linear funding rate history |
| OKX | `okx-api`: swap history, using the realised rate when present |
| Bitget | `bitget-api`: USDT futures funding rate history |
| KuCoin | `kucoin-api`: futures funding rate history |
| Gate.io | `gateio-api`: USDT settled funding rate history |
| Coinbase | `coinbase-api`: hourly history from Coinbase global perpetuals, such as `BTC_USDC-PERPETUAL` |
| Kraken | `@siebly/kraken-api`: hourly history, using the relative funding rate |
| HTX | `@siebly/htx-api`: linear swap funding rate history |

Historical Coinbase rows refer to its global perpetual markets, whereas the live snapshot reads Coinbase perpetual-style futures. The library prefers the USDC linear perpetual and falls back to the inverse perpetual. Except on Coinbase, history is read for the same currently listed contracts as the live snapshot.

JSON output contains `fetchedAt`, `start`, `end`, `symbols`, `series[]` and `errors[]`. Each series has:

- `entries[]`: individual settlements, oldest first, with `time` (Unix milliseconds), decimal `fundingRate` and, when the previous settlement is known, `intervalHours`.
- `cumulativeFundingRate`: the uncompounded sum of the returned rates. `annualisedAprPct` scales this sum to 365 days over the whole requested range, as a percentage.
- `minFundingRate`, `maxFundingRate`, `positiveCount`, `negativeCount`, `zeroCount` and `daily[]` totals grouped by UTC day.
- `complete` and an optional `warning`: if a later page fails or the exchange times out, records already received are kept and marked incomplete. Other exchanges still return their data.

CSV export contains one row per settlement. CSV warnings are written to standard error. Exchanges retain different amounts of history, and a newly listed contract has no records before its listing; `complete` indicates that the download finished without a detected pagination or request problem.

```ts
import { fetchFundingHistory } from "perp-funding-radar";

const history = await fetchFundingHistory({
  symbols: ["BTC", "xyz:TSLA"],
  start: "2026-12-01",
  end: "2026-12-08",
});

for (const series of history.series) {
  console.log(series.exchange, series.symbol, series.cumulativeFundingRate, series.complete);
}
```

## Funding stability across exchanges (`--stability`)

`--stability` sums settled funding for each full UTC day and reports the mean, median, standard deviation, percentiles, positive and negative days, sign changes and the longest positive and negative streaks. It uses the same historical funding data from all ten exchanges.

```bash
perp-funding-radar BTC ETH --stability --days 14
perp-funding-radar BTC --stability --start 2026-12-01 --end 2026-12-15 --json
perp-funding-radar BTC --stability --exchanges=hyperliquid,binance,okx --csv
```

By default, the report covers the seven full UTC days before today. Custom ranges are trimmed to full UTC days within the requested boundaries. A day without records is left blank and excluded from averages; streaks and sign changes do not span missing days.

Each pair of exchanges is compared only on days when both have records. The difference is the first exchange's daily funding minus the second's. Consistency is the percentage of nonzero days on which this difference had the same sign as the cumulative difference. JSON includes all pairs and daily values; CSV contains one row per market and UTC day. The table shows the 20 pairs with the largest absolute annualised differences. Data comes from the Siebly SDKs listed at [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com), including the [Hyperliquid SDK](https://docs.siebly.com/hyperliquid/).

```typescript
import { fetchFundingStability } from "perp-funding-radar";

const report = await fetchFundingStability({ symbols: ["BTC"], days: 14 });
console.table(report.pairs);
```

## Funding estimates for long and short positions

Estimate funding payments and receipts for positions on any of the ten exchanges. No API keys are required.

```sh
node dist/cli.js --position hyperliquid:BTC:long:10000 --position binance:BTC:short:10000 --horizon 24
node dist/cli.js --position hyperliquid:BTC:long:10000 --compare --exchanges binance,bybit,okx --json
node dist/cli.js --position hyperliquid:xyz:TSLA:short:1000 --horizon 8 --csv
node dist/cli.js --positions positions.json --history --days 7 --json
```

Each `--position` takes `exchange:symbol:side:notional`. The side is `long` or `short`, and notional is the position value in the contract's quote currency. Repeat the option for up to 100 positions, or pass `--positions` with a JSON file:

```json
[
  {"exchange": "hyperliquid", "symbol": "BTC", "side": "long", "notional": 10000},
  {"exchange": "binance", "symbol": "BTC", "side": "short", "notional": 10000}
]
```

Live estimates use current rates and each contract's funding interval to calculate a time-proportional amount over `--horizon` hours (default 24). JSON and CSV also include the projected settlements when the exchange supplies a future funding time. These settlement counts assume that the funding interval stays unchanged. Add `--history` to apply settled funding rates from a past period instead; `--days`, `--start` and `--end` work as they do for other history queries.

Positive amounts are received and negative amounts are paid. Estimates assume constant position values and exclude trading commissions and price changes. Totals add the amounts without converting between quote currencies, so use positions with the same quote currency when combining them. `--compare` calculates each position on other exchanges; comparison rows are excluded from totals. If any data is missing or incomplete, the command prints the available results and exits with code 1.

In TypeScript, `fetchFundingPositions()` retrieves the data and calculates the report. `estimateFundingPositions()` and `estimateHistoricalFundingPositions()` accept data you have already retrieved, and `fundingPositionsToCsv()` exports the result. See [Siebly](https://siebly.com/) and the [Hyperliquid funding rate API guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-funding-rate-api.html).

## Funding alerts and recordings

Monitor live funding across any of the ten exchanges. Events are emitted when a condition starts or ends, so a rate that remains above a threshold does not produce repeated alerts.

```sh
perp-funding-radar BTC ETH --alert-funding 20 --alert-spread 15 --alert-reversals --watch 60 --state data/funding-state.json --record data/funding.ndjson --json
```

- `--alert-funding <pct>`: notify when the absolute annualised funding rate reaches this percentage. Positive and negative funding both count.
- `--alert-spread <pct>`: notify when the difference between the highest and lowest annualised rates reaches this many percentage points.
- `--alert-reversals`: notify when a market changes between positive and negative funding. The first observation establishes the direction.
- `--state <file>`: preserve state between runs, for example when running once from cron. Use the same conditions with the same state file.
- `--record <file>`: append each result and its events to an NDJSON file. With `--json`, monitor output is one JSON object per line.

Missing data from a failed exchange does not resolve an active alert. The library exports `createFundingMonitorState()`, `evaluateFundingMonitor()`, `loadFundingMonitorState()`, `saveFundingMonitorState()` and `recordFundingMonitor()` for the same workflow.

### Analyse recorded funding

Available from the current source, this offline command reads one recording without contacting any exchange. With no symbols, it includes every recorded market.

```sh
node dist/cli.js --analyse-recording data/funding.ndjson
node dist/cli.js BTC --analyse-recording data/funding.ndjson --exchanges hyperliquid,binance --json
node dist/cli.js --analyse-recording data/funding.ndjson --start 2026-12-30 --end 2026-12-31 --csv > data/summary.csv
```

The report includes mean, minimum, maximum and time-weighted annualised funding, sign reversals, cross-exchange spreads, recorded alerts and exchange errors. Filter by symbols, `--exchanges`, `--start` and `--end`. A date used as `--end` includes that entire UTC day.

Each observation is carried forward until the next observation of the same market. Gaps longer than `--max-gap` seconds (default 300) are excluded from time-weighted averages and estimated funding. Set `--max-gap` higher than your recording interval. Estimated funding is derived from sampled rates; use `--history` for settled funding rates. The file is streamed, and an incomplete final line without a newline is ignored with a warning.

In TypeScript, `analyseFundingRecordings()` accepts one file or several chronological files, which is useful for rotated recordings. `fundingRecordingToCsv()` converts the market summaries to CSV.

## Web dashboard and HTTP API

The server is available when running from source (see "Quick start from source"). It serves a self-contained dashboard with live funding, spot-perp basis, a chart of recent polls, settled funding history and CSV downloads.

```bash
node dist/cli.js BTC ETH SOL --serve 8787 --watch 30
# open http://127.0.0.1:8787/
curl 'http://127.0.0.1:8787/api/funding?symbols=BTC&exchanges=hyperliquid,binance'
curl 'http://127.0.0.1:8787/api/funding?symbols=ETH&format=csv' -o funding.csv
curl 'http://127.0.0.1:8787/api/history?symbols=BTC&days=7'
curl -N http://127.0.0.1:8787/api/events
```

| Endpoint | Description |
| --- | --- |
| `/` | Browser dashboard |
| `/api/config` | Configured symbols, exchanges and polling interval |
| `/api/funding` | Funding snapshots and cross-exchange spreads; add `format=csv` for CSV |
| `/api/basis` | Spot-perp basis |
| `/api/timeline` | Recent observed polls, oldest first; `limit` returns the last N points |
| `/api/history` | Settled funding for one `symbols` value; `days` is 1 to 90 (default 7), with optional `format=csv` |
| `/api/events` | Server-Sent Events: `snapshot` events contain current data; `unavailable` reports that no data is available |
| `/health` | 200 when a snapshot exists (status `ok` or `degraded`), otherwise 503 |

The data endpoints accept comma-separated `symbols` and `exchanges` filters. Filters must be subsets of the markets configured at startup. Funding spreads are recalculated for the selected exchanges.

All dashboard and API clients share one poll every 30 seconds by default. Use `--watch` to change the interval (5 to 86400 seconds). History is fetched on demand and cached for five minutes, or 30 seconds when some venues report errors. The server keeps the latest 120 polls in memory; restarting clears them. If every venue fails, the previous snapshot remains available with `stale: true`. Invalid requests return 400, and only GET and HEAD are supported.

The server listens on `127.0.0.1` by default. Use `--host <address>` to bind another interface. The server has no authentication, so place an authenticating reverse proxy in front of it before exposing it to other users. `--serve 0` selects an available port. Stop the server with Ctrl+C.

Embed the server in a TypeScript application:

```typescript
import { createFundingServer } from "perp-funding-radar";

const app = createFundingServer({
  symbols: ["BTC", "ETH", "xyz:TSLA"],
  intervalSec: 30,
  timelineSize: 240,
});
app.server.listen(8787, "127.0.0.1");

// Later, close the listener and all event streams:
// await app.close();
```

Setting `intervalSec: 0` disables background polling; API requests then refresh data when the cached result is at least 30 seconds old.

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
- `fetchFundingHistory(options?: FundingHistoryOptions): Promise<FundingHistoryResult>`: paginated settled funding history
- `fundingHistoryToCsv(result)`: export historical funding records as CSV
- `fetchFundingStability(options?: FundingStabilityOptions): Promise<FundingStabilityReport>`: daily funding variability, sign changes and pairwise comparisons
- `toRate8h(rate, intervalHours)`: rescale an interval funding rate to 8 hours
- `SPOT_FETCHERS`: per-exchange spot price fetchers
- Types: `ExchangeId`, `FundingSnapshot`, `SymbolSpread`, `ExchangeError`, `RadarOptions`, `RadarResult`, `BasisRow`, `BasisResult`, `SpotPrice`

## Security and API keys

`perp-funding-radar` reads public market data only and never asks for API keys, private keys, or wallet credentials.

If you extend this project to read private positions or place orders through any of the Siebly SDKs:
- Apply strict IP whitelists to every exchange API key.
- Grant only the minimum permissions needed for the task (for example, read-only or trading without withdrawals).
- On Hyperliquid, use a dedicated API/agent wallet with no withdrawal rights rather than your master wallet key.

## Troubleshooting

- **A venue returns 0 rows or appears under `Skipped / unavailable venues`**: Some exchanges geo-restrict perpetual futures endpoints by IP region (for example, Coinbase perpetuals are only returned in eligible jurisdictions). Other exchanges still complete normally because every venue is isolated via `Promise.allSettled`. Venue errors show the exchange message (for example an OKX `msg` or KuCoin `body.msg`) rather than `[object Object]`.
- **`No funding data for: XYZ`**: No selected venue lists a USDT perpetual for that base asset, the market is delisted, or the name is a spot pair. Check the venue contract name, for example `1000PEPE` on Binance and Bybit or `kPEPE` on Hyperliquid.
- **A HIP-3 market returns nothing**: Use the `dex:COIN` form, for example `xyz:TSLA`. HIP-3 markets exist only on Hyperliquid.
- **Slow networks or timeouts**: Raise the per-exchange timeout with `--timeout 20000` or `--timeout=20000` (or `timeoutMs: 20_000` in TypeScript). The timeout also bounds the extra price lookups for OKX, KuCoin and HTX.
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
