import { ALL_EXCHANGES, EXCHANGE_FETCHERS } from "./exchanges/index.js";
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
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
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

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

export async function fetchFundingRadar(options: RadarOptions = {}): Promise<RadarResult> {
  const symbols = (options.symbols?.length ? options.symbols : DEFAULT_SYMBOLS).map((s) =>
    s.trim().toUpperCase()
  );
  const exchanges: readonly ExchangeId[] = options.exchanges?.length
    ? options.exchanges
    : ALL_EXCHANGES;
  const timeoutMs = options.timeoutMs ?? 12_000;

  const settled = await Promise.allSettled(
    exchanges.map((ex) => withTimeout(EXCHANGE_FETCHERS[ex](symbols), timeoutMs, ex))
  );

  const snapshots: FundingSnapshot[] = [];
  const errors: ExchangeError[] = [];

  settled.forEach((res, idx) => {
    const ex = exchanges[idx]!;
    if (res.status === "fulfilled") {
      snapshots.push(...res.value);
    } else {
      errors.push({ exchange: ex, message: formatError(res.reason) });
    }
  });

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
