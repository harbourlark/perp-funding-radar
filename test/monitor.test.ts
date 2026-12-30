import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFundingMonitorState, evaluateFundingMonitor, loadFundingMonitorState,
  saveFundingMonitorState, recordFundingMonitor,
} from "../src/monitor.js";
import { parseArgs } from "../src/cli.js";
import type { FundingSnapshot, RadarResult } from "../src/types.js";

function result(apr?: number): RadarResult {
  const snapshots: FundingSnapshot[] = apr === undefined ? [] : [{
    exchange: "hyperliquid", symbol: "BTC", contract: "BTC",
    fundingRate: apr / 100 / 365 / 24, intervalHours: 1, annualisedAprPct: apr,
  }];
  const other: FundingSnapshot = {
    exchange: "binance", symbol: "BTC", contract: "BTCUSDT",
    fundingRate: 0, intervalHours: 8, annualisedAprPct: 0,
  };
  if (apr !== undefined) snapshots.push(other);
  const sorted = [...snapshots].sort((a, b) => b.annualisedAprPct - a.annualisedAprPct);
  return {
    fetchedAt: "2026-12-30T20:00:00.000Z",
    symbols: ["BTC"],
    snapshots,
    spreads: sorted.length === 2 ? [{
      symbol: "BTC", highest: sorted[0]!, lowest: sorted[1]!,
      aprSpreadPct: sorted[0]!.annualisedAprPct - sorted[1]!.annualisedAprPct,
    }] : [],
    errors: apr === undefined ? [{ exchange: "hyperliquid", message: "timeout" }] : [],
  };
}

test("funding monitor emits threshold, resolution and reversal transitions across saved runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "funding-monitor-"));
  try {
    const options = { fundingApr: 20, spreadApr: 30, reversals: true };
    const statePath = join(dir, "state.json");
    const recordPath = join(dir, "record.ndjson");
    let state = createFundingMonitorState(options);
    let next = evaluateFundingMonitor(result(40), state, options);
    assert.deepEqual(next.events.map((e) => e.condition + ":" + e.type), ["funding:triggered", "spread:triggered"]);
    await saveFundingMonitorState(statePath, next.state);
    await recordFundingMonitor(recordPath, result(40), next.events);
    state = await loadFundingMonitorState(statePath, options);
    assert.equal(evaluateFundingMonitor(result(40), state, options).events.length, 0);
    next = evaluateFundingMonitor(result(), state, options);
    assert.equal(next.events.length, 0);
    assert.deepEqual(next.state, state);
    next = evaluateFundingMonitor(result(0), state, options);
    assert.deepEqual(next.events.map((e) => e.type), ["resolved", "resolved"]);
    next = evaluateFundingMonitor(result(-35), next.state, options);
    assert.deepEqual(next.events.map((e) => e.condition + ":" + e.type), [
      "reversal:reversal", "funding:triggered", "spread:triggered",
    ]);
    assert.equal(JSON.parse((await readFile(recordPath, "utf8")).trim()).events.length, 2);
    await assert.rejects(loadFundingMonitorState(statePath, { fundingApr: 10 }), /different conditions/);
    await writeFile(statePath, "{broken");
    await assert.rejects(loadFundingMonitorState(statePath, options), /Invalid JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI validates funding monitor options", () => {
  const o = parseArgs(["BTC", "--alert-funding=20", "--alert-spread", "10", "--alert-reversals", "--state", "s.json", "--record", "r.ndjson"]);
  assert.deepEqual(o.monitor, { fundingApr: 20, spreadApr: 10, reversals: true });
  assert.equal(o.stateFile, "s.json");
  assert.equal(o.recordFile, "r.ndjson");
  assert.throws(() => parseArgs(["--alert-funding", "0"]), /positive/);
  assert.throws(() => parseArgs(["--alert-reversals", "--history"]), /cannot be combined/);
  assert.throws(() => parseArgs(["--record", "r.ndjson"]), /require/);
  assert.throws(() => parseArgs(["--alert-reversals", "--state", "x", "--record", "x"]), /different files/);
});
