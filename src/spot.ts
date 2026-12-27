
import { MainClient as BinanceSpotClient } from "binance";
import { RestClientV5 as BybitRest } from "bybit-api";
import { RestClient as OkxRest } from "okx-api";
import { RestClientV2 as BitgetRest } from "bitget-api";
import { RestClient as GateRest } from "gateio-api";
import { SpotClient as KucoinSpot } from "kucoin-api";
import { SpotClient as KrakenSpot } from "@siebly/kraken-api";
import { SpotClient as HtxSpot } from "@siebly/htx-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { RestClient as HyperliquidRest } from "@siebly/hyperliquid-api";
import type { ExchangeId } from "./types.js";

export interface SpotPrice {
  exchange: ExchangeId;
  symbol: string;
  pair: string;
  price: number;
  quote: "USDT" | "USD" | "USDC";
}

function toNum(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

type Fetcher = (symbols: string[]) => Promise<SpotPrice[]>;

async function binance(symbols: string[]): Promise<SpotPrice[]> {
  const list = await new BinanceSpotClient().getSymbolPriceTicker();
  const arr = Array.isArray(list) ? list : [list];
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (const t of arr as { symbol: string; price: string }[]) {
    if (!t.symbol.endsWith("USDT")) continue;
    const sym = t.symbol.slice(0, -4);
    const price = toNum(t.price);
    if (wanted.has(sym) && price) out.push({ exchange: "binance", symbol: sym, pair: t.symbol, price, quote: "USDT" });
  }
  return out;
}

async function bybit(symbols: string[]): Promise<SpotPrice[]> {
  const res = await new BybitRest().getTickers({ category: "spot" });
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (const t of res.result.list) {
    if (!t.symbol.endsWith("USDT")) continue;
    const sym = t.symbol.slice(0, -4);
    const price = toNum(t.lastPrice);
    if (wanted.has(sym) && price) out.push({ exchange: "bybit", symbol: sym, pair: t.symbol, price, quote: "USDT" });
  }
  return out;
}

async function okx(symbols: string[]): Promise<SpotPrice[]> {
  const list = await new OkxRest().getTickers({ instType: "SPOT" });
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (const t of list) {
    if (!t.instId.endsWith("-USDT")) continue;
    const sym = t.instId.slice(0, -5);
    const price = toNum(Reflect.get(t, "last"));
    if (wanted.has(sym) && price) out.push({ exchange: "okx", symbol: sym, pair: t.instId, price, quote: "USDT" });
  }
  return out;
}

async function bitget(symbols: string[]): Promise<SpotPrice[]> {
  const res = await new BitgetRest().getSpotTicker();
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (const t of res.data) {
    if (!t.symbol.endsWith("USDT")) continue;
    const sym = t.symbol.slice(0, -4);
    const price = toNum(t.lastPr);
    if (wanted.has(sym) && price) out.push({ exchange: "bitget", symbol: sym, pair: t.symbol, price, quote: "USDT" });
  }
  return out;
}

async function gateio(symbols: string[]): Promise<SpotPrice[]> {
  const list = await new GateRest().getSpotTicker();
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (const t of list) {
    if (!t.currency_pair.endsWith("_USDT")) continue;
    const sym = t.currency_pair.slice(0, -5);
    const price = toNum(Reflect.get(t, "last"));
    if (wanted.has(sym) && price) out.push({ exchange: "gateio", symbol: sym, pair: t.currency_pair, price, quote: "USDT" });
  }
  return out;
}

async function kucoin(symbols: string[]): Promise<SpotPrice[]> {
  const res = await new KucoinSpot().getTickers();
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (const t of res.data.ticker) {
    // The SDK type for this list omits "symbol", but the response includes it.
    const pair = Reflect.get(t, "symbol");
    if (typeof pair !== "string" || !pair.endsWith("-USDT")) continue;
    const sym = pair.slice(0, -5);
    const price = toNum(Reflect.get(t, "last"));
    if (wanted.has(sym) && price) out.push({ exchange: "kucoin", symbol: sym, pair, price, quote: "USDT" });
  }
  return out;
}

async function kraken(symbols: string[]): Promise<SpotPrice[]> {
  const res = await new KrakenSpot().getTicker();
  const out: SpotPrice[] = [];
  for (const sym of symbols) {
    const k = sym === "BTC" ? "XBT" : sym;
    const entries = Object.entries(res.result);
    const hit =
      entries.find(([key]) => key === k + "USD" || key === "X" + k + "ZUSD") ??
      entries.find(([key]) => key === k + "USDT");
    if (!hit) continue;
    const price = toNum(hit[1].c?.[0]);
    if (price) {
      out.push({ exchange: "kraken", symbol: sym, pair: hit[0], price, quote: hit[0].endsWith("USDT") ? "USDT" : "USD" });
    }
  }
  return out;
}

async function htx(symbols: string[]): Promise<SpotPrice[]> {
  const res = await new HtxSpot().getTickers();
  const wanted = new Set(symbols.map((s) => s.toLowerCase() + "usdt"));
  const out: SpotPrice[] = [];
  for (const t of res.data) {
    if (!wanted.has(t.symbol)) continue;
    const price = toNum(t.close);
    if (price) out.push({ exchange: "htx", symbol: t.symbol.slice(0, -4).toUpperCase(), pair: t.symbol.toUpperCase(), price, quote: "USDT" });
  }
  return out;
}

async function coinbase(symbols: string[]): Promise<SpotPrice[]> {
  const client = new CBAdvancedTradeClient();
  const out: SpotPrice[] = [];
  const results = await Promise.allSettled(symbols.map(async (sym) => {
    for (const quote of ["USD", "USDT"] as const) {
      try {
        const p = await client.getPublicProduct({ product_id: sym + "-" + quote });
        const price = toNum(p.price);
        if (price) return { exchange: "coinbase" as const, symbol: sym, pair: sym + "-" + quote, price, quote };
      } catch {
        // try next quote currency
      }
    }
    return null;
  }));
  for (const r of results) if (r.status === "fulfilled" && r.value) out.push(r.value);
  return out;
}

async function hyperliquid(symbols: string[]): Promise<SpotPrice[]> {
  const [meta, ctxs] = await new HyperliquidRest().getSpotAssetContexts();
  const tokenName = new Map<number, string>();
  for (const t of meta.tokens) tokenName.set(t.index, t.name.toUpperCase());
  const wanted = new Set(symbols);
  const out: SpotPrice[] = [];
  for (let i = 0; i < meta.universe.length; i++) {
    const pair = meta.universe[i];
    const ctx = ctxs.find((c) => c.coin === pair?.name) ?? ctxs[i];
    if (!pair || !ctx) continue;
    const baseIdx = pair.tokens[0];
    const quoteIdx = pair.tokens[1];
    if (baseIdx === undefined || quoteIdx === undefined) continue;
    let base = tokenName.get(baseIdx) ?? "";
    const quote = tokenName.get(quoteIdx) ?? "";
    if (quote !== "USDC") continue;
    // Hyperliquid spot BTC and ETH trade as UBTC / UETH unit tokens.
    if (base === "UBTC") base = "BTC";
    if (base === "UETH") base = "ETH";
    if (base === "USOL") base = "SOL";
    if (!wanted.has(base)) continue;
    const price = toNum(ctx.midPx) ?? toNum(ctx.markPx);
    if (price) out.push({ exchange: "hyperliquid", symbol: base, pair: pair.name, price, quote: "USDC" });
  }
  return out;
}

export const SPOT_FETCHERS: Record<ExchangeId, Fetcher> = {
  hyperliquid,
  binance,
  bybit,
  okx,
  bitget,
  gateio,
  kucoin,
  kraken,
  htx,
  coinbase,
};
