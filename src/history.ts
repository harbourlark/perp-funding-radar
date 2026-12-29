import { RestClient as HyperliquidRest, type FundingHistory, type GetFundingHistoryRequest } from "@siebly/hyperliquid-api";
import { USDMClient as BinanceRest, type BasicSymbolPaginatedParams, type FundingRateHistory as BinanceHistory } from "binance";
import { RestClientV5 as BybitRest, type FundingRateHistoryResponseV5, type GetFundingRateHistoryParamsV5 } from "bybit-api";
import { RestClient as OkxRest, type FundingRateHistory as OkxHistory, type FundingRateRequest } from "okx-api";
import { RestClientV2 as BitgetRest, type FuturesHistoricalFundingRateV2 } from "bitget-api";
import { RestClient as GateRest, type GetFundingRatesReq } from "gateio-api";
import { FuturesClient as KucoinRest, type FuturesHistoricFundingRate, type GetFundingRatesRequest } from "kucoin-api";
import { DerivativesClient as KrakenRest, type FuturesHistoricalFundingRate as KrakenHistory } from "@siebly/kraken-api";
import { FuturesClient as HtxRest, type FuturesGetHistoricalFundingRateReq, type FuturesHistoricalFundingRate as HtxHistory } from "@siebly/htx-api";
import {
  CBAdvancedTradeGlobalClient,
  type AdvTradeGlobalGetFundingRateHistoryItem,
  type AdvTradeGlobalGetFundingRateHistoryRequest,
  type AdvTradeGlobalInstrument,
} from "coinbase-api";
import { ALL_EXCHANGES, EXCHANGE_FETCHERS } from "./exchanges/index.js";
import { formatError } from "./errors.js";
import { DEFAULT_SYMBOLS } from "./radar.js";
import { normaliseSymbols, splitHip3 } from "./symbols.js";
import type { ExchangeError, ExchangeId, RadarOptions } from "./types.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_PAGES = 100;
export const MAX_HISTORY_DAYS = 90;

export class FundingHistoryInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FundingHistoryInputError";
  }
}

/** Unix milliseconds, a UTC date (YYYY-MM-DD), or an ISO date-time with Z or an offset. */
export type HistoryTime = number | string;

export interface FundingHistoryOptions extends RadarOptions {
  /** Number of days ending at `end` (or now). Default 7. Cannot be combined with `start`. */
  days?: number;
  /** Inclusive start of the range. */
  start?: HistoryTime;
  /** Inclusive end of the range. Default: now. */
  end?: HistoryTime;
}

export interface FundingHistoryEntry {
  /** Settlement time in Unix milliseconds. */
  time: number;
  /** Relative funding rate as a decimal (0.0001 = 0.01%). */
  fundingRate: number;
  /** Hours since the previous known settlement, when that settlement is available. */
  intervalHours?: number;
}

export interface DailyFundingHistory {
  /** UTC calendar day. */
  date: string;
  count: number;
  cumulativeFundingRate: number;
}

export interface FundingHistorySeries {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  /** Oldest first. */
  entries: FundingHistoryEntry[];
  cumulativeFundingRate: number;
  /** Simple annualisation of the cumulative rate over the whole requested range, in percent. */
  annualisedAprPct: number;
  minFundingRate: number | null;
  maxFundingRate: number | null;
  positiveCount: number;
  negativeCount: number;
  zeroCount: number;
  daily: DailyFundingHistory[];
  /** False when a request failed, the venue retained less data, or pagination stopped early. */
  complete: boolean;
  warning?: string;
}

export interface FundingHistoryResult {
  fetchedAt: string;
  start: string;
  end: string;
  symbols: string[];
  series: FundingHistorySeries[];
  errors: ExchangeError[];
}

export interface FundingHistoryRange {
  start: number;
  end: number;
}

function parseTime(value: HistoryTime, name: string): number {
  const invalid = () => new FundingHistoryInputError(
    `${name} must be Unix milliseconds, a UTC date (YYYY-MM-DD), or an ISO date-time with Z or a UTC offset`,
  );
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0 || !Number.isFinite(new Date(value).getTime())) throw invalid();
    return value;
  }
  if (typeof value !== "string") throw invalid();
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(value);
  if (!match) throw invalid();
  const day = Date.parse(match[1]! + "T00:00:00Z");
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) throw invalid();
  const time = value.length === 10 ? day : Date.parse(value);
  if (!Number.isFinite(time) || time < 0) throw invalid();
  return time;
}

/** Validate and resolve the inclusive time range used by fetchFundingHistory(). */
export function resolveHistoryRange(options: FundingHistoryOptions = {}, now = Date.now()): FundingHistoryRange {
  const { days, start, end } = options;
  if (days !== undefined) {
    if (!Number.isInteger(days) || days < 1 || days > MAX_HISTORY_DAYS) {
      throw new FundingHistoryInputError(`days must be an integer between 1 and ${MAX_HISTORY_DAYS}`);
    }
    if (start !== undefined) throw new FundingHistoryInputError("Use either days or start, not both");
  }
  const endMs = end === undefined ? now : parseTime(end, "end");
  if (endMs > now) throw new FundingHistoryInputError("end must not be in the future");
  const startMs = start === undefined ? endMs - (days ?? 7) * DAY : parseTime(start, "start");
  if (startMs < 0 || startMs >= endMs) throw new FundingHistoryInputError("start must be before end");
  if (endMs - startMs > MAX_HISTORY_DAYS * DAY) {
    throw new FundingHistoryInputError(`The history range can cover at most ${MAX_HISTORY_DAYS} days`);
  }
  return { start: startMs, end: endMs };
}

function numeric(value: string | number | null | undefined): number {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return NaN;
  return Number(value);
}

function entry(time: string | number | undefined, rate: string | number | null | undefined): FundingHistoryEntry {
  return { time: numeric(time), fundingRate: numeric(rate) };
}

interface Context {
  cancelled: boolean;
}

interface Collector {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  rows: FundingHistoryEntry[];
  warning?: string;
}

function warn(c: Collector, message: string): void {
  c.warning ??= message;
}

function checkResponse(response: unknown, cancelled: Context): void {
  if (cancelled.cancelled) throw new Error("History request cancelled after timeout");
  if (!response || typeof response !== "object") throw new Error("Unexpected empty exchange response");
}

type Page = { rows: FundingHistoryEntry[]; done?: boolean };

function addPage(c: Collector, page: Page): void {
  if (!Array.isArray(page.rows)) throw new Error("Unexpected funding history response");
  for (const row of page.rows) c.rows.push(row);
}

function bounds(rows: FundingHistoryEntry[]): { oldest: number; newest: number } | undefined {
  let oldest = Infinity;
  let newest = -Infinity;
  for (const row of rows) {
    if (!Number.isFinite(row.time)) continue;
    oldest = Math.min(oldest, row.time);
    newest = Math.max(newest, row.time);
  }
  return oldest === Infinity ? undefined : { oldest, newest };
}

async function readPage(
  ctx: Context,
  c: Collector,
  load: () => Promise<Page>,
): Promise<Page> {
  if (ctx.cancelled) throw new Error("History request cancelled after timeout");
  const page = await load();
  if (ctx.cancelled) throw new Error("History request cancelled after timeout");
  addPage(c, page);
  return page;
}

async function forward(
  ctx: Context, c: Collector, range: FundingHistoryRange, size: number,
  load: (from: number) => Promise<Page>,
): Promise<void> {
  let cursor = range.start;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await readPage(ctx, c, () => load(cursor));
    if (page.rows.length === 0) return;
    const b = bounds(page.rows);
    if (!b) return;
    if (b.newest >= range.end || page.rows.length < size) return;
    if (b.newest < cursor) {
      warn(c, "Pagination made no progress");
      return;
    }
    cursor = b.newest + 1;
  }
  warn(c, `Stopped after ${MAX_PAGES} pages`);
}

async function backward(
  ctx: Context, c: Collector, range: FundingHistoryRange, size: number,
  load: (to: number) => Promise<Page>,
): Promise<void> {
  let cursor = range.end;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await readPage(ctx, c, () => load(cursor));
    if (page.rows.length === 0) return;
    const b = bounds(page.rows);
    if (!b) return;
    if (b.oldest <= range.start || page.rows.length < size) return;
    if (b.oldest > cursor) {
      warn(c, "Pagination made no progress");
      return;
    }
    cursor = b.oldest - 1;
  }
  warn(c, `Stopped after ${MAX_PAGES} pages`);
}

async function numbered(
  ctx: Context, c: Collector, range: FundingHistoryRange, size: number,
  load: (page: number) => Promise<Page>,
): Promise<void> {
  let previousOldest = Infinity;
  for (let i = 1; i <= MAX_PAGES; i++) {
    const page = await readPage(ctx, c, () => load(i));
    if (page.rows.length === 0 || page.done) return;
    const b = bounds(page.rows);
    if (!b) return;
    if (b.oldest <= range.start || page.rows.length < size) return;
    if (b.oldest >= previousOldest) {
      warn(c, "Pagination made no progress");
      return;
    }
    previousOldest = b.oldest;
  }
  warn(c, `Stopped after ${MAX_PAGES} pages`);
}

type Reader = (ctx: Context, c: Collector, range: FundingHistoryRange) => Promise<void>;
interface VenueSession {
  discover: (symbols: string[]) => Promise<{ symbol: string; contract: string }[]>;
  read: Reader;
}

function listed(exchange: ExchangeId) {
  return async (symbols: string[]) => {
    const wanted = exchange === "hyperliquid" ? symbols : symbols.filter((s) => !splitHip3(s));
    if (wanted.length === 0) return [];
    const snapshots = await EXCHANGE_FETCHERS[exchange](wanted);
    const seen = new Set<string>();
    return snapshots.filter((s) => {
      if (seen.has(s.symbol)) return false;
      seen.add(s.symbol);
      return true;
    }).map(({ symbol, contract }) => ({ symbol, contract }));
  };
}

function createSession(exchange: ExchangeId): VenueSession {
  switch (exchange) {
    case "hyperliquid": {
      const client = new HyperliquidRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => forward(ctx, c, r, 500, async (from) => {
          const params: GetFundingHistoryRequest = { coin: c.contract, startTime: from, endTime: r.end };
          const rows: FundingHistory[] = await client.getFundingHistory(params);
          return { rows: rows.map((x) => entry(x.time, x.fundingRate)) };
        }),
      };
    }
    case "binance": {
      const client = new BinanceRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => forward(ctx, c, r, 1000, async (from) => {
          const params: BasicSymbolPaginatedParams = { symbol: c.contract, startTime: from, endTime: r.end, limit: 1000 };
          const rows: BinanceHistory[] = await client.getFundingRateHistory(params);
          return { rows: rows.map((x) => entry(x.fundingTime, x.fundingRate)) };
        }),
      };
    }
    case "bybit": {
      const client = new BybitRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => backward(ctx, c, r, 200, async (to) => {
          const params: GetFundingRateHistoryParamsV5 = {
            category: "linear", symbol: c.contract, startTime: r.start, endTime: to, limit: 200,
          };
          const res = await client.getFundingRateHistory(params);
          checkResponse(res, ctx);
          if (res.retCode !== 0) throw new Error(res.retMsg);
          const rows: FundingRateHistoryResponseV5[] = res.result.list;
          return { rows: rows.map((x) => entry(x.fundingRateTimestamp, x.fundingRate)) };
        }),
      };
    }
    case "okx": {
      const client = new OkxRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => backward(ctx, c, r, 100, async (to) => {
          // OKX cursors are exclusive: after returns older rows, before returns newer rows.
          const params: FundingRateRequest = {
            instId: c.contract, after: String(to + 1), before: String(r.start - 1), limit: "100",
          };
          const rows: OkxHistory[] = await client.getFundingRateHistory(params);
          return {
            rows: rows.map((x) => entry(
              x.fundingTime,
              x.realizedRate !== undefined && x.realizedRate !== "" ? x.realizedRate : x.fundingRate,
            )),
          };
        }),
      };
    }
    case "bitget": {
      const client = new BitgetRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => numbered(ctx, c, r, 100, async (page) => {
          const params: Parameters<BitgetRest["getFuturesHistoricFundingRates"]>[0] = {
            symbol: c.contract, productType: "USDT-FUTURES", pageSize: "100", pageNo: String(page),
          };
          const res = await client.getFuturesHistoricFundingRates(params);
          checkResponse(res, ctx);
          if (res.code !== "00000") throw new Error(res.msg);
          const rows: FuturesHistoricalFundingRateV2[] = res.data;
          return { rows: rows.map((x) => entry(x.fundingTime, x.fundingRate)) };
        }),
      };
    }
    case "gateio": {
      const client = new GateRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => backward(ctx, c, r, 100, async (to) => {
          // Gate timestamps are whole seconds. Its maximum response is 100 rows.
          const params: GetFundingRatesReq = {
            settle: "usdt", contract: c.contract,
            from: Math.floor(r.start / 1000), to: Math.floor(to / 1000),
          };
          const rows: Awaited<ReturnType<GateRest["getFundingRates"]>> = await client.getFundingRates(params);
          return { rows: rows.map((x) => entry(x.t * 1000, x.r)) };
        }),
      };
    }
    case "kucoin": {
      const client = new KucoinRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => backward(ctx, c, r, 100, async (to) => {
          const params: GetFundingRatesRequest = { symbol: c.contract, from: r.start, to };
          const res = await client.getFundingRates(params);
          checkResponse(res, ctx);
          if (res.code !== "200000") throw new Error(formatError(res));
          const rows: FuturesHistoricFundingRate[] = res.data;
          return { rows: rows.map((x) => entry(x.timepoint, x.fundingRate)) };
        }),
      };
    }
    case "kraken": {
      const client = new KrakenRest();
      return {
        discover: listed(exchange),
        read: async (ctx, c, r) => {
          await readPage(ctx, c, async () => {
            const res = await client.getHistoricalFundingRates({ symbol: c.contract });
            checkResponse(res, ctx);
            const rows: KrakenHistory[] = res.rates;
            // fundingRate is an absolute amount; relativeFundingRate is the decimal rate.
            const mapped = rows.map((x) => entry(Date.parse(x.timestamp), x.relativeFundingRate));
            const selected = mapped.filter((x) => !Number.isFinite(x.time) || (x.time >= r.start && x.time <= r.end));
            let previous: FundingHistoryEntry | undefined;
            for (const x of mapped) {
              if (x.time < r.start && (!previous || x.time > previous.time)) previous = x;
            }
            if (previous) selected.push(previous);
            return { rows: selected };
          });
        },
      };
    }
    case "htx": {
      const client = new HtxRest();
      return {
        discover: listed(exchange),
        read: (ctx, c, r) => numbered(ctx, c, r, 50, async (page) => {
          const params: FuturesGetHistoricalFundingRateReq = {
            contract_code: c.contract, page_index: page, page_size: 50,
          };
          const res = await client.getLinearSwapHistoricalFundingRate(params);
          checkResponse(res, ctx);
          if (res.status && res.status !== "ok") throw new Error(formatError(res));
          const rows: HtxHistory[] = res.data.data;
          return {
            rows: rows.map((x) => entry(x.funding_time, x.funding_rate)),
            done: Number(res.data.total_page) > 0 && page >= Number(res.data.total_page),
          };
        }),
      };
    }
    case "coinbase": {
      const client = new CBAdvancedTradeGlobalClient();
      return {
        discover: async (symbols) => {
          const wanted = symbols.filter((s) => !splitHip3(s));
          if (wanted.length === 0) return [];
          const instruments: AdvTradeGlobalInstrument[] = await client.getInstruments({ currency: "any", kind: "future" });
          const out: { symbol: string; contract: string }[] = [];
          for (const symbol of wanted) {
            const candidates = instruments.filter((i) =>
              i.settlement_period === "perpetual" && i.is_active && i.base_currency.toUpperCase() === symbol,
            );
            const match = candidates.find((i) => i.instrument_name === `${symbol}_USDC-PERPETUAL`)
              ?? candidates.find((i) => i.instrument_name === `${symbol}-PERPETUAL`);
            if (match) out.push({ symbol, contract: match.instrument_name });
          }
          return out;
        },
        read: async (ctx, c, r) => {
          // Request at most 30 days at a time, newest window first.
          let to = r.end;
          while (to >= r.start) {
            const from = Math.max(r.start, to - 30 * DAY + 1);
            const page = await readPage(ctx, c, async () => {
              const params: AdvTradeGlobalGetFundingRateHistoryRequest = {
                instrument_name: c.contract, start_timestamp: from, end_timestamp: to,
              };
              const rows: AdvTradeGlobalGetFundingRateHistoryItem[] = await client.getFundingRateHistory(params);
              return { rows: rows.map((x) => entry(x.timestamp, x.interest_1h)) };
            });
            if (from === r.start) break;
            if (page.rows.length === 0) {
              warn(c, "Coinbase returned no funding history for part of the requested range");
              break;
            }
            to = from - 1;
          }
        },
      };
    }
  }
}

/** Summarise settled funding records for one contract. Both range boundaries are inclusive. */
export function summariseFundingHistory(
  market: Pick<FundingHistorySeries, "exchange" | "symbol" | "contract">,
  rows: readonly FundingHistoryEntry[],
  range: FundingHistoryRange,
  warning?: string,
): FundingHistorySeries {
  let issue = warning;
  const unique = new Map<number, FundingHistoryEntry>();
  for (const row of rows) {
    if (!Number.isFinite(row.time) || !Number.isFinite(new Date(row.time).getTime())) {
      issue ??= "Ignored a funding record with an invalid timestamp";
      continue;
    }
    if (!Number.isFinite(row.fundingRate)) {
      if (row.time >= range.start && row.time <= range.end) issue ??= "Ignored a funding record with an invalid rate";
      continue;
    }
    unique.set(row.time, { time: row.time, fundingRate: row.fundingRate });
  }
  const sorted = [...unique.values()].sort((a, b) => a.time - b.time);
  const entries: FundingHistoryEntry[] = [];
  const days = new Map<string, DailyFundingHistory>();
  let cumulative = 0;
  let positiveCount = 0;
  let negativeCount = 0;
  let zeroCount = 0;
  let min = Infinity;
  let max = -Infinity;

  sorted.forEach((row, i) => {
    if (row.time < range.start || row.time > range.end) return;
    const previous = sorted[i - 1];
    const item = { ...row };
    if (previous) {
      const hours = (row.time - previous.time) / HOUR;
      const nearest = Math.round(hours);
      item.intervalHours = Math.abs(hours - nearest) < 0.05 ? nearest : Number(hours.toFixed(4));
    }
    entries.push(item);
    cumulative += row.fundingRate;
    min = Math.min(min, row.fundingRate);
    max = Math.max(max, row.fundingRate);
    if (row.fundingRate > 0) positiveCount++;
    else if (row.fundingRate < 0) negativeCount++;
    else zeroCount++;

    const date = new Date(row.time).toISOString().slice(0, 10);
    const day = days.get(date) ?? { date, count: 0, cumulativeFundingRate: 0 };
    day.count++;
    day.cumulativeFundingRate += row.fundingRate;
    days.set(date, day);
  });

  const result: FundingHistorySeries = {
    exchange: market.exchange,
    symbol: market.symbol,
    contract: market.contract,
    entries,
    cumulativeFundingRate: cumulative,
    annualisedAprPct: cumulative * (365 * DAY / (range.end - range.start)) * 100,
    minFundingRate: entries.length ? min : null,
    maxFundingRate: entries.length ? max : null,
    positiveCount,
    negativeCount,
    zeroCount,
    daily: [...days.values()],
    complete: issue === undefined,
  };
  if (issue !== undefined) result.warning = issue;
  return result;
}

/**
 * Read public settled funding history through all 10 Siebly SDKs.
 * Coinbase history uses its global perpetual markets, which differ from the
 * perpetual-style futures used by the live snapshot.
 */
export async function fetchFundingHistory(options: FundingHistoryOptions = {}): Promise<FundingHistoryResult> {
  const range = resolveHistoryRange(options);
  const normalised = normaliseSymbols(options.symbols ?? []);
  const symbols = normalised.length ? normalised : [...DEFAULT_SYMBOLS];
  const exchanges = options.exchanges?.length ? [...new Set(options.exchanges)] : [...ALL_EXCHANGES];
  for (const ex of exchanges) {
    if (!ALL_EXCHANGES.includes(ex)) throw new FundingHistoryInputError(`Unknown exchange: ${ex}`);
  }
  const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : 12_000;

  const results = await Promise.all(exchanges.map(async (exchange) => {
    const ctx: Context = { cancelled: false };
    const collectors: Collector[] = [];
    const errors: ExchangeError[] = [];
    const finished = new Set<Collector>();

    const work = async (): Promise<void> => {
      try {
        const session = createSession(exchange);
        const markets = await session.discover(symbols);
        if (ctx.cancelled) return;
        for (const market of markets) collectors.push({ exchange, ...market, rows: [] });
        for (const c of collectors) {
          if (ctx.cancelled) return;
          try {
            await session.read(ctx, c, range);
          } catch (err) {
            if (ctx.cancelled) return;
            warn(c, formatError(err));
          }
          finished.add(c);
        }
      } catch (err) {
        if (!ctx.cancelled) errors.push({ exchange, message: formatError(err) });
      }
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const outcome = await Promise.race([work().then(() => "done" as const), timeout]);
    clearTimeout(timer);
    if (outcome === "timeout") {
      ctx.cancelled = true;
      const message = `${exchange} timed out after ${timeoutMs}ms`;
      errors.push({ exchange, message });
      for (const c of collectors) {
        if (!finished.has(c)) warn(c, message);
      }
    }

    const series: FundingHistorySeries[] = [];
    for (const c of collectors) {
      let warning = c.warning;
      // Coinbase's public history covers roughly the most recent month.
      // Detect a truncated window from an unusually late first or missing records.
      if (exchange === "coinbase" && !warning) {
        const times = c.rows.map((x) => x.time).filter(Number.isFinite);
        const first = times.length ? Math.min(...times) : Infinity;
        if (range.end - range.start > 2 * HOUR && first - range.start > 2 * HOUR) {
          warning = "Coinbase funding history does not cover the beginning of the requested range";
        }
      }
      if (warning && !(outcome === "timeout" && !finished.has(c))) {
        errors.push({ exchange, message: `${c.symbol}: ${warning}` });
      }
      if (c.rows.length === 0 && c.warning) continue;
      series.push(summariseFundingHistory(c, c.rows, range, warning));
    }
    return { series, errors };
  }));

  const series = results.flatMap((r) => r.series);
  series.sort((a, b) =>
    symbols.indexOf(a.symbol) - symbols.indexOf(b.symbol)
    || exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  return {
    fetchedAt: new Date().toISOString(),
    start: new Date(range.start).toISOString(),
    end: new Date(range.end).toISOString(),
    symbols,
    series,
    errors: results.flatMap((r) => r.errors),
  };
}

function csvCell(value: string | number | undefined): string {
  if (value === undefined) return "";
  const text = String(value);
  // Prevent spreadsheet formula interpretation of text supplied by a venue.
  const safe = typeof value === "string" && /^[=+@-]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

/** Export individual historical funding records as CSV, oldest first within each market. */
export function fundingHistoryToCsv(result: FundingHistoryResult): string {
  const lines = [
    ["exchange", "symbol", "contract", "time", "funding_rate", "interval_hours", "complete"].join(","),
  ];
  for (const s of result.series) {
    for (const e of s.entries) {
      lines.push([
        s.exchange, s.symbol, s.contract, new Date(e.time).toISOString(),
        e.fundingRate, e.intervalHours, String(s.complete),
      ].map(csvCell).join(","));
    }
  }
  return lines.join("\n") + "\n";
}
