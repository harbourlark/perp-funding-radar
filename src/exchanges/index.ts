import { RestClient as HyperliquidRest, type PerpMetaAndAssetContexts } from "@siebly/hyperliquid-api";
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
import { splitHip3 } from "../symbols.js";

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

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function readString(obj: object, key: string): string | undefined {
  const v = Reflect.get(obj, key);
  return typeof v === "string" ? v : undefined;
}

function normalizeSymbol(sym: string): string {
  const s = sym.trim();
  const colon = s.indexOf(":");
  if (colon > 0) return s.slice(0, colon).toLowerCase() + ":" + s.slice(colon + 1).toUpperCase();
  return s.toUpperCase();
}

export type ExchangeFetcher = (symbols: string[]) => Promise<FundingSnapshot[]>;

/** A resolved Hyperliquid market: the requested symbol, the canonical coin and its DEX ("" for the default DEX). */
interface HlTarget {
  requested: string;
  coin: string;
}

async function resolveHlCoin(client: HyperliquidRest, requested: string): Promise<string | undefined> {
  const hip3 = splitHip3(requested);
  const candidates: string[] = [];
  if (hip3) {
    candidates.push(hip3.dex + ":" + hip3.coin);
  } else {
    candidates.push(requested);
    // Binance and Bybit list some small-unit tokens as 1000TOKEN; Hyperliquid uses a
    // "k" prefix for the same thousands unit (kPEPE). Plain PEPE is a different unit
    // on most venues, so it is not mapped.
    if (/^1000[A-Z]/.test(requested)) candidates.push("k" + requested.slice(4));
  }
  for (const candidate of candidates) {
    try {
      const coin = await client.nameToCoin(candidate);
      // Spot pairs resolve to "@index" or "BASE/QUOTE" names, which have no funding.
      if (coin.startsWith("@") || coin.includes("/")) continue;
      return coin;
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

async function fetchHyperliquid(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new HyperliquidRest();
  const targets: HlTarget[] = [];
  for (const requested of symbols.map(normalizeSymbol)) {
    const coin = await resolveHlCoin(client, requested);
    if (coin && !targets.some((t) => t.requested === requested)) targets.push({ requested, coin });
  }
  if (targets.length === 0) return [];

  const dexes = new Set(targets.map((t) => splitHip3(t.coin)?.dex ?? ""));
  const contexts = new Map<string, PerpMetaAndAssetContexts>();
  await Promise.all(
    [...dexes].map(async (dex) => {
      contexts.set(dex, await client.getPerpAssetContexts(dex ? { dex } : undefined));
    }),
  );

  const out: FundingSnapshot[] = [];
  for (const target of targets) {
    const dex = splitHip3(target.coin)?.dex ?? "";
    const entry = contexts.get(dex);
    if (!entry) continue;
    const [meta, ctxs] = entry;
    const i = meta.universe.findIndex((a) => a.name === target.coin);
    const asset = meta.universe[i];
    const ctx = ctxs[i];
    if (!asset || !ctx || asset.isDelisted) continue;
    const rate = toNum(ctx.funding);
    if (rate === undefined) continue;
    out.push({
      exchange: "hyperliquid",
      symbol: target.requested,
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
  // Many Binance USD-M contracts settle funding every 4h or 1h instead of 8h.
  // getFundingRates() lists only contracts whose interval differs from the 8h default.
  const [list, fundingInfo] = await Promise.all([
    client.getMarkPrice(),
    client.getFundingRates().catch(() => []),
  ]);
  const intervalBySymbol = new Map(fundingInfo.map((f) => [f.symbol, f.fundingIntervalHours]));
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
      intervalHours: positiveOr(intervalBySymbol.get(item.symbol), 8),
      annualisedAprPct: toAprPct(rate, positiveOr(intervalBySymbol.get(item.symbol), 8)),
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
    // Linear tickers report the contract funding interval in hours (1, 4 or 8).
    const hours = positiveOr(toNum(item.fundingIntervalHour), 8);
    out.push({
      exchange: "bybit",
      symbol: sym,
      contract: item.symbol,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
      markPrice: toNum(item.markPrice),
      indexPrice: toNum(item.indexPrice),
      nextFundingTime: toNum(item.nextFundingTime),
    });
  }
  return out;
}

async function fetchOkx(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new OkxRest();
  const wanted = new Set(symbols.map(normalizeSymbol));
  // instId ANY returns the current funding rate for every swap in one public request.
  const rows = await client.getFundingRate({ instId: "ANY" });
  const out: FundingSnapshot[] = [];

  for (const row of rows) {
    if (!row.instId.endsWith("-USDT-SWAP")) continue;
    const sym = row.instId.slice(0, -"-USDT-SWAP".length);
    if (!wanted.has(sym)) continue;
    const rate = toNum(row.fundingRate);
    if (rate === undefined) continue;
    // OKX settles some swaps every 1h, 2h or 4h; the gap between the upcoming
    // funding time and the following one is the contract interval.
    const gap = (Number(row.nextFundingTime) - Number(row.fundingTime)) / 3_600_000;
    const hours = positiveOr(gap, 8);
    out.push({
      exchange: "okx",
      symbol: sym,
      contract: row.instId,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
      nextFundingTime: toNum(row.fundingTime),
    });
  }
  return out;
}

async function fetchBitget(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new BitgetRest();
  // Contract config lists fundInterval in hours (1, 4 or 8).
  const [res, config] = await Promise.all([
    client.getFuturesAllTickers({ productType: "USDT-FUTURES" }),
    client.getFuturesContractConfig({ productType: "USDT-FUTURES" }).catch(() => undefined),
  ]);
  const intervalBySymbol = new Map((config?.data ?? []).map((c) => [c.symbol, toNum(c.fundInterval)]));
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of res.data) {
    if (!item.symbol.endsWith("USDT")) continue;
    const sym = item.symbol.slice(0, -4);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.fundingRate);
    if (rate === undefined) continue;
    const hours = positiveOr(intervalBySymbol.get(item.symbol), 8);
    out.push({
      exchange: "bitget",
      symbol: sym,
      contract: item.symbol,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
      markPrice: toNum(item.markPrice),
      indexPrice: toNum(item.indexPrice),
    });
  }
  return out;
}

async function fetchGateio(symbols: string[]): Promise<FundingSnapshot[]> {
  const client = new GateRest();
  // Contract specs list funding_interval in seconds (3600, 14400 or 28800).
  const [list, contracts] = await Promise.all([
    client.getFuturesTickers({ settle: "usdt" }),
    client.getFuturesContracts({ settle: "usdt" }).catch(() => []),
  ]);
  const intervalByContract = new Map(contracts.map((c) => [c.name, c.funding_interval]));
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of list) {
    if (!item.contract.endsWith("_USDT")) continue;
    const sym = item.contract.slice(0, -5);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.funding_rate);
    if (rate === undefined) continue;
    const seconds = intervalByContract.get(item.contract);
    const hours = positiveOr(seconds === undefined ? undefined : seconds / 3600, 8);
    out.push({
      exchange: "gateio",
      symbol: sym,
      contract: item.contract,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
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
      // granularity is the funding interval in milliseconds (1h, 4h or 8h).
      const hours = positiveOr(res.data?.granularity ? res.data.granularity / 3_600_000 : undefined, 8);
      const snap: FundingSnapshot = {
        exchange: "kucoin",
        symbol: sym,
        contract,
        fundingRate: rate,
        intervalHours: hours,
        annualisedAprPct: toAprPct(rate, hours),
        nextFundingTime: toNum(res.data?.fundingTime),
      };
      return snap;
    })
  );

  const out: FundingSnapshot[] = [];
  const failures: unknown[] = [];
  for (const r of results) {
    if (r.status === "fulfilled") {
      if (r.value) out.push(r.value);
    } else if (!isKucoinMissingContract(r.reason)) {
      failures.push(r.reason);
    }
  }
  // Unknown contracts are simply absent; any other failure is reported for this venue
  // only when nothing could be read, so one bad symbol does not hide the others.
  if (out.length === 0 && failures.length > 0) throw failures[0];
  return out;
}

/** KuCoin answers unknown or unsupported contracts with body code 415000 or a "not exist" message. */
function isKucoinMissingContract(reason: unknown): boolean {
  if (typeof reason !== "object" || reason === null) return false;
  const body = Reflect.get(reason, "body");
  if (typeof body !== "object" || body === null) return false;
  const code = String(Reflect.get(body, "code") ?? "");
  const msg = String(Reflect.get(body, "msg") ?? "");
  return code === "415000" || /not (exist|found|supported)/i.test(msg);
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
  // Contract info lists settlement_period in hours (1, 4 or 8).
  const [res, info] = await Promise.all([
    client.getLinearSwapFundingRates(),
    client.getLinearSwapContractInfo({ business_type: "swap" }).catch(() => undefined),
  ]);
  const intervalByContract = new Map((info?.data ?? []).map((c) => [c.contract_code, toNum(c.settlement_period)]));
  const wanted = new Set(symbols.map(normalizeSymbol));
  const out: FundingSnapshot[] = [];

  for (const item of res.data) {
    if (!item.contract_code.endsWith("-USDT")) continue;
    const sym = item.contract_code.slice(0, -5);
    if (!wanted.has(sym)) continue;
    const rate = toNum(item.funding_rate);
    if (rate === undefined) continue;
    const hours = positiveOr(intervalByContract.get(item.contract_code), 8);
    out.push({
      exchange: "htx",
      symbol: sym,
      contract: item.contract_code,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
      nextFundingTime: toNum(item.funding_time),
    });
  }
  return out;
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

  for (const p of res.products) {
    const d = p.future_product_details;
    if (!d || !/perp/i.test(d.group_description ?? "")) continue;
    // funding_rate and funding_interval are returned on future_product_details but are
    // not yet declared on the SDK's public product type, so read them by name.
    const details: object = d;
    if (p.is_disabled || p.trading_disabled) continue;
    const sym = (d.contract_root_unit ?? "").toUpperCase();
    if (!wanted.has(sym)) continue;
    const rate = toNum(readString(details, "funding_rate")) ?? toNum(d.perpetual_details?.funding_rate);
    // Contracts such as "1000PEPE Perpetual" and "1000SHIB Perpetual" quote 1000 tokens,
    // so scale their prices back to one token for mark, index and basis.
    const unit = /^1000[A-Z]/.test(readString(details, "display_name") ?? "") ? 1000 : 1;
    const perToken = (v: number | undefined) => (v === undefined ? undefined : v / unit);
    if (rate === undefined) continue;
    const m = /^(\d+)s$/.exec(readString(details, "funding_interval") ?? "");
    const hours = m && Number(m[1]) > 0 ? Number(m[1]) / 3600 : 1;
    out.push({
      exchange: "coinbase",
      symbol: sym,
      contract: p.product_id,
      fundingRate: rate,
      intervalHours: hours,
      annualisedAprPct: toAprPct(rate, hours),
      markPrice: perToken(toNum(p.price)),
      indexPrice: perToken(toNum(readString(details, "index_price"))),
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
