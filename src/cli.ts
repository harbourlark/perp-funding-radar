#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { ALL_EXCHANGES } from "./exchanges/index.js";
import { DEFAULT_SYMBOLS, fetchFundingRadar } from "./radar.js";
import { fetchBasis, type BasisRow } from "./basis.js";
import type { FundingSnapshot } from "./types.js";
import type { ExchangeId, RadarResult } from "./types.js";
import { normaliseSymbols } from "./symbols.js";
import { formatError } from "./errors.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version?: string };
const VERSION = pkg.version ?? "0.1.1";

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface CliOptions {
  symbols: string[];
  exchanges?: ExchangeId[];
  json: boolean;
  basis: boolean;
  watchSec: number;
  timeoutMs: number;
  showHelp: boolean;
  showVersion: boolean;
}

const HELP_TEXT = [
  "perp-funding-radar - live perpetual funding rates and spot-perp basis across 10 crypto exchanges",
  "",
  "Usage:",
  "  perp-funding-radar [SYMBOLS...] [OPTIONS]",
  "",
  "Options:",
  "  --exchanges <list>  Comma-separated exchanges (default: all 10)",
  `                      Available: ${ALL_EXCHANGES.join(", ")}`,
  "  --json              Print machine-readable JSON output (for scripts, jq, or agents)",
  "  --basis             Also show spot-perp basis (perp mark vs spot price, bps and annualised)",
  "  --watch <seconds>   Refresh continuously every N seconds (minimum 5)",
  "  --timeout <ms>      Per-exchange request timeout in milliseconds (default: 12000)",
  "  -v, --version       Print version number",
  "  -h, --help          Show this help text",
  "",
  "Examples:",
  "  perp-funding-radar BTC ETH SOL",
  "  perp-funding-radar BTC --exchanges=hyperliquid,binance,okx --json",
  "  perp-funding-radar ETH SOL --watch 30 --timeout 15000",
].join("\n");

function parseExchangeList(rawValue: string): ExchangeId[] {
  const parts = rawValue
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (parts.length === 0) {
    throw new UsageError(`No exchanges specified. Available: ${ALL_EXCHANGES.join(", ")}`);
  }
  const allowed = new Set<string>(ALL_EXCHANGES);
  const invalid = parts.filter((p) => !allowed.has(p));
  if (invalid.length > 0) {
    throw new UsageError(
      `Unknown exchange(s): ${invalid.join(", ")}. Available: ${ALL_EXCHANGES.join(", ")}`
    );
  }
  return Array.from(new Set(parts)) as ExchangeId[];
}

export function parseArgs(argv: string[]): CliOptions {
  const rawSymbols: string[] = [];
  let exchanges: ExchangeId[] | undefined;
  let json = false;
  let basis = false;
  let watchSec = 0;
  let timeoutMs = 12_000;
  let showHelp = false;
  let showVersion = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
    } else if (arg === "--version" || arg === "-v") {
      showVersion = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--basis") {
      basis = true;
    } else if (arg.startsWith("--exchanges=")) {
      exchanges = parseExchangeList(arg.slice("--exchanges=".length));
    } else if (arg === "--exchanges") {
      const next = argv[++i];
      if (!next || next.startsWith("-")) {
        throw new UsageError("--exchanges requires a comma-separated list of exchanges");
      }
      exchanges = parseExchangeList(next);
    } else if (arg.startsWith("--watch=")) {
      const secs = Number(arg.slice("--watch=".length));
      if (!Number.isFinite(secs) || secs < 5) {
        throw new UsageError("--watch must be a number of seconds >= 5");
      }
      watchSec = secs;
    } else if (arg === "--watch") {
      const next = argv[++i];
      const secs = Number(next);
      if (!next || !Number.isFinite(secs) || secs < 5) {
        throw new UsageError("--watch must be a number of seconds >= 5");
      }
      watchSec = secs;
    } else if (arg.startsWith("--timeout=")) {
      const ms = Number(arg.slice("--timeout=".length));
      if (!Number.isFinite(ms) || ms < 500) {
        throw new UsageError("--timeout must be a number of milliseconds >= 500");
      }
      timeoutMs = Math.floor(ms);
    } else if (arg === "--timeout") {
      const next = argv[++i];
      const ms = Number(next);
      if (!next || !Number.isFinite(ms) || ms < 500) {
        throw new UsageError("--timeout must be a number of milliseconds >= 500");
      }
      timeoutMs = Math.floor(ms);
    } else if (arg.startsWith("-")) {
      throw new UsageError(`Unknown option: ${arg}. Run with --help for usage.`);
    } else {
      // Base assets, contract names (BTCUSDT, BTC-USDT-SWAP, PF_XBTUSD) and comma lists.
      rawSymbols.push(arg);
    }
  }

  return {
    symbols: normaliseSymbols(rawSymbols).length ? normaliseSymbols(rawSymbols) : [...DEFAULT_SYMBOLS],
    exchanges,
    json,
    basis,
    watchSec,
    timeoutMs,
    showHelp,
    showVersion,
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
  const abs = Math.abs(n);
  if (abs >= 100) return n.toFixed(2);
  if (abs >= 1) return n.toFixed(4);
  if (abs === 0) return "0";
  // Small unit prices (PEPE, kPEPE) need more decimals than 4.
  const decimals = Math.min(12, Math.max(4, 4 - Math.floor(Math.log10(abs))));
  return n.toFixed(decimals);
}

function printTable(result: RadarResult): void {
  console.log(`Perp Funding Radar (${result.fetchedAt})`);
  console.log("");

  const symW = Math.max(8, ...result.snapshots.map((s) => s.symbol.length)) + 1;
  const conW = Math.max(16, ...result.snapshots.map((s) => s.contract.length)) + 1;
  const markW = Math.max(12, ...result.snapshots.map((s) => formatPrice(s.markPrice).length)) + 1;
  const header = [
    pad("SYMBOL", symW),
    pad("EXCHANGE", 13),
    pad("CONTRACT", conW),
    pad("INTERVAL", 9),
    pad("RATE", 12, true),
    pad("8H RATE", 12, true),
    pad("APR", 11, true),
    pad("MARK", markW, true),
  ].join(" ");
  console.log(header);
  console.log("-".repeat(header.length));

  for (const s of result.snapshots) {
    console.log(
      [
        pad(s.symbol, symW),
        pad(s.exchange, 13),
        pad(s.contract, conW),
        pad(`${s.intervalHours}h`, 9),
        pad(formatPct(s.fundingRate * 100, 4), 12, true),
        pad(formatPct((s.fundingRate8h ?? s.fundingRate) * 100, 4), 12, true),
        pad(formatPct(s.annualisedAprPct, 2), 11, true),
        pad(formatPrice(s.markPrice), markW, true),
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

  const missing = result.symbols.filter((sym) => !result.snapshots.some((s) => s.symbol === sym));
  if (missing.length) {
    console.log("");
    console.log(`No funding data for: ${missing.join(", ")}`);
  }

  if (result.errors.length) {
    console.log("");
    console.log("Skipped / unavailable venues:");
    for (const err of result.errors) {
      console.log(`  ${err.exchange}: ${err.message}`);
    }
  }
}


function formatBps(n: number): string {
  const sign = n >= 0 ? "+" : "";
  return sign + n.toFixed(2);
}

function printBasis(rows: BasisRow[]): void {
  console.log("");
  console.log("Spot-perp basis (perp mark vs spot last price on the same exchange):");
  console.log("");
  const symW = Math.max(8, ...rows.map((b) => b.symbol.length)) + 1;
  const perpW = Math.max(13, ...rows.map((b) => formatPrice(b.perpPrice).length)) + 1;
  const pairW = Math.max(12, ...rows.map((b) => b.spotPair.length)) + 1;
  const spotW = Math.max(13, ...rows.map((b) => formatPrice(b.spotPrice).length)) + 1;
  const header = [
    pad("SYMBOL", symW),
    pad("EXCHANGE", 13),
    pad("PERP", perpW, true),
    pad("SPOT PAIR", pairW),
    pad("SPOT", spotW, true),
    pad("BASIS BPS", 11, true),
    pad("ANN BASIS", 11, true),
  ].join(" ");
  console.log(header);
  console.log("-".repeat(header.length));
  for (const b of rows) {
    console.log(
      [
        pad(b.symbol, symW),
        pad(b.exchange, 13),
        pad(formatPrice(b.perpPrice), perpW, true),
        pad(b.spotPair, pairW),
        pad(formatPrice(b.spotPrice), spotW, true),
        pad(formatBps(b.basisBps), 11, true),
        pad(formatPct(b.basisAnnualisedPct, 2), 11, true),
      ].join(" ")
    );
  }
  if (rows.length === 0) console.log("  No basis rows: no venue returned both a perp and a spot price.");
}

async function runOnce(opts: CliOptions): Promise<void> {
  if (opts.basis) {
    const result = await fetchBasis({
      symbols: opts.symbols,
      exchanges: opts.exchanges,
      timeoutMs: opts.timeoutMs,
    });
    if (opts.json) {
      const { funding, ...rest } = result;
      console.log(JSON.stringify({ ...funding, ...rest }, null, 2));
    } else {
      printTable(result.funding);
      printBasis(result.basis);
    }
    return;
  }
  const result = await fetchFundingRadar({
    symbols: opts.symbols,
    exchanges: opts.exchanges,
    timeoutMs: opts.timeoutMs,
  });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printTable(result);
  }
}

async function main(): Promise<void> {
  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
  });

  const opts = parseArgs(process.argv.slice(2));
  if (opts.showHelp) {
    console.log(HELP_TEXT);
    return;
  }
  if (opts.showVersion) {
    console.log(VERSION);
    return;
  }

  await runOnce(opts);

  if (opts.watchSec > 0) {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    const scheduleNext = () => {
      if (stopped) return;
      timer = setTimeout(async () => {
        if (stopped) return;
        try {
          if (!opts.json) console.clear();
          await runOnce(opts);
        } catch (err) {
          console.error(formatError(err));
        }
        scheduleNext();
      }, opts.watchSec * 1000);
    };

    scheduleNext();
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(formatError(err));
    process.exit(err instanceof UsageError ? 2 : 1);
  });
}
