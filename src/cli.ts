#!/usr/bin/env node
import { ALL_EXCHANGES } from "./exchanges/index.js";
import { DEFAULT_SYMBOLS, fetchFundingRadar } from "./radar.js";
import type { ExchangeId, RadarResult } from "./types.js";

function parseArgs(argv: string[]) {
  const symbols: string[] = [];
  let exchanges: ExchangeId[] | undefined;
  let json = false;
  let watchSec = 0;

  for (const arg of argv) {
    if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("--exchanges=")) {
      const raw = arg.slice("--exchanges=".length).split(",").map((s) => s.trim().toLowerCase());
      const valid = raw.filter((s): s is ExchangeId =>
        (ALL_EXCHANGES as readonly string[]).includes(s)
      );
      if (valid.length === 0) {
        throw new Error(`No valid exchanges specified. Available: ${ALL_EXCHANGES.join(", ")}`);
      }
      exchanges = valid;
    } else if (arg.startsWith("--watch=")) {
      const secs = Number(arg.slice("--watch=".length));
      if (!Number.isFinite(secs) || secs < 5) {
        throw new Error("--watch must be a number of seconds >= 5");
      }
      watchSec = secs;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "perp-funding-radar - live perpetual futures funding rates across 10 exchanges",
          "",
          "Usage:",
          "  perp-funding-radar [SYMBOLS...] [OPTIONS]",
          "",
          "Options:",
          "  --exchanges=list   Comma-separated exchanges (default: all 10)",
          `                     Available: ${ALL_EXCHANGES.join(", ")}`,
          "  --json             Print raw JSON output (for piping into scripts/agents)",
          "  --watch=SECONDS    Refresh continuously every N seconds (minimum 5)",
          "  -h, --help         Show this help text",
          "",
          "Examples:",
          "  perp-funding-radar BTC ETH SOL",
          "  perp-funding-radar BTC --exchanges=hyperliquid,binance,okx --json",
          "  perp-funding-radar ETH SOL --watch=30",
        ].join("\n")
      );
      process.exit(0);
    } else if (!arg.startsWith("-")) {
      symbols.push(arg.toUpperCase());
    }
  }

  return {
    symbols: symbols.length ? symbols : DEFAULT_SYMBOLS,
    exchanges,
    json,
    watchSec,
  };
}

function pad(str: string, width: number, right = false): string {
  if (str.length >= width) return str;
  return right ? " ".repeat(width - str.length) + str : str + " ".repeat(width - str.length);
}

function formatPct(n: number, decimals = 4): string {
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(decimals)}%`;
}

function formatPrice(n?: number): string {
  if (n === undefined) return "-";
  return n >= 100 ? n.toFixed(2) : n.toFixed(4);
}

function printTable(result: RadarResult): void {
  console.log(`Perp Funding Radar (${result.fetchedAt})`);
  console.log("");

  const header = [
    pad("SYMBOL", 8),
    pad("EXCHANGE", 13),
    pad("CONTRACT", 16),
    pad("INTERVAL", 9),
    pad("RATE", 12, true),
    pad("APR", 11, true),
    pad("MARK", 12, true),
  ].join(" ");
  console.log(header);
  console.log("-".repeat(header.length));

  for (const s of result.snapshots) {
    console.log(
      [
        pad(s.symbol, 8),
        pad(s.exchange, 13),
        pad(s.contract, 16),
        pad(`${s.intervalHours}h`, 9),
        pad(formatPct(s.fundingRate * 100, 4), 12, true),
        pad(formatPct(s.annualisedAprPct, 2), 11, true),
        pad(formatPrice(s.markPrice), 12, true),
      ].join(" ")
    );
  }

  if (result.spreads.length) {
    console.log("");
    console.log("Cross-exchange APR spreads:");
    for (const sp of result.spreads) {
      console.log(
        `  ${pad(sp.symbol, 6)} ${sp.aprSpreadPct.toFixed(2)}% APR spread (high: ${sp.highest.exchange} ${formatPct(sp.highest.annualisedAprPct, 2)}, low: ${sp.lowest.exchange} ${formatPct(sp.lowest.annualisedAprPct, 2)})`
      );
    }
  }

  if (result.errors.length) {
    console.log("");
    console.log("Skipped / unavailable venues:");
    for (const err of result.errors) {
      console.log(`  ${err.exchange}: ${err.message}`);
    }
  }
}

async function runOnce(opts: ReturnType<typeof parseArgs>) {
  const result = await fetchFundingRadar({
    symbols: opts.symbols,
    exchanges: opts.exchanges,
  });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printTable(result);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await runOnce(opts);
  if (opts.watchSec > 0) {
    setInterval(() => {
      if (!opts.json) console.clear();
      void runOnce(opts);
    }, opts.watchSec * 1000);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
