import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { analyseFundingRecordings, fundingRecordingToCsv } from "../src/recordings.js";
import { parseArgs } from "../src/cli.js";
import { recordFundingMonitor } from "../src/monitor.js";
import type { ExchangeId, RadarResult } from "../src/types.js";

const run = promisify(execFile);

function poll(seconds: number, values: [ExchangeId, number][], failed: ExchangeId[] = []): RadarResult {
  return {
    fetchedAt: new Date(Date.UTC(2026, 11, 31, 12, 0, seconds)).toISOString(),
    symbols: ["BTC"],
    snapshots: values.map(([exchange, apr]) => ({
      exchange, symbol: "BTC", contract: exchange === "hyperliquid" ? "BTC" : "BTCUSDT",
      fundingRate: apr / 100 / 365 / 24, intervalHours: 1, annualisedAprPct: apr,
    })),
    spreads: [],
    errors: failed.map((exchange) => ({ exchange, message: "unavailable" })),
  };
}

test("recording analysis weights time, excludes gaps and reports recorded events", async () => {
  const dir = await mkdtemp(join(tmpdir(), "funding-recording-"));
  try {
    const file = join(dir, "funding.ndjson");
    await recordFundingMonitor(file, poll(0, [["hyperliquid", 10], ["binance", 4]]), [{
      time: poll(0, []).fetchedAt, type: "triggered", condition: "funding",
      symbol: "BTC", exchange: "hyperliquid", value: 10, threshold: 8, message: "triggered",
    }]);
    await recordFundingMonitor(file, poll(60, [["hyperliquid", -20], ["binance", 6]]), []);
    await recordFundingMonitor(file, poll(180, [["hyperliquid", 5]], ["binance"]), []);
    await recordFundingMonitor(file, poll(1000, [["hyperliquid", 15], ["binance", 3]]), []);
    const result = await analyseFundingRecordings(file);
    assert.equal(result.polls, 4);
    assert.equal(result.pollsWithErrors, 1);
    const h = result.markets.find((m) => m.exchange === "hyperliquid")!;
    assert.equal(h.observations, 4);
    assert.equal(h.meanAprPct, 2.5);
    assert.equal(h.coveredSeconds, 180);
    assert.ok(Math.abs(h.timeWeightedAprPct! - (-10)) < 1e-10);
    assert.equal(h.reversals, 2);
    assert.equal(h.gapCount, 1);
    assert.ok(Math.abs(h.estimatedFundingRate - (-1800 / 100 / (365 * 24 * 3600))) < 1e-15);
    assert.equal(result.spreads[0]!.observations, 3);
    assert.equal(result.spreads[0]!.maxAprSpreadPct, 26);
    assert.deepEqual(result.venueErrors, [{ exchange: "binance", count: 1 }]);
    assert.equal(result.events.triggered, 1);
    assert.equal(fundingRecordingToCsv(result).trim().split("\n").length, 3);

    const filtered = await analyseFundingRecordings(file, {
      symbols: ["BTCUSDT"], exchanges: ["binance"],
      start: "2026-12-31T12:01:00Z", end: "2026-12-31",
    });
    assert.equal(filtered.markets.length, 1);
    assert.equal(filtered.markets[0]!.observations, 2);
    assert.equal(filtered.events.triggered, 0);
    assert.equal((await analyseFundingRecordings(file, { symbols: ["ETH"] })).markets.length, 0);

    // Run the CLI compiled by the test build.
    const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const out = await run(process.execPath, [cli, "--analyse-recording", file, "--json"]);
    assert.equal((JSON.parse(out.stdout) as { polls: number }).polls, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recording analysis combines files and handles duplicate polls and damaged lines", async () => {
  const dir = await mkdtemp(join(tmpdir(), "funding-recording-"));
  try {
    const a = join(dir, "a.ndjson");
    const b = join(dir, "b.ndjson");
    const first = JSON.stringify(poll(0, [["hyperliquid", 10]]));
    const second = JSON.stringify(poll(60, [["hyperliquid", 20]]));
    await writeFile(a, first + "\n" + second + "\n");
    await writeFile(b, second + "\n" + '{"fetchedAt":');
    const result = await analyseFundingRecordings([a, b]);
    assert.equal(result.polls, 2);
    assert.equal(result.duplicatePolls, 1);
    assert.match(result.warnings.join("\n"), /incomplete final line/);
    await assert.rejects(analyseFundingRecordings([b, a]), /invalid JSON/);
    await writeFile(b, "bad json\n" + second + "\n");
    await assert.rejects(analyseFundingRecordings(b), /b.ndjson:1: invalid JSON/);
    await writeFile(b, first + "\n");
    await assert.rejects(analyseFundingRecordings([a, b]), /chronological/);
    await writeFile(b, '{"fetchedAt":"2026-12-31T12:00:00Z","snapshots":[{}]}\n');
    await assert.rejects(analyseFundingRecordings(b), /invalid funding snapshot/);
    await writeFile(b, "");
    assert.equal((await analyseFundingRecordings(b)).polls, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recording CLI filters all recorded symbols by default and rejects incompatible modes", () => {
  const parsed = parseArgs(["--analyse-recording", "data.ndjson", "--csv", "--max-gap=60"]);
  assert.deepEqual(parsed.recording, { file: "data.ndjson", maxGapSec: 60 });
  assert.equal(parsed.csv, true);
  assert.equal(parsed.history, undefined);
  assert.deepEqual(parseArgs(["HYPE", "--analyse-recording=data.ndjson"]).recording?.symbols, ["HYPE"]);
  for (const args of [
    ["--analyse-recording"], ["--max-gap", "10"],
    ["--analyse-recording", "x", "--watch", "5"],
    ["--analyse-recording", "x", "--json", "--csv"],
    ["--analyse-recording", "x", "--start", "2026-02-30"],
    ["--analyse-recording", "x", "--start", "2027-01-02", "--end", "2027-01-01"],
  ]) assert.throws(() => parseArgs(args));
});
