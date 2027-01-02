import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/cli.js";
import {
  parseFundingPosition, estimateFundingPositions, estimateHistoricalFundingPositions,
  fundingPositionsToCsv, validateFundingPositions, FundingPositionInputError,
} from "../src/positions.js";
import type { ExchangeId, FundingSnapshot, RadarResult } from "../src/types.js";

const now = Date.parse("2027-01-02T12:00:00Z");
function snap(exchange: ExchangeId, rate: number, interval: number, next?: number): FundingSnapshot {
  return { exchange, symbol: "BTC", contract: exchange === "hyperliquid" ? "BTC" : "BTCUSDT", fundingRate: rate, intervalHours: interval, annualisedAprPct: rate * 24 / interval * 365 * 100, ...(next ? { nextFundingTime: next } : {}) };
}
const data: RadarResult = {
  fetchedAt: new Date(now).toISOString(), symbols: ["BTC"], spreads: [], errors: [],
  snapshots: [
    snap("hyperliquid", 0.00001, 1),
    snap("binance", 0.0001, 8, Date.parse("2027-01-02T16:00:00Z")),
  ],
};
const close = (actual: number | null, expected: number) => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-8, String(actual) + " != " + expected);
};

test("position funding estimates normalise intervals and opposite sides", () => {
  const positions = [
    parseFundingPosition("hyperliquid:BTC:long:10000"),
    parseFundingPosition("binance:BTCUSDT:short:10000"),
  ];
  const r = estimateFundingPositions(positions, data, { horizonHours: 12, compareExchanges: ["hyperliquid", "binance"] });
  close(r.positions[0]!.estimate.estimatedFunding, -1.2);
  close(r.positions[1]!.estimate.estimatedFunding, 1.5);
  close(r.positions[1]!.estimate.scheduledFunding, 2);
  assert.equal(r.positions[1]!.estimate.scheduledSettlements, 2);
  assert.equal(r.positions[0]!.estimate.scheduledSettlements, null);
  close(r.netEstimatedFunding, 0.3);
  assert.equal(r.byExchange.length, 2);
  close(r.positions[0]!.alternatives[0]!.estimatedFunding, -1.5);
  assert.equal(r.complete, true);
  assert.equal(fundingPositionsToCsv(r).trim().split(String.fromCharCode(10)).length, 5);
});

test("position estimates report missing data and use settled historical rates", () => {
  const positions = [
    parseFundingPosition("binance:BTC:long:1000"),
    parseFundingPosition("okx:BTC:short:1000"),
  ];
  const live = estimateFundingPositions(positions, data);
  assert.equal(live.complete, false);
  assert.equal(live.positions[1]!.estimate.estimatedFunding, null);
  close(live.netEstimatedFunding, -0.3);

  const historical = estimateHistoricalFundingPositions(positions.slice(0, 1), {
    fetchedAt: data.fetchedAt, start: data.fetchedAt, end: data.fetchedAt, symbols: ["BTC"], errors: [],
    series: [{
      exchange: "binance", symbol: "BTC", contract: "BTCUSDT",
      entries: [{ time: now - 1000, fundingRate: 0.001 }, { time: now, fundingRate: -0.0004 }],
      cumulativeFundingRate: 0.0006, annualisedAprPct: 0, minFundingRate: -0.0004,
      maxFundingRate: 0.001, positiveCount: 1, negativeCount: 1, zeroCount: 0, daily: [],
      complete: false, warning: "partial",
    }],
  });
  close(historical.netEstimatedFunding, -0.6);
  assert.equal(historical.positions[0]!.estimate.settlementCount, 2);
  assert.equal(historical.complete, false);
});

test("position CLI parses HIP-3 markets, files and historical ranges", () => {
  const p = parseArgs(["--position", "hyperliquid:xyz:TSLA:long:1000", "--position=binance:BTC:short:2000", "--compare", "--exchanges", "okx", "--csv"]);
  assert.deepEqual(p.positionEstimate?.options.positions[0], { exchange: "hyperliquid", symbol: "xyz:TSLA", side: "long", notional: 1000 });
  assert.equal(p.positionEstimate?.options.positions.length, 2);
  assert.equal(p.csv, true);
  assert.deepEqual(p.positionEstimate?.options.exchanges, ["okx"]);
  const h = parseArgs(["--positions", "positions.json", "--days", "3", "--json"]);
  assert.equal(h.positionEstimate?.file, "positions.json");
  assert.deepEqual(h.positionEstimate?.options.history, { days: 3 });
  assert.throws(() => validateFundingPositions([{ exchange: "binance", symbol: "BTC", side: "long", notional: -1 }]), FundingPositionInputError);
  for (const args of [
    ["--position", "unknown:BTC:long:10"],
    ["--position", "binance:BTC:long:0"],
    ["--position", "binance:BTC:other:10"],
    ["--position", "binance:BTC:long:10", "--json", "--csv"],
    ["--position", "binance:BTC:long:10", "--history", "--horizon", "2"],
    ["--position", "binance:BTC:long:10", "--exchanges", "okx"],
    ["--position", "binance:BTC:long:10", "--watch", "5"],
    ["--position", "binance:BTC:long:10", "--analyse-recording", "x"],
    ["--horizon", "2"],
  ]) assert.throws(() => parseArgs(args), args.join(" "));
});
