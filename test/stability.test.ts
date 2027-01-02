import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/cli.js";
import { analyseFundingStability, fetchFundingStability, fundingStabilityToCsv, resolveStabilityRange } from "../src/stability.js";
import { summariseFundingHistory, type FundingHistoryResult } from "../src/history.js";
import type { ExchangeId } from "../src/types.js";

const day = 86_400_000;
const start = Date.parse("2026-12-26T00:00:00Z");
const range = { start, end: start + 5 * day };

function fixture(): FundingHistoryResult {
  const series = (exchange: ExchangeId, values: (number | null)[]) => summariseFundingHistory(
    { exchange, symbol: "BTC", contract: exchange + "-BTC" },
    values.flatMap((v, i) => v === null ? [] : [{ time: start + i * day, fundingRate: v }]),
    { start, end: range.end - 1 },
  );
  return {
    fetchedAt: new Date(range.end).toISOString(),
    start: new Date(start).toISOString(),
    end: new Date(range.end).toISOString(),
    symbols: ["BTC"],
    series: [
      series("hyperliquid", [0.001, 0.002, null, -0.001, -0.002]),
      series("binance", [0, 0, 0, 0.001, -0.001]),
    ],
    errors: [],
  };
}

test("stability ranges use full UTC days", () => {
  const now = Date.parse("2027-01-02T12:00:00Z");
  assert.deepEqual(resolveStabilityRange({}, now), {
    start: Date.parse("2026-12-26T00:00:00Z"), end: Date.parse("2027-01-02T00:00:00Z"),
  });
  assert.deepEqual(resolveStabilityRange({ start: "2026-12-27T06:00:00Z", end: "2026-12-30T06:00:00Z" }, now), {
    start: Date.parse("2026-12-28T00:00:00Z"), end: Date.parse("2026-12-30T00:00:00Z"),
  });
  assert.throws(() => resolveStabilityRange({ start: "2027-01-01T01:00:00Z", end: "2027-01-01T05:00:00Z" }, now), /full UTC day/);
});

test("stability measures streaks without bridging missing days", () => {
  const r = analyseFundingStability(fixture(), range);
  const h = r.markets[0]!;
  assert.equal(h.observedDays, 4);
  assert.deepEqual(h.missingDays, ["2026-12-28"]);
  assert.equal(h.longestPositiveStreak, 2);
  assert.equal(h.longestNegativeStreak, 2);
  assert.equal(h.signChanges, 0);
  assert.ok(Math.abs(h.meanDailyFundingRate!) < 1e-12);
  assert.equal(r.complete, false);
  const p = r.pairs[0]!;
  assert.equal(p.commonDays, 4);
  assert.equal(p.firstHigherDays, 2);
  assert.equal(p.secondHigherDays, 2);
  assert.equal(p.signChanges, 0);
  assert.equal(p.directionalConsistencyPct, null);
  assert.ok(fundingStabilityToCsv(r).includes("2026-12-28,hyperliquid,BTC,hyperliquid-BTC,0,,false"));
});

test("fetching stability excludes the final midnight and deduplicates records", async () => {
  const r = await fetchFundingStability({ symbols: ["BTC"], days: 3 }, async (options) => {
    assert.equal(options!.start, start);
    assert.equal(options!.end, start + 3 * day - 1);
    const data = fixture();
    const entries = [
      { time: start, fundingRate: 0.001 },
      { time: start, fundingRate: 0.001 },
      { time: start + 1000, fundingRate: 0.001 },
      { time: start + day, fundingRate: -0.001 },
      { time: start + 2 * day, fundingRate: 0.002 },
      { time: start + 3 * day, fundingRate: 1 },
    ];
    data.series[0] = { ...data.series[0]!, entries, complete: true };
    data.series.pop();
    return data;
  }, start + 3 * day + 5000);
  const m = r.markets[0]!;
  assert.equal(r.complete, true);
  assert.deepEqual(m.daily.map((d) => d.settlements), [2, 1, 1]);
  assert.ok(Math.abs(m.daily[0]!.fundingRate! - 0.002) < 1e-12);
  assert.equal(m.signChanges, 2);
});

test("stability CLI parses filters and rejects incompatible modes", () => {
  const p = parseArgs(["BTC", "--stability", "--days=5", "--exchanges", "hyperliquid,binance", "--csv"]);
  assert.deepEqual(p.stability?.symbols, ["BTC"]);
  assert.deepEqual(p.stability?.exchanges, ["hyperliquid", "binance"]);
  assert.equal(p.stability?.days, 5);
  assert.equal(p.csv, true);
  assert.throws(() => parseArgs(["--stability", "--watch", "5"]), /cannot be used/);
  assert.throws(() => parseArgs(["--stability", "--json", "--csv"]), /either/);
  assert.throws(() => parseArgs(["--stability", "--days", "91"]), /days/);
});
