import { test } from "node:test";
import assert from "node:assert/strict";
import { toRate8h } from "../src/radar.js";
import { computeBasis } from "../src/basis.js";
import { parseArgs } from "../src/cli.js";
import type { FundingSnapshot } from "../src/types.js";

test("8h normalisation scales 1h and 4h rates", () => {
  assert.equal(toRate8h(0.0000125, 1), 0.0001);
  assert.equal(toRate8h(0.00005, 4), 0.0001);
  assert.equal(toRate8h(0.0001, 8), 0.0001);
  assert.equal(toRate8h(-0.0000125, 1), -0.0001);
});

const snap = (exchange: FundingSnapshot["exchange"], mark?: number, index?: number): FundingSnapshot => ({
  exchange,
  symbol: "BTC",
  contract: "BTCUSDT",
  fundingRate: 0.0001,
  intervalHours: 8,
  annualisedAprPct: 10.95,
  markPrice: mark,
  indexPrice: index,
});

test("basis in bps and simple annualisation", () => {
  const rows = computeBasis(
    [snap("binance", 100_100), snap("okx", undefined, 99_900), snap("bybit")],
    [
      { exchange: "binance", symbol: "BTC", pair: "BTCUSDT", price: 100_000, quote: "USDT" },
      { exchange: "okx", symbol: "BTC", pair: "BTC-USDT", price: 100_000, quote: "USDT" },
      { exchange: "bybit", symbol: "BTC", pair: "BTCUSDT", price: 100_000, quote: "USDT" },
    ],
  );
  assert.equal(rows.length, 2);
  const binance = rows.find((r) => r.exchange === "binance")!;
  assert.equal(binance.basisBps, 10);
  assert.equal(binance.basisAnnualisedPct, 36.5);
  assert.equal(binance.perpPriceSource, "mark");
  const okx = rows.find((r) => r.exchange === "okx")!;
  assert.equal(okx.basisBps, -10);
  assert.equal(okx.perpPriceSource, "index");
});

test("basis skips rows without a matching spot price", () => {
  const rows = computeBasis([snap("kraken", 100_000)], []);
  assert.equal(rows.length, 0);
});

test("CLI parses --basis and keeps existing flags", () => {
  const o = parseArgs(["BTC", "--basis", "--json", "--watch", "10"]);
  assert.equal(o.basis, true);
  assert.equal(o.json, true);
  assert.equal(o.watchSec, 10);
  assert.deepEqual(o.symbols, ["BTC"]);
  assert.equal(parseArgs([]).basis, false);
});
