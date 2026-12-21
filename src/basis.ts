import { ALL_EXCHANGES } from "./exchanges/index.js";
import { SPOT_FETCHERS, type SpotPrice } from "./spot.js";
import { fetchFundingRadar } from "./radar.js";
import type { ExchangeError, ExchangeId, FundingSnapshot, RadarOptions } from "./types.js";

export interface BasisRow {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  /** Perpetual mark price, falling back to the index price when the venue omits mark. */
  perpPrice: number;
  perpPriceSource: "mark" | "index";
  spotPair: string;
  spotPrice: number;
  spotQuote: string;
  /** (perp - spot) / spot * 10000. Positive means the perp trades above spot. */
  basisBps: number;
  /** basisBps / 10000 * 365 * 100, a simple annualisation that ignores compounding and costs. */
  basisAnnualisedPct: number;
}

export interface BasisResult {
  fetchedAt: string;
  symbols: string[];
  basis: BasisRow[];
  errors: ExchangeError[];
}

function round(v: number, dp: number): string | number {
  return Number(v.toFixed(dp));
}

export function computeBasis(
  snapshots: FundingSnapshot[],
  spots: SpotPrice[],
): BasisRow[] {
  const spotByKey = new Map<string, SpotPrice>();
  for (const s of spots) spotByKey.set(s.exchange + ":" + s.symbol, s);
  const rows: BasisRow[] = [];
  for (const snap of snapshots) {
    const spot = spotByKey.get(snap.exchange + ":" + snap.symbol);
    if (!spot) continue;
    const perp = snap.markPrice ?? snap.indexPrice;
    if (perp === undefined || !(perp > 0) || !(spot.price > 0)) continue;
    const bps = ((perp - spot.price) / spot.price) * 10_000;
    rows.push({
      exchange: snap.exchange,
      symbol: snap.symbol,
      contract: snap.contract,
      perpPrice: perp,
      perpPriceSource: snap.markPrice !== undefined ? "mark" : "index",
      spotPair: spot.pair,
      spotPrice: spot.price,
      spotQuote: spot.quote,
      basisBps: Number(round(bps, 2)),
      basisAnnualisedPct: Number(round((bps / 10_000) * 365 * 100, 2)),
    });
  }
  return rows;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export async function fetchBasis(options: RadarOptions = {}): Promise<BasisResult & { funding: Awaited<ReturnType<typeof fetchFundingRadar>> }> {
  const radar = await fetchFundingRadar(options);
  const exchanges: ExchangeId[] = options.exchanges?.length ? options.exchanges : [...ALL_EXCHANGES];
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 12_000;
  const settled = await Promise.allSettled(
    exchanges.map((ex) => withTimeout(SPOT_FETCHERS[ex](radar.symbols), timeoutMs, ex + " spot")),
  );
  const spots: SpotPrice[] = [];
  const errors: ExchangeError[] = [...radar.errors];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") spots.push(...r.value);
    else errors.push({ exchange: exchanges[i]!, message: "spot: " + (r.reason instanceof Error ? r.reason.message : String(r.reason)) });
  });
  const basis = computeBasis(radar.snapshots, spots);
  basis.sort((a, b) => radar.symbols.indexOf(a.symbol) - radar.symbols.indexOf(b.symbol) || b.basisBps - a.basisBps);
  return { fetchedAt: new Date().toISOString(), symbols: radar.symbols, basis, errors, funding: radar };
}
