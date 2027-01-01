import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { ALL_EXCHANGES } from "./exchanges/index.js";
import { normaliseSymbols } from "./symbols.js";
import type { ExchangeId, FundingSnapshot } from "./types.js";

export class FundingRecordingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FundingRecordingInputError";
  }
}

export interface FundingRecordingOptions {
  symbols?: string[];
  exchanges?: ExchangeId[];
  /** Inclusive UTC date or ISO date-time with zone. */
  start?: string;
  /** Inclusive UTC date or ISO date-time with zone. A date covers the whole UTC day. */
  end?: string;
  /** Maximum seconds carried forward between observations of the same market. Default 300. */
  maxGapSec?: number;
}

export interface RecordedMarketSummary {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  firstObservedAt: string;
  lastObservedAt: string;
  observations: number;
  meanAprPct: number;
  timeWeightedAprPct: number | null;
  minAprPct: number;
  maxAprPct: number;
  firstAprPct: number;
  lastAprPct: number;
  changeAprPct: number;
  positiveObservations: number;
  negativeObservations: number;
  zeroObservations: number;
  reversals: number;
  coveredSeconds: number;
  gapCount: number;
  /** Estimated funding fraction from integrating observed rates, excluding gaps. */
  estimatedFundingRate: number;
}

export interface RecordedSpreadSummary {
  symbol: string;
  observations: number;
  meanAprSpreadPct: number;
  maxAprSpreadPct: number;
  maxObservedAt: string;
  lastAprSpreadPct: number;
}

export interface FundingRecordingSummary {
  files: string[];
  firstObservedAt: string | null;
  lastObservedAt: string | null;
  polls: number;
  duplicatePolls: number;
  pollsWithErrors: number;
  maxGapSec: number;
  venueErrors: { exchange: ExchangeId; count: number }[];
  events: { triggered: number; resolved: number; reversal: number };
  markets: RecordedMarketSummary[];
  spreads: RecordedSpreadSummary[];
  warnings: string[];
}

const obj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const exchangeId = (v: unknown): v is ExchangeId =>
  typeof v === "string" && ALL_EXCHANGES.some((e) => e === v);

export function parseRecordingTime(value: string, name: string, end = false): number {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const iso = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  const day = dateOnly ? value : iso?.[1];
  const parsed = Date.parse(dateOnly ? value + "T00:00:00Z" : value);
  const dayParsed = day ? Date.parse(day + "T00:00:00Z") : NaN;
  if (!day || !Number.isFinite(parsed) || !Number.isFinite(dayParsed) ||
      new Date(dayParsed).toISOString().slice(0, 10) !== day) {
    throw new FundingRecordingInputError(name + " must be a UTC date (YYYY-MM-DD) or ISO date-time with a zone");
  }
  return parsed + (dateOnly && end ? 86_399_999 : 0);
}

interface Accumulator {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  first: number;
  last: number;
  count: number;
  sum: number;
  min: number;
  max: number;
  firstApr: number;
  lastApr: number;
  positive: number;
  negative: number;
  zero: number;
  reversals: number;
  direction: number;
  covered: number;
  gaps: number;
  weighted: number;
}

/** Analyse NDJSON recordings without making exchange requests. Files are read as streams. */
export async function analyseFundingRecordings(
  files: string | readonly string[],
  options: FundingRecordingOptions = {},
): Promise<FundingRecordingSummary> {
  const paths = typeof files === "string" ? [files] : [...files];
  if (!paths.length) throw new FundingRecordingInputError("Provide at least one recording file");
  const maxGapSec = options.maxGapSec ?? 300;
  if (!finite(maxGapSec) || maxGapSec <= 0) {
    throw new FundingRecordingInputError("maxGapSec must be a positive finite number");
  }
  const start = options.start !== undefined ? parseRecordingTime(options.start, "start") : -Infinity;
  const end = options.end !== undefined ? parseRecordingTime(options.end, "end", true) : Infinity;
  if (start > end) throw new FundingRecordingInputError("start must not be after end");
  const symbols = new Set(normaliseSymbols(options.symbols ?? []));
  const exchanges = new Set(options.exchanges ?? []);
  for (const e of exchanges) {
    if (!exchangeId(e)) throw new FundingRecordingInputError("Unknown exchange: " + e);
  }
  const symbolMatch = (s: string): boolean => symbols.size === 0 || symbols.has(s);
  const exchangeMatch = (e: ExchangeId): boolean => exchanges.size === 0 || exchanges.has(e);

  const markets = new Map<string, Accumulator>();
  const spreads = new Map<string, Omit<RecordedSpreadSummary, "meanAprSpreadPct"> & { sum: number }>();
  const venueErrors = new Map<ExchangeId, number>();
  const events = { triggered: 0, resolved: 0, reversal: 0 };
  const warnings: string[] = [];
  let polls = 0;
  let duplicatePolls = 0;
  let pollsWithErrors = 0;
  let firstObserved: number | undefined;
  let lastObserved: number | undefined;
  let previousRaw: Record<string, unknown> | undefined;
  let previousTime: number | undefined;

  // Read files in the order supplied. Concatenated or rotated recordings must be chronological.
  for (const file of paths) {
    const stream = createReadStream(file, { encoding: "utf8" });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let lineNumber = 0;
    let pending: { text: string; line: number } | undefined;

    const processLine = (text: string, line: number, final: boolean): void => {
      if (!text.trim()) return;
      const location = file + ":" + line;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        if (final && file === paths[paths.length - 1]) {
          warnings.push(location + ": ignored an incomplete final line; the recording may still be being written");
          return;
        }
        throw new FundingRecordingInputError(location + ": invalid JSON");
      }
      const bad = (message: string): never => {
        throw new FundingRecordingInputError(location + ": " + message);
      };
      if (!obj(raw) || typeof raw.fetchedAt !== "string" || !Array.isArray(raw.snapshots)) {
        return bad("expected a recorded funding result with fetchedAt and snapshots");
      }
      const time = Date.parse(raw.fetchedAt);
      if (!Number.isFinite(time)) return bad("invalid fetchedAt");
      if (previousTime !== undefined && time < previousTime) {
        return bad("recordings are not in chronological order; supply files from oldest to newest");
      }
      const previous = previousRaw;
      previousTime = time;
      previousRaw = raw;
      if (previous && previous.fetchedAt === raw.fetchedAt &&
          JSON.stringify(previous.snapshots) === JSON.stringify(raw.snapshots)) {
        duplicatePolls++;
        return;
      }
      if (time < start || time > end) return;

      const rows: FundingSnapshot[] = [];
      const seen = new Set<string>();
      for (const s of raw.snapshots) {
        if (!obj(s) || !exchangeId(s.exchange) || typeof s.symbol !== "string" ||
            typeof s.contract !== "string" || !finite(s.annualisedAprPct) ||
            !finite(s.fundingRate) || !finite(s.intervalHours) || s.intervalHours <= 0) {
          return bad("invalid funding snapshot");
        }
        if (!symbolMatch(s.symbol) || !exchangeMatch(s.exchange)) continue;
        const key = JSON.stringify([s.exchange, s.symbol, s.contract]);
        if (seen.has(key)) return bad("duplicate market in one poll");
        seen.add(key);
        rows.push({
          exchange: s.exchange, symbol: s.symbol, contract: s.contract,
          fundingRate: s.fundingRate, intervalHours: s.intervalHours,
          annualisedAprPct: s.annualisedAprPct,
        });
      }

      let hadError = false;
      if (raw.errors !== undefined && !Array.isArray(raw.errors)) return bad("invalid errors");
      for (const error of Array.isArray(raw.errors) ? raw.errors : []) {
        if (!obj(error) || !exchangeId(error.exchange)) return bad("invalid exchange error");
        if (exchangeMatch(error.exchange)) {
          hadError = true;
          venueErrors.set(error.exchange, (venueErrors.get(error.exchange) ?? 0) + 1);
        }
      }

      if (raw.events !== undefined && !Array.isArray(raw.events)) return bad("invalid events");
      for (const event of Array.isArray(raw.events) ? raw.events : []) {
        if (!obj(event) || typeof event.symbol !== "string" ||
            (event.type !== "triggered" && event.type !== "resolved" && event.type !== "reversal")) {
          return bad("invalid funding event");
        }
        if (!symbolMatch(event.symbol)) continue;
        if (event.exchange !== undefined) {
          if (!exchangeId(event.exchange)) return bad("invalid event exchange");
          if (!exchangeMatch(event.exchange)) continue;
        }
        events[event.type]++;
      }

      polls++;
      if (hadError) pollsWithErrors++;
      firstObserved ??= time;
      lastObserved = time;

      for (const row of rows) {
        const key = JSON.stringify([row.exchange, row.symbol, row.contract]);
        const value = row.annualisedAprPct;
        const m = markets.get(key);
        if (!m) {
          markets.set(key, {
            exchange: row.exchange, symbol: row.symbol, contract: row.contract,
            first: time, last: time, count: 1, sum: value, min: value, max: value,
            firstApr: value, lastApr: value,
            positive: value > 0 ? 1 : 0, negative: value < 0 ? 1 : 0, zero: value === 0 ? 1 : 0,
            reversals: 0, direction: Math.sign(value), covered: 0, gaps: 0, weighted: 0,
          });
          continue;
        }
        const seconds = (time - m.last) / 1000;
        if (seconds <= maxGapSec) {
          m.covered += seconds;
          m.weighted += m.lastApr * seconds;
        } else {
          m.gaps++;
        }
        m.count++;
        m.sum += value;
        m.min = Math.min(m.min, value);
        m.max = Math.max(m.max, value);
        m.last = time;
        m.lastApr = value;
        if (value > 0) m.positive++;
        else if (value < 0) m.negative++;
        else m.zero++;
        const direction = Math.sign(value);
        if (direction !== 0) {
          if (m.direction !== 0 && direction !== m.direction) m.reversals++;
          m.direction = direction;
        }
      }

      const bySymbol = new Map<string, number[]>();
      for (const row of rows) {
        const values = bySymbol.get(row.symbol);
        if (values) values.push(row.annualisedAprPct);
        else bySymbol.set(row.symbol, [row.annualisedAprPct]);
      }
      for (const [symbol, values] of bySymbol) {
        if (values.length < 2) continue;
        const spread = Math.max(...values) - Math.min(...values);
        const at = new Date(time).toISOString();
        const s = spreads.get(symbol);
        if (!s) {
          spreads.set(symbol, {
            symbol, observations: 1, sum: spread, maxAprSpreadPct: spread,
            maxObservedAt: at, lastAprSpreadPct: spread,
          });
        } else {
          s.observations++;
          s.sum += spread;
          s.lastAprSpreadPct = spread;
          if (spread > s.maxAprSpreadPct) {
            s.maxAprSpreadPct = spread;
            s.maxObservedAt = at;
          }
        }
      }
    };

    try {
      for await (const text of lines) {
        lineNumber++;
        if (pending) processLine(pending.text, pending.line, false);
        pending = { text, line: lineNumber };
      }
      if (pending) {
        // Only tolerate an unterminated final line. A newline marks a completed record.
        const { open } = await import("node:fs/promises");
        const handle = await open(file, "r");
        let terminated = true;
        try {
          const size = (await handle.stat()).size;
          if (size > 0) {
            const buffer = Buffer.alloc(1);
            await handle.read(buffer, 0, 1, size - 1);
            terminated = buffer[0] === 10;
          }
        } finally {
          await handle.close();
        }
        processLine(pending.text, pending.line, !terminated);
      }
    } finally {
      lines.close();
      stream.destroy();
    }
  }

  const marketSummaries: RecordedMarketSummary[] = [...markets.values()].map((m) => ({
    exchange: m.exchange, symbol: m.symbol, contract: m.contract,
    firstObservedAt: new Date(m.first).toISOString(),
    lastObservedAt: new Date(m.last).toISOString(),
    observations: m.count,
    meanAprPct: m.sum / m.count,
    timeWeightedAprPct: m.covered > 0 ? m.weighted / m.covered : null,
    minAprPct: m.min, maxAprPct: m.max,
    firstAprPct: m.firstApr, lastAprPct: m.lastApr,
    changeAprPct: m.lastApr - m.firstApr,
    positiveObservations: m.positive, negativeObservations: m.negative, zeroObservations: m.zero,
    reversals: m.reversals,
    coveredSeconds: m.covered,
    gapCount: m.gaps,
    estimatedFundingRate: m.weighted / 100 / (365 * 24 * 3600),
  }));
  marketSummaries.sort((a, b) =>
    a.symbol.localeCompare(b.symbol) || ALL_EXCHANGES.indexOf(a.exchange) - ALL_EXCHANGES.indexOf(b.exchange) ||
    a.contract.localeCompare(b.contract));
  const gapCount = marketSummaries.reduce((n, m) => n + m.gapCount, 0);
  if (gapCount) warnings.push(gapCount + " market observation gap(s) exceeded " + maxGapSec + " seconds and were excluded from time-weighted estimates");

  return {
    files: paths,
    firstObservedAt: firstObserved !== undefined ? new Date(firstObserved).toISOString() : null,
    lastObservedAt: lastObserved !== undefined ? new Date(lastObserved).toISOString() : null,
    polls, duplicatePolls, pollsWithErrors, maxGapSec,
    venueErrors: [...venueErrors].map(([exchange, count]) => ({ exchange, count })),
    events, markets: marketSummaries,
    spreads: [...spreads.values()].map(({ sum, ...s }) => ({
      symbol: s.symbol, observations: s.observations, meanAprSpreadPct: sum / s.observations,
      maxAprSpreadPct: s.maxAprSpreadPct, maxObservedAt: s.maxObservedAt,
      lastAprSpreadPct: s.lastAprSpreadPct,
    })),
    warnings,
  };
}

export function fundingRecordingToCsv(summary: FundingRecordingSummary): string {
  const columns: (keyof RecordedMarketSummary)[] = [
    "exchange", "symbol", "contract", "firstObservedAt", "lastObservedAt", "observations",
    "meanAprPct", "timeWeightedAprPct", "minAprPct", "maxAprPct", "firstAprPct", "lastAprPct",
    "changeAprPct", "positiveObservations", "negativeObservations", "zeroObservations",
    "reversals", "coveredSeconds", "gapCount", "estimatedFundingRate",
  ];
  const cell = (v: string | number | null): string => {
    if (v === null) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [columns.join(","), ...summary.markets.map((m) => columns.map((c) => cell(m[c])).join(","))].join("\n") + "\n";
}
