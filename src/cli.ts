#!/usr/bin/env node
import { fetchFundingStability, fundingStabilityToCsv, resolveStabilityRange, type FundingStabilityOptions } from "./stability.js";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  fetchFundingPositions, fundingPositionsToCsv, parseFundingPosition, validateFundingPositions,
  FundingPositionInputError, type FundingPosition, type FundingPositionOptions,
} from "./positions.js";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { ALL_EXCHANGES } from "./exchanges/index.js";
import { DEFAULT_SYMBOLS, fetchFundingRadar } from "./radar.js";
import { fetchBasis, type BasisRow } from "./basis.js";
import type { FundingSnapshot } from "./types.js";
import type { ExchangeId, RadarResult } from "./types.js";
import { normaliseSymbols } from "./symbols.js";
import { createFundingServer } from "./server.js";
import {
  analyseFundingRecordings, fundingRecordingToCsv, parseRecordingTime, FundingRecordingInputError,
  type FundingRecordingOptions, type FundingRecordingSummary,
} from "./recordings.js";
import { formatError } from "./errors.js";
import {
 createFundingMonitorState, evaluateFundingMonitor, loadFundingMonitorState,
 saveFundingMonitorState, recordFundingMonitor, FundingMonitorInputError,
 type FundingMonitorOptions, type FundingMonitorState,
} from "./monitor.js";
import {
  fetchFundingHistory, fundingHistoryToCsv, FundingHistoryInputError, resolveHistoryRange,
  type FundingHistoryOptions, type FundingHistoryResult,
} from "./history.js";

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
  stability?: FundingStabilityOptions;
  positionEstimate?: { options: FundingPositionOptions; file?: string };
  recording?: RecordingCliOptions;
  servePort?: number;
  host?: string;
  monitor?: FundingMonitorOptions;
  stateFile?: string;
  recordFile?: string;
  symbols: string[];
  exchanges?: ExchangeId[];
  json: boolean;
  basis: boolean;
  history?: Pick<FundingHistoryOptions, "days" | "start" | "end">;
  csv?: boolean;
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
  "  --history           Show settled funding history instead of live funding (default: 7 days)",
  "  --days <n>          History for the last N days (1 to 90; enables --history)",
  "  --start <time>      Inclusive history start: YYYY-MM-DD (UTC) or ISO date-time with zone",
  "  --end <time>        Inclusive history end: YYYY-MM-DD (UTC) or ISO date-time with zone",
  "  --csv               Export historical funding records as CSV (enables --history unless analysing a recording)",
  "  --stability         Analyse daily funding variability, sign changes and cross-exchange differences over full UTC days",
  "  --alert-funding <pct>  Notify when absolute annualised funding reaches this percentage",
  "  --alert-spread <pct>   Notify when the annualised cross-exchange spread reaches this value",
  "  --alert-reversals      Notify when funding changes between positive and negative",
  "  --state <file>         Save monitor state between runs",
  "  --record <file>        Append monitor snapshots and events to an NDJSON file",
  "  --analyse-recording <file>  Summarise an NDJSON recording offline; combine with --json or --csv",
  "  --max-gap <seconds> Maximum gap included in recorded time-weighted estimates (default: 300)",
  "  --watch <seconds>   Refresh continuously every N seconds (minimum 5; server default 30)",
  "  --serve <port>      Start the web dashboard, HTTP API and live event stream (0 chooses a port)",
  "  --host <address>    Server listening address (default: 127.0.0.1)",
  "  --position <spec>   Estimate funding for exchange:symbol:long|short:notional (repeatable)",
  "  --positions <file>  Read positions from a JSON array; supports --history, --json and --csv",
  "  --horizon <hours>   Projection period for position estimates (default 24)",
  "  --compare           Also estimate each position on other exchanges",
  "  --timeout <ms>      Per-exchange request timeout in milliseconds (default: 12000)",
  "  -v, --version       Print version number",
  "  -h, --help          Show this help text",
  "",
  "Examples:",
  "  perp-funding-radar BTC ETH SOL",
  "  perp-funding-radar BTC --exchanges=hyperliquid,binance,okx --json",
  "  perp-funding-radar ETH SOL --watch 30 --timeout 15000",
  "  perp-funding-radar BTC --history --days 30",
  "  perp-funding-radar BTC ETH SOL --serve 8787 --watch 30",
  "  perp-funding-radar BTC --start 2026-01-01 --end 2026-01-08 --csv",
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

export interface RecordingCliOptions extends FundingRecordingOptions {
  file: string;
}

export function parseArgs(argv: string[]): CliOptions {

  if (argv.includes("--stability") && !argv.includes("--help") && !argv.includes("-h")) {
    const values = new Map<string, string>();
    const flags = new Set<string>();
    const symbols: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg === "--stability" || arg === "--json" || arg === "--csv") {
        flags.add(arg);
      } else if (arg.startsWith("-")) {
        const eq = arg.indexOf("=");
        const flag = eq < 0 ? arg : arg.slice(0, eq);
        if (!["--exchanges", "--days", "--start", "--end", "--timeout"].includes(flag)) {
          throw new UsageError(arg + " cannot be used with --stability");
        }
        if (values.has(flag)) throw new UsageError("Repeated option: " + flag);
        const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
        if (!value || (eq < 0 && value.startsWith("--"))) throw new UsageError(flag + " requires a value");
        values.set(flag, value);
      } else {
        symbols.push(arg);
      }
    }
    if (flags.has("--json") && flags.has("--csv")) throw new UsageError("Use either --csv or --json, not both");
    const stability: FundingStabilityOptions = {};
    const normalised = normaliseSymbols(symbols);
    if (symbols.length && !normalised.length) throw new UsageError("No symbols specified");
    if (normalised.length) stability.symbols = normalised;
    const exchangeList = values.get("--exchanges");
    if (exchangeList !== undefined) stability.exchanges = parseExchangeList(exchangeList);
    const days = values.get("--days");
    if (days !== undefined) {
      if (!/^\d+$/.test(days)) throw new UsageError("--days must be an integer between 1 and 90");
      stability.days = Number(days);
    }
    if (values.has("--start")) stability.start = values.get("--start")!;
    if (values.has("--end")) stability.end = values.get("--end")!;
    let timeoutMs = 12_000;
    if (values.has("--timeout")) {
      timeoutMs = Number(values.get("--timeout"));
      if (!Number.isFinite(timeoutMs) || timeoutMs < 500) throw new UsageError("--timeout must be a number of milliseconds >= 500");
      stability.timeoutMs = timeoutMs;
    }
    try {
      resolveStabilityRange(stability);
    } catch (error) {
      throw new UsageError(formatError(error));
    }
    return {
      stability, symbols: normalised, ...(stability.exchanges ? { exchanges: stability.exchanges } : {}),
      json: flags.has("--json"), basis: false, ...(flags.has("--csv") ? { csv: true } : {}),
      watchSec: 0, timeoutMs, showHelp: false, showVersion: false,
    };
  }
  const hasPositions = argv.some((a) => /^--(position|positions|horizon|compare)(=|$)/.test(a));
  if (hasPositions && !argv.includes("--help") && !argv.includes("-h")) {
    const positions: FundingPosition[] = [];
    const values = new Map<string, string>();
    const flags = new Set<string>();
    try {
      for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        const eq = arg.indexOf("=");
        const flag = eq < 0 ? arg : arg.slice(0, eq);
        if (["--json", "--csv", "--history", "--compare"].includes(arg)) {
          flags.add(arg);
          continue;
        }
        if (!["--position", "--positions", "--horizon", "--exchanges", "--days", "--start", "--end", "--timeout"].includes(flag)) {
          throw new UsageError(arg + " cannot be used with position funding estimates; specify symbols inside each position");
        }
        const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
        if (!value || (eq < 0 && value.startsWith("--"))) throw new UsageError(flag + " requires a value");
        if (flag === "--position") {
          positions.push(parseFundingPosition(value));
        } else {
          if (values.has(flag)) throw new UsageError("Repeated option: " + flag);
          values.set(flag, value);
        }
      }
      if (flags.has("--json") && flags.has("--csv")) throw new UsageError("Use either --csv or --json, not both");
      const file = values.get("--positions");
      if (!file && positions.length === 0) throw new UsageError("Provide --position or --positions");
      const options: FundingPositionOptions = {
        positions,
        compare: flags.has("--compare"),
      };
      if (options.compare && values.has("--exchanges")) options.exchanges = parseExchangeList(values.get("--exchanges")!);
      else if (values.has("--exchanges")) throw new UsageError("--exchanges requires --compare when estimating positions");
      if (values.has("--horizon")) {
        const raw = values.get("--horizon")!;
        const h = Number(raw);
        if (!Number.isFinite(h) || h <= 0 || h > 8760) throw new UsageError("--horizon must be greater than 0 and no more than 8760 hours");
        options.horizonHours = h;
      }
      if (flags.has("--history") || ["--days", "--start", "--end"].some((f) => values.has(f))) {
        if (options.horizonHours !== undefined) throw new UsageError("--horizon cannot be used with historical funding");
        options.history = {};
        if (values.has("--days")) {
          const raw = values.get("--days")!;
          if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 90) throw new UsageError("--days must be an integer between 1 and 90");
          options.history.days = Number(raw);
        }
        if (values.has("--start")) options.history.start = values.get("--start")!;
        if (values.has("--end")) options.history.end = values.get("--end")!;
        try {
          resolveHistoryRange(options.history);
        } catch (error) {
          throw new UsageError(formatError(error));
        }
      }
      let timeoutMs = 12_000;
      if (values.has("--timeout")) {
        timeoutMs = Number(values.get("--timeout"));
        if (!Number.isFinite(timeoutMs) || timeoutMs < 500) throw new UsageError("--timeout must be a number of milliseconds >= 500");
        options.timeoutMs = timeoutMs;
      }
      if (!file) validateFundingPositions(positions);
      else if (positions.length) throw new UsageError("Use either --position or --positions, not both");
      return {
        positionEstimate: { options, ...(file ? { file } : {}) },
        symbols: [...new Set(positions.map((p) => p.symbol))],
        json: flags.has("--json"), basis: false,
        ...(flags.has("--csv") ? { csv: true } : {}),
        watchSec: 0, timeoutMs, showHelp: false, showVersion: false,
      };
    } catch (error) {
      if (error instanceof FundingPositionInputError) throw new UsageError(error.message);
      throw error;
    }
  }
  const hasRecording = argv.some((a) => /^--(analyse-recording|max-gap)(=|$)/.test(a));
  if (hasRecording && !argv.includes("--help") && !argv.includes("-h")) {
    const values = new Map<string, string>();
    const symbols: string[] = [];
    let json = false;
    let csv = false;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg === "--json") { json = true; continue; }
      if (arg === "--csv") { csv = true; continue; }
      if (arg.startsWith("-")) {
        const eq = arg.indexOf("=");
        const flag = eq < 0 ? arg : arg.slice(0, eq);
        if (!["--analyse-recording", "--max-gap", "--exchanges", "--start", "--end"].includes(flag)) {
          throw new UsageError(flag + " cannot be used with --analyse-recording");
        }
        if (values.has(flag)) throw new UsageError("Repeated option: " + flag);
        const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
        if (!value || (eq < 0 && value.startsWith("--"))) throw new UsageError(flag + " requires a value");
        values.set(flag, value);
      } else {
        symbols.push(arg);
      }
    }
    const file = values.get("--analyse-recording");
    if (!file) throw new UsageError("--max-gap requires --analyse-recording");
    if (json && csv) throw new UsageError("Use either --csv or --json, not both");
    const recording: RecordingCliOptions = { file };
    const filteredSymbols = normaliseSymbols(symbols);
    if (symbols.length && !filteredSymbols.length) throw new UsageError("No symbols specified");
    if (filteredSymbols.length) recording.symbols = filteredSymbols;
    const exchangeRaw = values.get("--exchanges");
    if (exchangeRaw !== undefined) recording.exchanges = parseExchangeList(exchangeRaw);
    try {
      const start = values.get("--start");
      const end = values.get("--end");
      if (start !== undefined) recording.start = start;
      if (end !== undefined) recording.end = end;
      const a = start !== undefined ? parseRecordingTime(start, "--start") : -Infinity;
      const b = end !== undefined ? parseRecordingTime(end, "--end", true) : Infinity;
      if (a > b) throw new FundingRecordingInputError("--start must not be after --end");
      const gap = values.get("--max-gap");
      if (gap !== undefined) {
        const n = Number(gap);
        if (!Number.isFinite(n) || n <= 0) throw new FundingRecordingInputError("--max-gap must be a positive finite number of seconds");
        recording.maxGapSec = n;
      }
    } catch (error) {
      throw new UsageError(formatError(error));
    }
    return {
      recording, symbols: filteredSymbols, exchanges: recording.exchanges,
      json, basis: false, ...(csv ? { csv: true } : {}),
      watchSec: 0, timeoutMs: 12_000, showHelp: false, showVersion: false,
    };
  }
  return parseLiveArgs(argv);
}

function parseLiveArgs(argv: string[]): CliOptions {
  const rawSymbols: string[] = [];
  let exchanges: ExchangeId[] | undefined;
  let json = false;
  let basis = false;
  let watchSec = 0;
  let history = false;
  let csv = false;
  const historyRange: NonNullable<CliOptions["history"]> = {};
  let timeoutMs = 12_000;
  let showHelp = false;
  let showVersion = false;
  const monitor: FundingMonitorOptions = {};
  let stateFile: string | undefined;
  let recordFile: string | undefined;
  let servePort: number | undefined;
  let host: string | undefined;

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
    } else if (arg === "--history") {
      history = true;
    } else if (arg === "--csv") {
      csv = true;
      history = true;
    } else if (/^--(days|start|end)(=|$)/.test(arg)) {
      const eq = arg.indexOf("=");
      const flag = eq === -1 ? arg : arg.slice(0, eq);
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (!value || (eq === -1 && value.startsWith("--"))) {
        throw new UsageError(flag + " requires a value");
      }
      history = true;
      if (flag === "--days") {
        if (!/^\d+$/.test(value)) throw new UsageError("--days must be an integer between 1 and 90");
        historyRange.days = Number(value);
      } else if (flag === "--start") {
        historyRange.start = value;
      } else {
        historyRange.end = value;
      }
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
    } else if (["--alert-funding", "--alert-spread", "--state", "--record"].some((flag) => arg === flag || arg.startsWith(flag + "="))) {
      const eq = arg.indexOf("=");
      const flag = eq < 0 ? arg : arg.slice(0, eq);
      const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
      if (!value || (eq < 0 && value.startsWith("-"))) throw new UsageError(flag + " requires a value");
      if (flag === "--state") stateFile = value;
      else if (flag === "--record") recordFile = value;
      else {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) throw new UsageError(flag + " must be a positive finite number");
        if (flag === "--alert-funding") monitor.fundingApr = n;
        else monitor.spreadApr = n;
      }
    } else if (/^--(serve|host)(=|$)/.test(arg)) {
      const eq = arg.indexOf("=");
      const flag = eq < 0 ? arg : arg.slice(0, eq);
      const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
      if (!value || (eq < 0 && value.startsWith("-"))) throw new UsageError(flag + " requires a value");
      if (flag === "--serve") {
        if (!/^\d+$/.test(value) || Number(value) > 65535) {
          throw new UsageError("--serve must be an integer port between 0 and 65535");
        }
        servePort = Number(value);
      } else {
        host = value;
      }
    } else if (arg === "--alert-reversals") {
      monitor.reversals = true;
    } else if (arg.startsWith("-")) {
      throw new UsageError(`Unknown option: ${arg}. Run with --help for usage.`);
    } else {
      // Base assets, contract names (BTCUSDT, BTC-USDT-SWAP, PF_XBTUSD) and comma lists.
      rawSymbols.push(arg);
    }
  }

  const monitoring = Object.keys(monitor).length > 0;
  if (host !== undefined && servePort === undefined) throw new UsageError("--host requires --serve");
  if (servePort !== undefined) {
    if (history || basis || csv || json || monitoring || stateFile || recordFile) {
      throw new UsageError("--serve provides live funding, basis and history; it cannot be combined with other output modes");
    }
    if (watchSec > 86_400) throw new UsageError("--watch cannot exceed 86400 seconds in server mode");
  }
  if (monitoring && (history || basis || csv)) {
    throw new UsageError("Monitoring cannot be combined with history, --basis or --csv");
  }
  if (!monitoring && (stateFile || recordFile)) {
    throw new UsageError("--state and --record require --alert-funding, --alert-spread or --alert-reversals");
  }
  if (stateFile && recordFile && resolve(stateFile) === resolve(recordFile)) {
    throw new UsageError("--state and --record must use different files");
  }
  if (history) {
    if (basis) throw new UsageError("History cannot be combined with --basis");
    if (csv && json) throw new UsageError("Use either --csv or --json, not both");
    try {
      resolveHistoryRange(historyRange);
    } catch (err) {
      throw new UsageError(formatError(err));
    }
  }

  return {
    ...(servePort !== undefined ? { servePort, host: host ?? "127.0.0.1" } : {}),
    ...(history ? { history: historyRange } : {}),
    ...(csv ? { csv: true } : {}),
    ...(monitoring ? { monitor, stateFile, recordFile } : {}),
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

function printHistory(result: FundingHistoryResult): void {
  console.log("Perp Funding History (" + result.start + " to " + result.end + ")");
  console.log("");
  const symW = Math.max(8, ...result.series.map((s) => s.symbol.length)) + 1;
  const conW = Math.max(18, ...result.series.map((s) => s.contract.length)) + 1;
  const pct = (n: number | null) => n === null ? "-" : formatPct(n * 100, 4);
  const header = [
    pad("SYMBOL", symW), pad("EXCHANGE", 13), pad("CONTRACT", conW),
    pad("ROWS", 6, true), pad("CUMULATIVE", 12, true), pad("APR", 11, true),
    pad("MIN", 12, true), pad("MAX", 12, true), pad("STATUS", 10),
  ].join(" ");
  console.log(header);
  console.log("-".repeat(header.length));
  for (const s of result.series) {
    console.log([
      pad(s.symbol, symW), pad(s.exchange, 13), pad(s.contract, conW),
      pad(String(s.entries.length), 6, true), pad(pct(s.cumulativeFundingRate), 12, true),
      pad(formatPct(s.annualisedAprPct, 2), 11, true),
      pad(pct(s.minFundingRate), 12, true), pad(pct(s.maxFundingRate), 12, true),
      pad(s.complete ? "complete" : "incomplete", 10),
    ].join(" "));
  }
  const missing = result.symbols.filter((sym) => !result.series.some((s) => s.symbol === sym));
  if (missing.length) {
    console.log("");
    console.log("No funding history for: " + missing.join(", "));
  }
  if (result.errors.length) {
    console.log("");
    console.log("Skipped / incomplete venues:");
    for (const err of result.errors) console.log("  " + err.exchange + ": " + err.message);
  }
}

let monitorState: FundingMonitorState | undefined;

async function runMonitor(opts: CliOptions, options: FundingMonitorOptions): Promise<void> {
  try {
    monitorState ??= opts.stateFile
      ? await loadFundingMonitorState(opts.stateFile, options)
      : createFundingMonitorState(options);
  } catch (error) {
    if (error instanceof FundingMonitorInputError) throw new UsageError(error.message);
    throw error;
  }
  const result = await fetchFundingRadar({
    symbols: opts.symbols, exchanges: opts.exchanges, timeoutMs: opts.timeoutMs,
  });
  if (!result.snapshots.length) {
    throw new Error("No funding data returned; monitor state was not changed. " +
      result.errors.map((e) => e.exchange + ": " + e.message).join("; "));
  }
  const evaluated = evaluateFundingMonitor(result, monitorState, options);
  if (opts.recordFile) await recordFundingMonitor(opts.recordFile, result, evaluated.events);
  if (opts.stateFile) await saveFundingMonitorState(opts.stateFile, evaluated.state);
  monitorState = evaluated.state;
  if (opts.json) {
    console.log(JSON.stringify({
      fetchedAt: result.fetchedAt,
      events: evaluated.events,
      active: Object.values(evaluated.state.active),
      errors: result.errors,
    }));
  } else {
    console.log(result.fetchedAt + ": " + evaluated.events.length + " funding event(s), " +
      Object.keys(evaluated.state.active).length + " active condition(s)");
    for (const event of evaluated.events) console.log("  [" + event.type + "] " + event.message);
    for (const error of result.errors) console.error("  " + error.exchange + ": " + error.message);
  }
}

async function runOnce(opts: CliOptions): Promise<void> {
  if (opts.recording) {
    const { file, ...filters } = opts.recording;
    let result: FundingRecordingSummary;
    try {
      result = await analyseFundingRecordings(file, filters);
    } catch (error) {
      if (error instanceof FundingRecordingInputError) throw new UsageError(error.message);
      throw error;
    }
    if (opts.csv) process.stdout.write(fundingRecordingToCsv(result));
    else if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log("Recorded funding (" + (result.firstObservedAt ?? "no data") + " to " +
        (result.lastObservedAt ?? "no data") + "), " + result.polls + " poll(s)");
      if (result.markets.length) {
        const columns = ["SYMBOL", "EXCHANGE", "CONTRACT", "POLLS", "MEAN APR", "TIME-WTD APR", "MIN APR", "MAX APR", "CHANGE", "REVERSALS", "GAPS"];
        const data = result.markets.map((m) => [
          m.symbol, m.exchange, m.contract, String(m.observations), formatPct(m.meanAprPct, 2),
          m.timeWeightedAprPct === null ? "-" : formatPct(m.timeWeightedAprPct, 2),
          formatPct(m.minAprPct, 2), formatPct(m.maxAprPct, 2), formatPct(m.changeAprPct, 2),
          String(m.reversals), String(m.gapCount),
        ]);
        const widths = columns.map((c, i) => Math.max(c.length, ...data.map((r) => r[i]!.length)));
        for (const row of [columns, ...data]) console.log(row.map((v, i) => pad(v, widths[i]!)).join("  ").trimEnd());
      } else console.log("No matching recorded funding data.");
      if (result.spreads.length) {
        console.log("");
        for (const s of result.spreads) {
          console.log(s.symbol + " spread: mean " + s.meanAprSpreadPct.toFixed(2) +
            ", maximum " + s.maxAprSpreadPct.toFixed(2) + " annualised percentage points (" + s.maxObservedAt + ")");
        }
      }
      console.log("");
      console.log("Recorded alerts: " + result.events.triggered + " triggered, " +
        result.events.resolved + " resolved, " + result.events.reversal + " reversal(s).");
      for (const e of result.venueErrors) console.log("  " + e.exchange + ": " + e.count + " failed poll(s)");
    }
    if (!opts.json) for (const warning of result.warnings) console.error("Warning: " + warning);
    return;
  }
  if (opts.monitor) return runMonitor(opts, opts.monitor);
  if (opts.history) {
    let result: FundingHistoryResult;
    try {
      result = await fetchFundingHistory({
        symbols: opts.symbols, exchanges: opts.exchanges, timeoutMs: opts.timeoutMs, ...opts.history,
      });
    } catch (err) {
      if (err instanceof FundingHistoryInputError) throw new UsageError(err.message);
      throw err;
    }
    if (opts.csv) {
      process.stdout.write(fundingHistoryToCsv(result));
      for (const err of result.errors) console.error(err.exchange + ": " + err.message);
    } else if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printHistory(result);
    }
    return;
  }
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

if (opts.stability) {
    const report = await fetchFundingStability(opts.stability);
    for (const error of report.errors) console.error("Warning: " + error.exchange + ": " + error.message);
    for (const warning of report.warnings) console.error("Warning: " + warning);
    if (!report.complete) process.exitCode = 1;
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (opts.csv) {
      process.stdout.write(fundingStabilityToCsv(report));
    } else {
      const pct = (v: number | null): string => v === null ? "-" : (v * 100).toFixed(4) + "%";
      const num = (v: number | null): string => v === null ? "-" : v.toFixed(2);
      const print = (rows: string[][]): void => {
        const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
        for (const row of rows) console.log(row.map((v, i) => v.padEnd(widths[i]!)).join("  ").trimEnd());
      };
      console.log("Funding stability: " + report.start + " to " + report.end + " (end exclusive)");
      print([
        ["SYMBOL", "EXCHANGE", "DAYS", "MEAN DAILY", "DAILY STD DEV", "APR %", "+ DAYS", "- DAYS", "CHANGES", "+ STREAK", "- STREAK"],
        ...report.markets.map((m) => [
          m.symbol, m.exchange, m.observedDays + "/" + report.days, pct(m.meanDailyFundingRate),
          pct(m.dailyStandardDeviation), num(m.annualisedAprPct), String(m.positiveDays),
          String(m.negativeDays), String(m.signChanges), String(m.longestPositiveStreak), String(m.longestNegativeStreak),
        ]),
      ]);
      console.log("");
      console.log("Cross-exchange differences (first exchange minus second)");
      const pairs = report.pairs.slice(0, 20);
      print([
        ["SYMBOL", "FIRST", "SECOND", "DAYS", "DIFFERENCE APR %", "CONSISTENCY %", "CHANGES", "CORRELATION"],
        ...pairs.map((p) => [
          p.symbol, p.firstExchange, p.secondExchange, String(p.commonDays), num(p.annualisedDifferencePct),
          num(p.directionalConsistencyPct), String(p.signChanges), num(p.correlation),
        ]),
      ]);
      if (pairs.length < report.pairs.length) console.log("Showing 20 of " + report.pairs.length + " pairs. Use --json to show all pairs.");
    }
    return;
  }

  if (opts.positionEstimate) {
    try {
      const { options, file } = opts.positionEstimate;
      if (file) {
        let input: unknown;
        try {
          input = JSON.parse(await readFile(file, "utf8"));
        } catch (error) {
          throw new UsageError("Could not read positions file " + file + ": " + formatError(error));
        }
        options.positions = validateFundingPositions(input as FundingPosition[]);
      }
      const report = await fetchFundingPositions(options);
      for (const error of report.errors) console.error("Warning: " + error.exchange + ": " + error.message);
      for (const warning of report.warnings) console.error("Warning: " + warning);
      if (!report.complete) process.exitCode = 1;
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else if (opts.csv) {
        process.stdout.write(fundingPositionsToCsv(report));
      } else {
        console.log(report.mode === "history"
          ? "Estimated funding from settled rates: " + report.start + " to " + report.end
          : "Estimated funding at current rates over " + report.horizonHours + " hours");
        const rows: string[][] = [["POSITION", "EXCHANGE", "SYMBOL", "SIDE", "NOTIONAL", "ESTIMATED FUNDING", "NEXT SETTLEMENT (UTC)"]];
        const amount = (n: number | null): string => n === null ? "unavailable" : n.toFixed(4);
        report.positions.forEach((p, i) => {
          [p.estimate, ...p.alternatives].forEach((e, j) => {
            rows.push([String(i + 1) + (j ? " (compare)" : ""), e.exchange, p.symbol, p.side, p.notional.toFixed(2), amount(e.estimatedFunding), e.nextFundingTime ?? "-"]);
          });
        });
        const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
        for (const row of rows) console.log(row.map((v, i) => v.padEnd(widths[i]!)).join("  ").trimEnd());
        console.log("");
        console.log("Net estimated funding: " + report.netEstimatedFunding.toFixed(4) +
          " (received " + report.totalReceived.toFixed(4) + ", paid " + report.totalPaid.toFixed(4) + ")");
        console.log("Positive amounts are received; negative amounts are paid. Amounts are in quote currency and assume constant position values.");
        if (!report.complete) console.log("Some data is missing or incomplete; totals include available position estimates only and exclude comparison rows.");
      }
    } catch (error) {
      if (error instanceof FundingPositionInputError) throw new UsageError(error.message);
      throw error;
    }
    return;
  }

  if (opts.servePort !== undefined) {
    const app = createFundingServer({
      symbols: opts.symbols, exchanges: opts.exchanges, timeoutMs: opts.timeoutMs,
      intervalSec: opts.watchSec || 30,
    });
    const host = opts.host ?? "127.0.0.1";
    await new Promise<void>((done, reject) => {
      app.server.once("error", reject);
      app.server.listen(opts.servePort, host, () => {
        app.server.off("error", reject);
        done();
      });
    });
    app.server.on("error", (error) => {
      console.error(formatError(error));
      void app.close().finally(() => process.exit(1));
    });
    const address = app.server.address();
    const port = address && typeof address === "object" ? address.port : opts.servePort;
    const displayHost = host.includes(":") ? "[" + host + "]" : host;
    console.log("Perp Funding Radar dashboard: http://" + displayHost + ":" + port + "/");
    process.once("SIGINT", () => { void app.close(); });
    process.once("SIGTERM", () => { void app.close(); });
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
          if (!opts.json && !opts.csv && !opts.monitor) console.clear();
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
