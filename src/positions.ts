import { ALL_EXCHANGES } from "./exchanges/index.js";
import { fetchFundingRadar } from "./radar.js";
import { fetchFundingHistory, resolveHistoryRange, FundingHistoryInputError, type FundingHistoryOptions, type FundingHistoryResult } from "./history.js";
import { normaliseSymbols } from "./symbols.js";
import type { ExchangeError, ExchangeId, RadarResult } from "./types.js";

export class FundingPositionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FundingPositionInputError";
  }
}

export interface FundingPosition {
  exchange: ExchangeId;
  symbol: string;
  side: "long" | "short";
  /** Constant position value in the contract's quote currency. */
  notional: number;
}

export interface FundingPositionOptions {
  positions: FundingPosition[];
  /** Projection period in hours for live rates. Default 24. */
  horizonHours?: number;
  /** Also calculate each position on these or all 10 exchanges. */
  compare?: boolean;
  /** Comparison exchanges; position exchanges are always fetched. */
  exchanges?: ExchangeId[];
  history?: Pick<FundingHistoryOptions, "days" | "start" | "end">;
  timeoutMs?: number;
}

export interface FundingPositionEstimate {
  exchange: ExchangeId;
  contract: string | null;
  /** Positive amounts are received; negative amounts are paid. Null when data is missing. */
  estimatedFunding: number | null;
  nextSettlementFunding: number | null;
  nextFundingTime: string | null;
  scheduledSettlements: number | null;
  scheduledFunding: number | null;
  settlementCount: number | null;
  complete: boolean;
}

export interface FundingPositionRow extends FundingPosition {
  estimate: FundingPositionEstimate;
  alternatives: FundingPositionEstimate[];
}

export interface FundingPositionReport {
  mode: "live" | "history";
  fetchedAt: string;
  horizonHours: number | null;
  start: string | null;
  end: string | null;
  complete: boolean;
  /** Sum of available estimates. Negative values are net payments. */
  netEstimatedFunding: number;
  totalPaid: number;
  totalReceived: number;
  positions: FundingPositionRow[];
  byExchange: { exchange: ExchangeId; positions: number; available: number; netEstimatedFunding: number }[];
  errors: ExchangeError[];
  warnings: string[];
}

function fail(message: string): never {
  throw new FundingPositionInputError(message);
}

export function parseFundingPosition(value: string): FundingPosition {
  const parts = value.split(":").map((p) => p.trim());
  if (parts.length < 4) {
    return fail("A position must be exchange:symbol:long|short:notional, for example hyperliquid:BTC:long:10000");
  }
  const notional = parts[parts.length - 1]!;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(notional)) {
    return fail("Position notional must be a positive number: " + value);
  }
  return validateFundingPositions([{
    exchange: parts[0]!.toLowerCase() as ExchangeId,
    symbol: parts.slice(1, -2).join(":"),
    side: parts[parts.length - 2]!.toLowerCase() as FundingPosition["side"],
    notional: Number(notional),
  }])[0]!;
}

export function validateFundingPositions(input: readonly FundingPosition[]): FundingPosition[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) {
    return fail("Provide between 1 and 100 positions.");
  }
  return input.map((p, i) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) return fail("Position " + (i + 1) + " must be an object.");
    const exchange = typeof p.exchange === "string" ? p.exchange.trim().toLowerCase() as ExchangeId : p.exchange;
    if (!ALL_EXCHANGES.includes(exchange)) return fail("Unknown exchange for position " + (i + 1) + ": " + String(p.exchange));
    if (typeof p.symbol !== "string" || !p.symbol.trim() || p.symbol.includes(",")) {
      return fail("Position " + (i + 1) + " needs one symbol.");
    }
    if (p.side !== "long" && p.side !== "short") return fail("Position " + (i + 1) + " side must be long or short.");
    if (typeof p.notional !== "number" || !Number.isFinite(p.notional) || p.notional <= 0) {
      return fail("Position " + (i + 1) + " notional must be a positive finite number.");
    }
    return { exchange, symbol: normaliseSymbols([p.symbol])[0]!, side: p.side, notional: p.notional };
  });
}

function signed(p: FundingPosition, rate: number): number {
  const value = (p.side === "long" ? -1 : 1) * p.notional * rate;
  if (!Number.isFinite(value)) throw new FundingPositionInputError("Position notional produces a non-finite funding estimate.");
  return value === 0 ? 0 : value;
}

function missing(exchange: ExchangeId): FundingPositionEstimate {
  return {
    exchange, contract: null, estimatedFunding: null, nextSettlementFunding: null,
    nextFundingTime: null, scheduledSettlements: null, scheduledFunding: null,
    settlementCount: null, complete: false,
  };
}

function horizon(hours: number | undefined): number {
  const h = hours ?? 24;
  if (typeof h !== "number" || !Number.isFinite(h) || h <= 0 || h > 8760) {
    return fail("--horizon must be greater than 0 and no more than 8760 hours.");
  }
  return h;
}

function assemble(
  positions: FundingPosition[],
  meta: Pick<FundingPositionReport, "mode" | "fetchedAt" | "horizonHours" | "start" | "end" | "errors">,
  estimate: (p: FundingPosition, exchange: ExchangeId) => FundingPositionEstimate,
  alternatives: ExchangeId[] | undefined,
  warnings: string[] = [],
): FundingPositionReport {
  let totalPaid = 0;
  let totalReceived = 0;
  const rows = positions.map((p, i): FundingPositionRow => {
    const e = estimate(p, p.exchange);
    if (e.estimatedFunding === null) {
      warnings.push("Position " + (i + 1) + ": no funding data for " + p.symbol + " on " + p.exchange + ".");
    } else if (e.estimatedFunding < 0) {
      totalPaid -= e.estimatedFunding;
    } else {
      totalReceived += e.estimatedFunding;
    }
    return {
      ...p,
      estimate: e,
      alternatives: alternatives ? alternatives.filter((ex) => ex !== p.exchange).map((ex) => estimate(p, ex)) : [],
    };
  });
  for (const value of [totalPaid, totalReceived]) {
    if (!Number.isFinite(value)) throw new FundingPositionInputError("Funding totals exceed the supported numeric range.");
  }
  const byExchange = [...new Set(rows.map((r) => r.exchange))].map((exchange) => {
    const selected = rows.filter((r) => r.exchange === exchange);
    const available = selected.filter((r) => r.estimate.estimatedFunding !== null);
    return {
      exchange,
      positions: selected.length,
      available: available.length,
      netEstimatedFunding: available.reduce((n, r) => n + r.estimate.estimatedFunding!, 0),
    };
  });
  return {
    ...meta,
    complete: meta.errors.length === 0 && rows.every((r) => r.estimate.complete && r.alternatives.every((a) => a.complete)) && warnings.length === 0,
    netEstimatedFunding: totalReceived - totalPaid,
    totalPaid, totalReceived, positions: rows, byExchange, warnings,
  };
}

export function estimateFundingPositions(
  input: readonly FundingPosition[],
  data: RadarResult,
  options: { horizonHours?: number; compareExchanges?: ExchangeId[] } = {},
): FundingPositionReport {
  const positions = validateFundingPositions(input);
  const h = horizon(options.horizonHours);
  const now = Date.parse(data.fetchedAt);
  if (!Number.isFinite(now)) fail("Funding data has an invalid fetch time.");
  const warnings: string[] = [];
  return assemble(positions, {
    mode: "live", fetchedAt: data.fetchedAt, horizonHours: h, start: null, end: null, errors: data.errors,
  }, (p, exchange) => {
    const s = data.snapshots.find((x) => x.exchange === exchange && normaliseSymbols([x.symbol])[0] === p.symbol);
    if (!s || !Number.isFinite(s.fundingRate) || !Number.isFinite(s.intervalHours) || s.intervalHours <= 0) return missing(exchange);
    let nextFundingTime: string | null = null;
    let nextSettlementFunding: number | null = null;
    let scheduledSettlements: number | null = null;
    let scheduledFunding: number | null = null;
    if (s.nextFundingTime !== undefined && Number.isFinite(s.nextFundingTime) &&
        Number.isFinite(new Date(s.nextFundingTime).getTime()) && s.nextFundingTime > now) {
      const end = now + h * 3_600_000;
      nextFundingTime = new Date(s.nextFundingTime).toISOString();
      nextSettlementFunding = signed(p, s.fundingRate);
      scheduledSettlements = s.nextFundingTime <= end
        ? Math.floor((end - s.nextFundingTime) / (s.intervalHours * 3_600_000)) + 1 : 0;
      scheduledFunding = signed(p, s.fundingRate * scheduledSettlements);
    }
    return {
      exchange, contract: s.contract, estimatedFunding: signed(p, s.fundingRate * h / s.intervalHours),
      nextSettlementFunding, nextFundingTime, scheduledSettlements, scheduledFunding,
      settlementCount: null, complete: true,
    };
  }, options.compareExchanges, warnings);
}

export function estimateHistoricalFundingPositions(
  input: readonly FundingPosition[],
  data: FundingHistoryResult,
  options: { compareExchanges?: ExchangeId[] } = {},
): FundingPositionReport {
  const positions = validateFundingPositions(input);
  const warnings: string[] = [];
  for (const s of data.series) {
    if (!s.complete) warnings.push(s.exchange + " " + s.symbol + ": " + (s.warning ?? "funding history is incomplete."));
  }
  return assemble(positions, {
    mode: "history", fetchedAt: data.fetchedAt, horizonHours: null, start: data.start, end: data.end, errors: data.errors,
  }, (p, exchange) => {
    const s = data.series.find((x) => x.exchange === exchange && normaliseSymbols([x.symbol])[0] === p.symbol);
    if (!s || s.entries.length === 0) return missing(exchange);
    return {
      ...missing(exchange),
      contract: s.contract,
      estimatedFunding: signed(p, s.cumulativeFundingRate),
      settlementCount: s.entries.length,
      complete: s.complete,
    };
  }, options.compareExchanges, warnings);
}

export async function fetchFundingPositions(options: FundingPositionOptions): Promise<FundingPositionReport> {
  const positions = validateFundingPositions(options.positions);
  const h = horizon(options.horizonHours);
  if (options.exchanges?.some((e) => !ALL_EXCHANGES.includes(e))) fail("Unknown comparison exchange.");
  if (options.exchanges !== undefined && !options.compare) fail("--exchanges requires --compare when estimating positions.");
  if (options.history && options.horizonHours !== undefined) fail("--horizon cannot be used with historical funding.");
  if (options.history) {
    try {
      resolveHistoryRange(options.history);
    } catch (error) {
      if (error instanceof FundingHistoryInputError) throw new FundingPositionInputError(error.message);
      throw error;
    }
  }
  const compareExchanges = options.compare ? [...new Set(options.exchanges ?? ALL_EXCHANGES)] : undefined;
  const exchanges = [...new Set([...positions.map((p) => p.exchange), ...(compareExchanges ?? [])])];
  const symbols = [...new Set(positions.map((p) => p.symbol))];
  const query = {
    symbols, exchanges,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };
  if (options.history) {
    const data = await fetchFundingHistory({ ...query, ...options.history });
    return estimateHistoricalFundingPositions(positions, data, { compareExchanges });
  }
  const data = await fetchFundingRadar(query);
  return estimateFundingPositions(positions, data, { horizonHours: h, compareExchanges });
}

export function fundingPositionsToCsv(report: FundingPositionReport): string {
  const columns = ["position", "mode", "symbol", "side", "notional", "exchange", "alternative", "contract", "estimatedFunding", "nextFundingTime", "nextSettlementFunding", "scheduledSettlements", "scheduledFunding", "settlementCount", "complete"];
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+@-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [columns.join(",")];
  report.positions.forEach((p, i) => {
    [p.estimate, ...p.alternatives].forEach((e, j) => {
      const row: Record<string, unknown> = {
        position: i + 1, mode: report.mode, symbol: p.symbol, side: p.side,
        notional: p.notional, alternative: j > 0, ...e,
      };
      lines.push(columns.map((c) => cell(row[c])).join(","));
    });
  });
  return lines.join("\n") + "\n";
}
