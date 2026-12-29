import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { RestClient as HyperliquidRest } from "@siebly/hyperliquid-api";
import { USDMClient as BinanceRest } from "binance";
import { RestClientV5 as BybitRest } from "bybit-api";
import { RestClient as OkxRest } from "okx-api";
import { RestClientV2 as BitgetRest } from "bitget-api";
import { RestClient as GateRest } from "gateio-api";
import { FuturesClient as KucoinRest } from "kucoin-api";
import { DerivativesClient as KrakenRest } from "@siebly/kraken-api";
import { FuturesClient as HtxRest } from "@siebly/htx-api";
import { CBAdvancedTradeGlobalClient } from "coinbase-api";
import {
  ALL_EXCHANGES, EXCHANGE_FETCHERS, fetchFundingHistory, fundingHistoryToCsv,
  FundingHistoryInputError, resolveHistoryRange, summariseFundingHistory,
} from "../src/index.js";
import { parseArgs } from "../src/cli.js";
import type { ExchangeId } from "../src/types.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse("2026-09-01T00:00:00Z");

/**
 * Replace SDK methods with fixture implementations. The fixture boundary is
 * deliberately loose because live SDK response envelopes contain many fields.
 */
function stub<T extends object, K extends keyof T>(
  t: TestContext,
  target: T,
  key: K,
  implementation: (params: FixtureParams) => unknown,
): void {
  const original = target[key];
  Object.defineProperty(target, key, {
    configurable: true,
    writable: true,
    value: async (params: FixtureParams) => implementation(params),
  });
  t.after(() => {
    Object.defineProperty(target, key, { configurable: true, writable: true, value: original });
  });
}

interface FixtureParams {
  coin?: string;
  symbol?: string;
  instId?: string;
  contract?: string;
  contract_code?: string;
  instrument_name?: string;
  startTime?: number;
  endTime?: number;
  from?: number;
  to?: number;
  before?: string;
  after?: string;
  limit?: number | string;
  pageNo?: string;
  pageSize?: string;
  page_index?: number;
  page_size?: number;
  start_timestamp?: number;
  end_timestamp?: number;
}

function setupMarkets(t: TestContext): void {
  for (const exchange of ALL_EXCHANGES) {
    if (exchange === "coinbase") continue;
    stub(t, EXCHANGE_FETCHERS, exchange, (symbols) => {
      const list = Array.isArray(symbols) ? symbols : [];
      return list.filter((symbol: string) => symbol !== "UNKNOWN").map((symbol: string) => ({
        exchange, symbol, contract: exchange + ":" + symbol,
        fundingRate: 0, intervalHours: 8, annualisedAprPct: 0,
      }));
    });
  }
  stub(t, CBAdvancedTradeGlobalClient.prototype, "getInstruments", () => [
    { instrument_name: "BTC-PERPETUAL", base_currency: "BTC", settlement_period: "perpetual", is_active: true },
    { instrument_name: "BTC_USDC-PERPETUAL", base_currency: "BTC", settlement_period: "perpetual", is_active: true },
    { instrument_name: "SOL-PERPETUAL", base_currency: "SOL", settlement_period: "perpetual", is_active: true },
    { instrument_name: "BTC-25DEC26", base_currency: "BTC", settlement_period: "month", is_active: true },
  ]);
}

function hourly(count: number): { time: number; rate: number }[] {
  return Array.from({ length: count }, (_, i) => ({ time: START + i * HOUR, rate: i % 2 === 0 ? 0.00002 : -0.00001 }));
}

function installHistory(t: TestContext, data = hourly(48)): Map<ExchangeId, FixtureParams[]> {
  const calls = new Map<ExchangeId, FixtureParams[]>();
  const record = (ex: ExchangeId, p: FixtureParams) => {
    const list = calls.get(ex) ?? [];
    list.push({ ...p });
    calls.set(ex, list);
  };
  const range = (from: number, to: number) => data.filter((d) => d.time >= from && d.time <= to);
  const newest = (rows: typeof data, limit: number) => [...rows].reverse().slice(0, limit);

  stub(t, HyperliquidRest.prototype, "getFundingHistory", (p) => {
    record("hyperliquid", p);
    return range(p.startTime!, p.endTime!).slice(0, 500)
      .map((d) => ({ coin: p.coin, time: d.time, fundingRate: String(d.rate), premium: "0" }));
  });
  stub(t, BinanceRest.prototype, "getFundingRateHistory", (p) => {
    record("binance", p);
    return range(p.startTime!, p.endTime!).slice(0, Number(p.limit))
      .map((d) => ({ symbol: p.symbol, fundingTime: d.time, fundingRate: String(d.rate), markPrice: "100" }));
  });
  stub(t, BybitRest.prototype, "getFundingRateHistory", (p) => {
    record("bybit", p);
    return {
      retCode: 0, retMsg: "OK",
      result: { list: newest(range(p.startTime!, p.endTime!), Number(p.limit))
        .map((d) => ({ symbol: p.symbol, fundingRateTimestamp: String(d.time), fundingRate: String(d.rate) })) },
    };
  });
  stub(t, OkxRest.prototype, "getFundingRateHistory", (p) => {
    record("okx", p);
    return newest(range(Number(p.before) + 1, Number(p.after) - 1), Number(p.limit))
      .map((d) => ({ instId: p.instId, fundingTime: String(d.time), fundingRate: "0.5", realizedRate: String(d.rate) }));
  });
  stub(t, BitgetRest.prototype, "getFuturesHistoricFundingRates", (p) => {
    record("bitget", p);
    const size = Number(p.pageSize);
    const offset = (Number(p.pageNo) - 1) * size;
    return {
      code: "00000", msg: "success",
      data: [...data].reverse().slice(offset, offset + size)
        .map((d) => ({ symbol: p.symbol, fundingTime: String(d.time), fundingRate: String(d.rate) })),
    };
  });
  stub(t, GateRest.prototype, "getFundingRates", (p) => {
    record("gateio", p);
    return newest(range(p.from! * 1000, p.to! * 1000), 100)
      .map((d) => ({ t: d.time / 1000, r: String(d.rate) }));
  });
  stub(t, KucoinRest.prototype, "getFundingRates", (p) => {
    record("kucoin", p);
    return {
      code: "200000",
      data: newest(range(p.from!, p.to!), 100)
        .map((d) => ({ symbol: p.symbol, timepoint: d.time, fundingRate: d.rate })),
    };
  });
  stub(t, KrakenRest.prototype, "getHistoricalFundingRates", (p) => {
    record("kraken", p);
    return { result: "success", rates: data.map((d) => ({
      timestamp: new Date(d.time).toISOString(), fundingRate: d.rate * 50_000, relativeFundingRate: d.rate,
    })) };
  });
  stub(t, HtxRest.prototype, "getLinearSwapHistoricalFundingRate", (p) => {
    record("htx", p);
    const size = p.page_size!;
    const offset = (p.page_index! - 1) * size;
    return { status: "ok", data: {
      total_page: Math.ceil(data.length / size), current_page: p.page_index, total_size: data.length,
      data: [...data].reverse().slice(offset, offset + size).map((d) => ({
        contract_code: p.contract_code, funding_time: String(d.time), funding_rate: String(d.rate), realized_rate: null,
      })),
    } };
  });
  stub(t, CBAdvancedTradeGlobalClient.prototype, "getFundingRateHistory", (p) => {
    record("coinbase", p);
    return range(p.start_timestamp!, p.end_timestamp!)
      .map((d) => ({ timestamp: d.time, interest_1h: d.rate, interest_8h: d.rate * 8 }));
  });
  return calls;
}

test("history paginates and normalises all 10 exchanges", async (t) => {
  setupMarkets(t);
  const data = hourly(1101);
  const calls = installHistory(t, data);
  const end = START + 1100 * HOUR;
  const result = await fetchFundingHistory({ symbols: ["BTCUSDT", "BTC"], start: START, end });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.symbols, ["BTC"]);
  assert.deepEqual(result.series.map((s) => s.exchange), [...ALL_EXCHANGES]);
  const expected = data.reduce((sum, d) => sum + d.rate, 0);
  for (const s of result.series) {
    assert.equal(s.entries.length, data.length, s.exchange);
    assert.equal(s.complete, true, s.exchange);
    assert.deepEqual(s.entries.map((e) => e.time), data.map((d) => d.time), s.exchange);
    assert.ok(Math.abs(s.cumulativeFundingRate - expected) < 1e-10, s.exchange);
    assert.equal(s.entries[1]!.intervalHours, 1);
  }
  assert.equal(calls.get("hyperliquid")!.length, 3);
  assert.equal(calls.get("binance")!.length, 2);
  assert.equal(calls.get("bybit")!.length, 6);
  assert.equal(calls.get("htx")!.length, 23);
  assert.equal(calls.get("coinbase")!.length, 2);
  assert.equal(result.series.find((s) => s.exchange === "coinbase")!.contract, "BTC_USDC-PERPETUAL");
});

test("history includes both boundaries and excludes records outside the range", async (t) => {
  setupMarkets(t);
  installHistory(t);
  const result = await fetchFundingHistory({
    symbols: ["BTC", "SOL"], start: "2026-09-01T01:00:00Z", end: "2026-09-01T04:00:00+01:00",
    exchanges: ["kraken", "coinbase", "binance", "okx"],
  });
  assert.deepEqual(result.errors, []);
  for (const s of result.series) {
    assert.deepEqual(s.entries.map((e) => e.time), [START + HOUR, START + 2 * HOUR, START + 3 * HOUR], s.exchange);
  }
  assert.equal(result.series.find((s) => s.exchange === "coinbase" && s.symbol === "SOL")!.contract, "SOL-PERPETUAL");
  assert.equal(result.series.find((s) => s.exchange === "kraken")!.entries[0]!.intervalHours, 1);
});

test("summary deduplicates, groups by UTC day and annualises", () => {
  const market = { exchange: "binance" as const, symbol: "BTC", contract: "BTCUSDT" };
  const rows = [
    { time: START + DAY, fundingRate: -0.0001 },
    { time: START, fundingRate: 0.0003 },
    { time: START + 8 * HOUR, fundingRate: 0 },
    { time: START, fundingRate: 0.0003 },
  ];
  const s = summariseFundingHistory(market, rows, { start: START, end: START + 2 * DAY });
  assert.equal(s.entries.length, 3);
  assert.ok(Math.abs(s.cumulativeFundingRate - 0.0002) < 1e-12);
  assert.ok(Math.abs(s.annualisedAprPct - 0.0002 * 365 / 2 * 100) < 1e-10);
  assert.equal(s.minFundingRate, -0.0001);
  assert.equal(s.maxFundingRate, 0.0003);
  assert.deepEqual([s.positiveCount, s.negativeCount, s.zeroCount], [1, 1, 1]);
  assert.deepEqual(s.daily.map((d) => [d.date, d.count]), [["2026-09-01", 2], ["2026-09-02", 1]]);

  const invalid = summariseFundingHistory(market, [
    { time: START, fundingRate: NaN }, { time: START + HOUR, fundingRate: 0 },
  ], { start: START, end: START + DAY });
  assert.equal(invalid.complete, false);
  assert.equal(invalid.entries.length, 1);
});

test("partial failures preserve collected history and other exchanges", async (t) => {
  setupMarkets(t);
  installHistory(t, hourly(700));
  let calls = 0;
  const original = HyperliquidRest.prototype.getFundingHistory;
  stub(t, HyperliquidRest.prototype, "getFundingHistory", async (p) => {
    calls++;
    if (calls === 2) throw { code: "500", msg: "temporary failure" };
    return original.call(new HyperliquidRest(), {
      coin: p.coin!, startTime: p.startTime!, endTime: p.endTime,
    });
  });
  stub(t, BybitRest.prototype, "getFundingRateHistory", () => ({ retCode: 10006, retMsg: "Too many requests" }));

  const result = await fetchFundingHistory({
    symbols: ["BTC"], start: START, end: START + 699 * HOUR,
    exchanges: ["hyperliquid", "bybit", "binance"],
  });
  const hl = result.series.find((s) => s.exchange === "hyperliquid")!;
  assert.equal(hl.entries.length, 500);
  assert.equal(hl.complete, false);
  assert.equal(hl.warning, "temporary failure");
  assert.equal(result.series.some((s) => s.exchange === "bybit"), false);
  assert.equal(result.series.find((s) => s.exchange === "binance")!.entries.length, 700);
  assert.deepEqual(result.errors, [
    { exchange: "hyperliquid", message: "BTC: temporary failure" },
    { exchange: "bybit", message: "BTC: Too many requests" },
  ]);
});

test("repeated pages and missing Coinbase history are marked incomplete", async (t) => {
  setupMarkets(t);
  const data = hourly(100);
  installHistory(t, data);
  stub(t, BitgetRest.prototype, "getFuturesHistoricFundingRates", () => ({
    code: "00000", msg: "success",
    data: [...data].reverse().map((d) => ({ symbol: "BTCUSDT", fundingTime: String(d.time), fundingRate: String(d.rate) })),
  }));
  const result = await fetchFundingHistory({
    symbols: ["BTC"], start: START - 3 * DAY, end: START + 99 * HOUR, exchanges: ["bitget", "coinbase"],
  });
  assert.equal(result.series[0]!.complete, false);
  assert.equal(result.series[0]!.warning, "Pagination made no progress");
  assert.equal(result.series[0]!.entries.length, 100);
  assert.equal(result.series[1]!.complete, false);
});

test("timeout preserves partial history and stops further requests", async (t) => {
  setupMarkets(t);
  installHistory(t, hourly(700));
  let calls = 0;
  stub(t, HyperliquidRest.prototype, "getFundingHistory", async () => {
    calls++;
    if (calls > 1) return new Promise(() => undefined);
    return hourly(500).map((d) => ({ coin: "BTC", time: d.time, fundingRate: String(d.rate), premium: "0" }));
  });
  const result = await fetchFundingHistory({
    symbols: ["BTC", "ETH"], start: START, end: START + 699 * HOUR,
    exchanges: ["hyperliquid", "binance"], timeoutMs: 30,
  });
  const hl = result.series.filter((s) => s.exchange === "hyperliquid");
  assert.equal(hl.length, 1);
  assert.equal(hl[0]!.entries.length, 500);
  assert.equal(hl[0]!.complete, false);
  assert.equal(calls, 2);
  assert.equal(result.series.find((s) => s.exchange === "binance")!.complete, true);
  assert.deepEqual(result.errors, [{ exchange: "hyperliquid", message: "hyperliquid timed out after 30ms" }]);
});

test("history ranges default to seven days and reject invalid input", async () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  assert.deepEqual(resolveHistoryRange({}, now), { start: now - 7 * DAY, end: now });
  assert.deepEqual(resolveHistoryRange({ days: 2, end: "2026-11-03" }, now), {
    start: Date.parse("2026-11-01"), end: Date.parse("2026-11-03"),
  });
  const invalid = [
    { days: 0 }, { days: 91 }, { days: 1.5 },
    { start: "2026-02-30" }, { start: "2026-11-01T10:00:00" },
    { start: "2026-11-03", end: "2026-11-02" },
    { start: "2026-01-01", end: "2026-11-02" },
    { end: "2026-12-02" }, { days: 2, start: "2026-11-01" },
  ];
  for (const options of invalid) {
    assert.throws(() => resolveHistoryRange(options, now), FundingHistoryInputError);
  }
  await assert.rejects(fetchFundingHistory({ days: 100 }), FundingHistoryInputError);
});

test("CSV export writes each funding record and escapes text", () => {
  const s = summariseFundingHistory(
    { exchange: "binance", symbol: "BTC", contract: "BTC,USDT" },
    [{ time: START, fundingRate: -0.0001 }, { time: START + 8 * HOUR, fundingRate: 0.0002 }],
    { start: START, end: START + DAY },
  );
  const csv = fundingHistoryToCsv({
    fetchedAt: new Date(START + DAY).toISOString(), start: new Date(START).toISOString(),
    end: new Date(START + DAY).toISOString(), symbols: ["BTC"], series: [s], errors: [],
  });
  assert.equal(csv, [
    "exchange,symbol,contract,time,funding_rate,interval_hours,complete",
    'binance,BTC,"BTC,USDT",2026-09-01T00:00:00.000Z,-0.0001,,true',
    'binance,BTC,"BTC,USDT",2026-09-01T08:00:00.000Z,0.0002,8,true',
    "",
  ].join("\n"));
});

test("CLI parses historical options and rejects conflicting modes", () => {
  assert.equal(parseArgs(["BTC"]).history, undefined);
  assert.deepEqual(parseArgs(["BTC", "--history"]).history, {});
  assert.deepEqual(parseArgs(["BTC", "--days=30", "--json"]).history, { days: 30 });
  const custom = parseArgs(["BTC", "--start", "2026-09-01", "--end=2026-09-03", "--csv"]);
  assert.deepEqual(custom.history, { start: "2026-09-01", end: "2026-09-03" });
  assert.equal(custom.csv, true);
  for (const args of [
    ["--days"], ["--days", "0"], ["--days", "2.5"], ["--days", "91"],
    ["--history", "--basis"], ["--csv", "--json"],
    ["--start", "2026-09-01", "--days", "2"], ["--end", "yesterday"],
  ]) {
    assert.throws(() => parseArgs(args), { name: "UsageError" });
  }
});
