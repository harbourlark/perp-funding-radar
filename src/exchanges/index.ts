import { RestClient as HyperliquidRest } from "@siebly/hyperliquid-api";
import { USDMClient as BinanceUsdmClient } from "binance";
import { RestClientV5 as BybitRest } from "bybit-api";
import { RestClient as OkxRest } from "okx-api";
import { RestClientV2 as BitgetRest } from "bitget-api";
import { RestClient as GateRest } from "gateio-api";
import { FuturesClient as KucoinFutures } from "kucoin-api";
import { DerivativesClient as KrakenDerivatives } from "@siebly/kraken-api";
import { FuturesClient as HtxFutures } from "@siebly/htx-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import type { ExchangeId, FundingSnapshot } from "../types.js";

export const ALL_EXCHANGES: readonly ExchangeId[] = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "gateio",
  "kucoin",
  "kraken",
  "htx",
  "coinbase",
] as const;

function toAprPct(rate: number, intervalHours: number): number {
  return rate * (24 / intervalHours) * 365 * 100;
}

function toNum(v: string | number | undefined | null): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeSymbol(sym: string): string {
  return sym.trim().toUpperCase();
}

export type ExchangeFetcher = (symbols: string[]) => Promise<FundingSnapshot[]>;

async function fetchHyperliquid(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new HyperliquidRest();
  const [meta, ctxs] = await client.getPerpAssetContexts();
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (let i = 0; i < meta.universe.length; i++) {
    const asset = meta.universe[i];
    const ctx = ctxs[i];
    if (!asset || !ctx) continue;
    const sym = normalizeSymbol(asset.name);
    if (!wanted.has(sym)) continue;
    const rate = toNum(ctx.funding);
    if (rate === undefined) continue;
    out.push({
      exchange: "hyperliquid",
      symbol: sym,
      contract: asset.name,
      fundingRate: rate,
      intervalHours: 1,
      annualisedAprPct: toAprPct(rate, 1),
      markPrice: toNum(ctx.markPx),
      indexPrice: toNum(ctx.oraclePx),
    });
  }
  return out;
}

async function fetchBinance(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new BinanceUsdmClient();
  const list = await client.getMarkPrice();
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of list) {
    if (!item.symbol.endsWith("USDT")) continue;
    const sym = item.symbol.slice(0, -4);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.lastFundingRate);
    if (rate === undefined) continue;
    out.push({
      exchange: "binance",
      symbol: sym,
      contract: item.symbol,
      fundingRate: rate,
      intervalHours: 8,
      annualisedAprPct: toAprPct(rate, 8),
      markPrice: toNum(item.markPrice),
      indexPrice: toNum(item.indexPrice),
      nextFundingTime: toNum(item.nextFundingTime),
    });
  }
  return out;
}

async function fetchBybit(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new BybitRest();
  const res = await client.getTickers({ category: "linear" });
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of res.result.list) {
    if (!item.symbol.endsWith("USDT")) continue;
    const sym = item.symbol.slice(0, -4);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.fundingRate);
    if (rate === undefined) continue;
    out.push({
      exchange: "bybit",
      symbol: sym,
      contract: item.symbol,
      fundingRate: rate,
      intervalHours: 8,
      annualisedAprPct: toAprPct(rate, 8),
      markPrice: toNum(item.markPrice),
      indexPrice: toNum(item.indexPrice),
      nextFundingTime: toNum(item.nextFundingTime),
    });
  }
  return out;
}

async function fetchOkx(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new OkxRest();
  const wanted = symbols.map(normalizeSymbol);
  const results = await Promise.allSettled(
    wanted.map(async (sym) => {
      const instId = `${sym}-USDT-SWAP`;
      const rows = await client.getFundingRate({ instId });
      const row = rows[0];
      if (!row) return null;
      const rate = toNum(row.fundingRate);
      if (rate === undefined) return null;
      const snap: FundingSnapshot = {
        exchange: "okx",
        symbol: sym,
        contract: instId,
        fundingRate: rate,
        intervalHours: 8,
        annualisedAprPct: toAprPct(rate, 8),
        nextFundingTime: toNum(row.fundingTime),
      };
      return snap;
    })
  );

  const out: FundingSnapshot[] = [];
  for (const r of results) {
    if (r.status === "fulfilled" && r.value) out.push(r.value);
  }
  return out;
}

async function fetchBitget(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new BitgetRest();
  const res = await client.getFuturesAllTickers({ productType: "USDT-FUTURES" });
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of res.data) {
    if (!item.symbol.endsWith("USDT")) continue;
    const sym = item.symbol.slice(0, -4);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.fundingRate);
    if (rate === undefined) continue;
    out.push({
      exchange: "bitget",
      symbol: sym,
      contract: item.symbol,
      fundingRate: rate,
      intervalHours: 8,
      annualisedAprPct: toAprPct(rate, 8),
      markPrice: toNum(item.markPrice),
      indexPrice: toNum(item.indexPrice),
    });
  }
  return out;
}

async function fetchGateio(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new GateRest();
  const list = await client.getFuturesTickers({ settle: "usdt" });
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of list) {
    if (!item.contract.endsWith("_USDT")) continue;
    const sym = item.contract.slice(0, -5);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.funding_rate);
    if (rate === undefined) continue;
    out.push({
      exchange: "gateio",
      symbol: sym,
      contract: item.contract,
      fundingRate: rate,
      intervalHours: 8,
      annualisedAprPct: toAprPct(rate, 8),
      markPrice: toNum(item.mark_price),
      indexPrice: toNum(item.index_price),
    });
  }
  return out;
}

async function fetchKucoin(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new KucoinFutures();
  const wanted = symbols.map(normalizeSymbol);
  const results = await Promise.allSettled(
    wanted.map(async (sym) => {
      const baseSym = sym === "BTC" ? "XBT" : sym;
      const contract = `${baseSym}USDTM`;
      const res = await client.getFundingRate({ symbol: contract });
      const rate = toNum(res.data?.value);
      if (rate === undefined) return null;
      const hours = res.data?.granularity ? res.data.granularity / 3_600_000 : 8;
      const snap: FundingSnapshot = {
        exchange: "kucoin",
        symbol: sym,
        contract,
        fundingRate: rate,
        intervalHours: hours,
        annualisedAprPct: toAprPct(rate, hours),
      };
      return snap;
    })
  );

  const out: FundingSnapshot[] = [];
  for (const r of results) {
    if (r.status === "fulfilled" && r.value) out.push(r.value);
  }
  return out;
}

async function fetchKraken(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new KrakenDerivatives();
  const res = await client.getTickers();
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of res.tickers) {
    const upper = item.symbol.toUpperCase();
    if (!upper.startsWith("PF_") || !upper.endsWith("USD")) continue;
    const rawBase = upper.slice(3, -3);
    const sym = rawBase === "XBT" ? "BTC" : rawBase;
    if (!wanted.has(sym)) continue;
    const absRate = toNum(item.fundingRate);
    const markPrice = toNum(item.markPrice);
    if (absRate === undefined || !markPrice || markPrice <= 0) continue;
    // Kraken Futures /tickers returns fundingRate in USD per contract; divide by markPrice for the relative 1h rate
    const rate = absRate / markPrice;
    out.push({
      exchange: "kraken",
      symbol: sym,
      contract: item.symbol,
      fundingRate: rate,
      intervalHours: 1,
      annualisedAprPct: toAprPct(rate, 1),
      markPrice,
      indexPrice: toNum(item.indexPrice),
    });
  }
  return out;
}

async function fetchHtx(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new HtxFutures();
  const res = await client.getLinearSwapFundingRates();
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of res.data) {
    if (!item.contract_code.endsWith("-USDT")) continue;
    const sym = item.contract_code.slice(0, -5);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.funding_rate);
    if (rate === undefined) continue;
    out.push({
      exchange: "htx",
      symbol: sym,
      contract: item.contract_code,
      fundingRate: rate,
      intervalHours: 8,
      annualisedAprPct: toAprPct(rate, 8),
      nextFundingTime: toNum(item.funding_time),
    });
  }
  return out;
}

interface CoinbasePerpProduct {
  product_id: string;
  price?: string;
  is_disabled?: boolean;
  trading_disabled?: boolean;
  future_product_details?: {
    contract_root_unit?: string;
    group_description?: string;
    funding_rate?: string;
    funding_interval?: string;
    index_price?: string;
    perpetual_details?: { funding_rate?: string };
  };
}

/**
 * Coinbase perpetual-style futures are listed as "<CODE>-20DEC30-CDE" with
 * contract_expiry_type EXPIRING, so match on the "Perp" group description.
 * Funding now sits directly on future_product_details.
 */
async function fetchCoinbase(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new CBAdvancedTradeClient();
  const res = await client.getPublicProducts({ product_type: "FUTURE" });
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const p of res.products as unknown as CoinbasePerpProduct[]) {
    const d = p.future_product_details;
    if (!d || !/perp/i.test(d.group_description ?? "")) continue;
    if (p.is_disabled || p.trading_disabled) continue;
    const sym = (d.contract_root_unit ?? "").toUpperCase();
    if (!wanted.has(sym)) continue;
    const rate = toNum(d.funding_rate) ?? toNum(d.perpetual_details?.funding_rate);
    if (rate === undefined) continue;
    const m = /^(\d+)s$/.exec(d.funding_interval ?? "");
    const hours = m && Number(m[1]) > 0 ? Number(m[1]) / 3600 : 1;
    out.push({
      exchange: "coinbase",
      symbol: sym,
      contract: p.product_id,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
      markPrice: toNum(p.price),
      indexPrice: toNum(d.index_price),
    });
  }
  return out;
}

export const EXCHANGE_FETCHERS: Record<ExchangeId, ExchangeFetcher> = {
  hyperliquid: fetchHyperliquid,
  binance: fetchBinance,
  bybit: fetchBybit,
  okx: fetchOkx,
  bitget: fetchBitget,
  gateio: fetchGateio,
  kucoin: fetchKucoin,
  kraken: fetchKraken,
  htx: fetchHtx,
  coinbase: fetchCoinbase,
};

export async function enrichPerpPrices(snapshots: FundingSnapshot[]): Promise<void> {
  const need = (ex: ExchangeId) => snapshots.some((s) => s.exchange === ex && s.markPrice === undefined);
  const jobs: Promise<void>[] = [];
  if (need("okx")) {
    jobs.push((async () => {
      const list = await new OkxRest().getTickers({ instType: "SWAP" });
      const byId = new Map(list.map((t) => [t.instId, toNum(t.last)]));
      for (const s of snapshots) if (s.exchange === "okx" && s.markPrice === undefined) s.markPrice = byId.get(s.contract);
    })());
  }
  if (need("kucoin")) {
    jobs.push((async () => {
      const res = await new KucoinFutures().getTickers();
      const byId = new Map(res.data.map((t) => [t.symbol, toNum(t.price)]));
      for (const s of snapshots) if (s.exchange === "kucoin" && s.markPrice === undefined) s.markPrice = byId.get(s.contract);
    })());
  }
  if (need("htx")) {
    jobs.push((async () => {
      const res = await new HtxFutures().getLinearSwapTickers({ business_type: "swap" });
      const byId = new Map(res.ticks.map((t) => [t.contract_code, toNum(t.close)]));
      for (const s of snapshots) if (s.exchange === "htx" && s.markPrice === undefined) s.markPrice = byId.get(s.contract);
    })());
  }
  await Promise.allSettled(jobs);
}
