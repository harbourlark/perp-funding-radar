import { ALL_EXCHANGES, EXCHANGE_FETCHERS, enrichPerpPrices } from "./exchanges/index.js";
import { formatError } from "./errors.js";
import { normaliseSymbols } from "./symbols.js";
import type {
  ExchangeError,
  ExchangeId,
  FundingSnapshot,
  RadarOptions,
  RadarResult,
  SymbolSpread,
} from "./types.js";

export const DEFAULT_SYMBOLS = ["BTC", "ETH", "SOL"];

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function toRate8h(rate: number, intervalHours: number): number {
  if (!(intervalHours > 0)) return rate;
  return Number((rate * (8 / intervalHours)).toFixed(10));
}

function dedupe<T>(items: readonly T[]): T[] {
  return Array.from(new Set(items));
}

export async function fetchFundingRadar(options: RadarOptions = {}): Promise<RadarResult> {
  const normalised = normaliseSymbols(options.symbols ?? []);
  const symbols = normalised.length > 0 ? normalised : [...DEFAULT_SYMBOLS];

  const exchanges: ExchangeId[] = options.exchanges?.length
    ? dedupe(options.exchanges)
    : [...ALL_EXCHANGES];

  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : 12_000;

  const settled = await Promise.allSettled(
    exchanges.map((ex) => withTimeout(EXCHANGE_FETCHERS[ex](symbols), timeoutMs, ex))
  );

  const snapshots: FundingSnapshot[] = [];
  const errors: ExchangeError[] = [];

  settled.forEach((res, idx) => {
    const ex = exchanges[idx]!;
    if (res.status === "fulfilled") {
      snapshots.push(...res.value.map((v) => ({ ...v, fundingRate8h: toRate8h(v.fundingRate, v.intervalHours) })));
    } else {
      errors.push({ exchange: ex, message: formatError(res.reason) });
    }
  });

  // Price enrichment is best effort and must not hold up the result past the timeout.
  await withTimeout(enrichPerpPrices(snapshots), timeoutMs, "perp price lookup").catch(() => undefined);

  snapshots.sort((a, b) => {
    if (a.symbol !== b.symbol) return symbols.indexOf(a.symbol) - symbols.indexOf(b.symbol);
    return b.annualisedAprPct - a.annualisedAprPct;
  });

  const spreads: SymbolSpread[] = [];
  for (const sym of symbols) {
    const rows = snapshots.filter((s) => s.symbol === sym);
    if (rows.length < 2) continue;
    const sorted = [...rows].sort((a, b) => b.annualisedAprPct - a.annualisedAprPct);
    const highest = sorted[0]!;
    const lowest = sorted[sorted.length - 1]!;
    spreads.push({
      symbol: sym,
      highest,
      lowest,
      aprSpreadPct: highest.annualisedAprPct - lowest.annualisedAprPct,
    });
  }

  return {
    fetchedAt: new Date().toISOString(),
    symbols,
    snapshots,
    spreads,
    errors,
  };
}
