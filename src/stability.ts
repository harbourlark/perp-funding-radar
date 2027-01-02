import {
  fetchFundingHistory, resolveHistoryRange, FundingHistoryInputError,
  type FundingHistoryOptions, type FundingHistoryResult, type FundingHistoryRange,
} from "./history.js";
import type { ExchangeError, ExchangeId } from "./types.js";

const DAY = 86_400_000;
const dateOf = (t: number): string => new Date(t).toISOString().slice(0, 10);

export type FundingStabilityOptions = FundingHistoryOptions;

export interface FundingStabilityMarket {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  observedDays: number;
  missingDays: string[];
  meanDailyFundingRate: number | null;
  medianDailyFundingRate: number | null;
  dailyStandardDeviation: number | null;
  annualisedAprPct: number | null;
  minDailyFundingRate: number | null;
  maxDailyFundingRate: number | null;
  p10DailyFundingRate: number | null;
  p90DailyFundingRate: number | null;
  positiveDays: number;
  negativeDays: number;
  zeroDays: number;
  signChanges: number;
  longestPositiveStreak: number;
  longestNegativeStreak: number;
  daily: { date: string; settlements: number; fundingRate: number | null }[];
  complete: boolean;
  warning?: string;
}

export interface FundingStabilityPair {
  symbol: string;
  firstExchange: ExchangeId;
  firstContract: string;
  secondExchange: ExchangeId;
  secondContract: string;
  commonDays: number;
  cumulativeDifference: number | null;
  meanDailyDifference: number | null;
  annualisedDifferencePct: number | null;
  dailyDifferenceStandardDeviation: number | null;
  firstHigherDays: number;
  secondHigherDays: number;
  equalDays: number;
  /** Percentage of nonzero common days on which the difference matched its overall cumulative direction. */
  directionalConsistencyPct: number | null;
  signChanges: number;
  correlation: number | null;
  complete: boolean;
}

export interface FundingStabilityReport {
  fetchedAt: string;
  /** Inclusive start of the first full UTC day. */
  start: string;
  /** Exclusive end after the last full UTC day. */
  end: string;
  days: number;
  symbols: string[];
  markets: FundingStabilityMarket[];
  pairs: FundingStabilityPair[];
  errors: ExchangeError[];
  warnings: string[];
  complete: boolean;
}

/** Resolve a range of full UTC days. Without custom boundaries, use days ending at today's 00:00 UTC. */
export function resolveStabilityRange(options: FundingStabilityOptions = {}, now = Date.now()): FundingHistoryRange {
  let requested: FundingHistoryRange;
  if (options.start === undefined && options.end === undefined) {
    requested = resolveHistoryRange({ ...options, end: Math.floor(now / DAY) * DAY }, now);
  } else {
    requested = resolveHistoryRange(options, now);
  }
  const start = Math.ceil(requested.start / DAY) * DAY;
  const end = Math.floor(requested.end / DAY) * DAY;
  if (end <= start) throw new FundingHistoryInputError("The stability range must contain at least one full UTC day");
  return { start, end };
}

function mean(values: readonly number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function deviation(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const m = mean(values)!;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1));
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (index - lo);
}

function correlation(a: readonly number[], b: readonly number[]): number | null {
  if (a.length < 2) return null;
  const ma = mean(a)!;
  const mb = mean(b)!;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! - ma;
    const y = b[i]! - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  if (aa === 0 || bb === 0) return null;
  return Math.max(-1, Math.min(1, ab / Math.sqrt(aa * bb)));
}

/** Analyse full UTC days. The report range is [start, end). */
export function analyseFundingStability(history: FundingHistoryResult, range?: FundingHistoryRange): FundingStabilityReport {
  const start = range?.start ?? Math.ceil(Date.parse(history.start) / DAY) * DAY;
  const end = range?.end ?? Math.floor(Date.parse(history.end) / DAY) * DAY;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start % DAY !== 0 || end % DAY !== 0 || end <= start) {
    throw new FundingHistoryInputError("The stability range must start and end at UTC midnight and contain at least one day");
  }
  const days = Math.round((end - start) / DAY);
  const warnings: string[] = [];

  const markets: FundingStabilityMarket[] = history.series.map((s) => {
    const unique = new Map<number, number>();
    let invalid = 0;
    for (const e of s.entries) {
      if (!Number.isFinite(e.time) || !Number.isFinite(e.fundingRate)) {
        invalid++;
        continue;
      }
      if (e.time >= start && e.time < end) unique.set(e.time, e.fundingRate);
    }
    const daily = Array.from({ length: days }, (_, i) => ({
      date: dateOf(start + i * DAY), settlements: 0, fundingRate: null as number | null,
    }));
    for (const [time, rate] of unique) {
      const d = daily[Math.floor((time - start) / DAY)]!;
      d.settlements++;
      d.fundingRate = (d.fundingRate ?? 0) + rate;
    }
    const values = daily.flatMap((d) => d.fundingRate === null ? [] : [d.fundingRate]);
    const sorted = [...values].sort((a, b) => a - b);
    let changes = 0, previous = 0, positive = 0, negative = 0, maxPositive = 0, maxNegative = 0;
    for (const d of daily) {
      if (d.fundingRate === null) {
        previous = 0;
        positive = 0;
        negative = 0;
        continue;
      }
      const sign = Math.sign(d.fundingRate);
      if (sign !== 0 && previous !== 0 && sign !== previous) changes++;
      if (sign !== 0) previous = sign;
      positive = sign > 0 ? positive + 1 : 0;
      negative = sign < 0 ? negative + 1 : 0;
      maxPositive = Math.max(maxPositive, positive);
      maxNegative = Math.max(maxNegative, negative);
    }
    const missingDays = daily.filter((d) => d.fundingRate === null).map((d) => d.date);
    const issues = [s.warning, missingDays.length ? missingDays.length + " UTC day(s) without funding records" : "", invalid ? "Ignored " + invalid + " invalid funding record(s)" : ""]
      .filter((v): v is string => Boolean(v));
    const complete = s.complete && !missingDays.length && !invalid;
    if (!complete) warnings.push(s.exchange + " " + s.contract + ": " + (issues.join("; ") || "Incomplete funding history"));
    const avg = mean(values);
    return {
      exchange: s.exchange, symbol: s.symbol, contract: s.contract,
      observedDays: values.length, missingDays,
      meanDailyFundingRate: avg,
      medianDailyFundingRate: percentile(sorted, 0.5),
      dailyStandardDeviation: deviation(values),
      annualisedAprPct: avg === null ? null : avg * 365 * 100,
      minDailyFundingRate: sorted[0] ?? null,
      maxDailyFundingRate: sorted[sorted.length - 1] ?? null,
      p10DailyFundingRate: percentile(sorted, 0.1),
      p90DailyFundingRate: percentile(sorted, 0.9),
      positiveDays: values.filter((v) => v > 0).length,
      negativeDays: values.filter((v) => v < 0).length,
      zeroDays: values.filter((v) => v === 0).length,
      signChanges: changes,
      longestPositiveStreak: maxPositive,
      longestNegativeStreak: maxNegative,
      daily, complete,
      ...(issues.length ? { warning: issues.join("; ") } : {}),
    };
  });

  const pairs: FundingStabilityPair[] = [];
  for (let i = 0; i < markets.length; i++) {
    for (let j = i + 1; j < markets.length; j++) {
      const a = markets[i]!, b = markets[j]!;
      if (a.symbol !== b.symbol || a.exchange === b.exchange) continue;
      const av: number[] = [], bv: number[] = [], diffs: number[] = [];
      let previous = 0, signChanges = 0;
      for (let d = 0; d < days; d++) {
        const x = a.daily[d]!.fundingRate, y = b.daily[d]!.fundingRate;
        if (x === null || y === null) {
          previous = 0;
          continue;
        }
        av.push(x);
        bv.push(y);
        const diff = x - y;
        diffs.push(diff);
        const sign = Math.sign(diff);
        if (sign && previous && sign !== previous) signChanges++;
        if (sign) previous = sign;
      }
      const total = diffs.length ? diffs.reduce((sum, v) => sum + v, 0) : null;
      const avg = mean(diffs);
      const higher = diffs.filter((v) => v > 0).length;
      const lower = diffs.filter((v) => v < 0).length;
      const nonzero = higher + lower;
      pairs.push({
        symbol: a.symbol,
        firstExchange: a.exchange, firstContract: a.contract,
        secondExchange: b.exchange, secondContract: b.contract,
        commonDays: diffs.length,
        cumulativeDifference: total,
        meanDailyDifference: avg,
        annualisedDifferencePct: avg === null ? null : avg * 365 * 100,
        dailyDifferenceStandardDeviation: deviation(diffs),
        firstHigherDays: higher,
        secondHigherDays: lower,
        equalDays: diffs.length - nonzero,
        directionalConsistencyPct: total === null || nonzero === 0 || total === 0
          ? null : (total > 0 ? higher : lower) / nonzero * 100,
        signChanges,
        correlation: correlation(av, bv),
        complete: a.complete && b.complete && diffs.length === days,
      });
    }
  }
  pairs.sort((a, b) => {
    if (a.annualisedDifferencePct === null) return b.annualisedDifferencePct === null ? 0 : 1;
    if (b.annualisedDifferencePct === null) return -1;
    return Math.abs(b.annualisedDifferencePct) - Math.abs(a.annualisedDifferencePct);
  });

  for (const symbol of history.symbols) {
    if (!markets.some((m) => m.symbol === symbol)) warnings.push("No funding history returned for " + symbol);
  }
  return {
    fetchedAt: history.fetchedAt,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    days,
    symbols: [...history.symbols],
    markets, pairs,
    errors: [...history.errors],
    warnings,
    complete: markets.length > 0 && markets.every((m) => m.complete) && history.errors.length === 0 &&
      history.symbols.every((sym) => markets.some((m) => m.symbol === sym)),
  };
}

export async function fetchFundingStability(
  options: FundingStabilityOptions = {},
  loader: typeof fetchFundingHistory = fetchFundingHistory,
  now = Date.now(),
): Promise<FundingStabilityReport> {
  const range = resolveStabilityRange(options, now);
  const { days: _days, start: _start, end: _end, ...rest } = options;
  // History endpoints use inclusive bounds. Exclude the settlement at the following midnight.
  const history = await loader({ ...rest, start: range.start, end: range.end - 1 });
  return analyseFundingStability(history, range);
}

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+@-]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Daily funding for each market, with empty rate fields for days without records. */
export function fundingStabilityToCsv(report: FundingStabilityReport): string {
  const lines: (string | number | boolean | null)[][] = [
    ["date", "exchange", "symbol", "contract", "settlements", "daily_funding_rate", "complete"],
  ];
  for (const m of report.markets) {
    for (const d of m.daily) lines.push([d.date, m.exchange, m.symbol, m.contract, d.settlements, d.fundingRate, m.complete]);
  }
  return lines.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}
