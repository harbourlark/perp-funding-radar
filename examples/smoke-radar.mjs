import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fetchFundingRadar, ALL_EXCHANGES } from "../dist/index.js";

const execFileAsync = promisify(execFile);
const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], {
      timeout: 25_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? "",
    };
  }
}

async function main() {
  const started = Date.now();

  // 1. --version
  const ver = await runCli(["--version"]);
  assert.equal(ver.code, 0, "--version should exit 0");
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+$/, "--version should print semver");
  console.log("[PASS] 1/10 --version:", ver.stdout.trim());

  // 2. --help
  const help = await runCli(["--help"]);
  assert.equal(help.code, 0, "--help should exit 0");
  for (const ex of ALL_EXCHANGES) {
    assert.ok(help.stdout.includes(ex), `--help should list ${ex}`);
  }
  console.log("[PASS] 2/10 --help lists all 10 exchanges");

  // 3. Unknown flag -> exit 2
  const badFlag = await runCli(["--unknown-flag"]);
  assert.equal(badFlag.code, 2, "unknown flag should exit 2");
  assert.match(badFlag.stderr, /Unknown option/);
  console.log("[PASS] 3/10 unknown flag rejected with exit code 2");

  // 4. Unknown exchange -> exit 2
  const badEx = await runCli(["BTC", "--exchanges=hyperliquid,notanexchange"]);
  assert.equal(badEx.code, 2, "unknown exchange should exit 2");
  assert.match(badEx.stderr, /Unknown exchange/);
  console.log("[PASS] 4/10 unknown exchange rejected with exit code 2");

  // 5. Invalid --watch -> exit 2
  const badWatch = await runCli(["BTC", "--watch=1"]);
  assert.equal(badWatch.code, 2, "invalid --watch should exit 2");
  console.log("[PASS] 5/10 invalid --watch rejected with exit code 2");

  // 6. Live CLI --json across Hyperliquid, Binance, and OKX
  const jsonRun = await runCli([
    "BTC",
    "ETH",
    "--exchanges=hyperliquid,binance,okx",
    "--json",
    "--timeout=15000",
  ]);
  assert.equal(jsonRun.code, 0, `live --json failed: ${jsonRun.stderr}`);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.deepEqual(parsed.symbols, ["BTC", "ETH"]);
  assert.ok(parsed.snapshots.length >= 4, `expected >=4 snapshots, got ${parsed.snapshots.length}`);
  assert.ok(parsed.spreads.length >= 2, `expected >=2 spreads, got ${parsed.spreads.length}`);
  console.log(
    `[PASS] 6/10 live CLI --json returned ${parsed.snapshots.length} snapshots and ${parsed.spreads.length} spreads`
  );

  // 7. Live CLI table mode
  const tableRun = await runCli(["BTC", "--exchanges", "hyperliquid,okx,htx"]);
  assert.equal(tableRun.code, 0, `live table failed: ${tableRun.stderr}`);
  assert.ok(tableRun.stdout.includes("Perp Funding Radar"));
  assert.ok(tableRun.stdout.includes("Cross-exchange APR spreads:"));
  console.log("[PASS] 7/10 live CLI table mode rendered snapshots and spread summary");

  // 8. Programmatic API deduplicates symbols & exchanges
  const apiRes = await fetchFundingRadar({
    symbols: ["BTC", "btc", "ETH"],
    exchanges: ["hyperliquid", "hyperliquid", "bybit", "bitget"],
    timeoutMs: 15_000,
  });
  assert.deepEqual(apiRes.symbols, ["BTC", "ETH"]);
  assert.ok(apiRes.snapshots.length >= 4, "programmatic API should return >=4 snapshots");
  assert.equal(
    apiRes.spreads.filter((s) => s.symbol === "BTC").length,
    1,
    "BTC spread should not be duplicated"
  );
  console.log(
    `[PASS] 8/10 programmatic fetchFundingRadar deduplicated inputs (${apiRes.snapshots.length} snapshots, ${apiRes.spreads.length} spreads)`
  );

  // 9. Live CLI --basis table covers all 10 venues
  const basisRun = await runCli(["BTC", "--basis"]);
  assert.equal(basisRun.code, 0, "live --basis failed: " + basisRun.stderr);
  assert.ok(basisRun.stdout.includes("Spot-perp basis"), "--basis should print the basis table");
  assert.ok(basisRun.stdout.includes("8H RATE"), "table should include the 8h normalised rate column");
  const basisRows = basisRun.stdout.split("\n").filter((l) => /^(BTC)\s+\S+\s+[\d.]+\s+\S+\s+[\d.]+\s+[+-][\d.]+\s+[+-][\d.]+%/.test(l));
  assert.ok(basisRows.length >= 8, "expected basis rows from at least 8 venues, got " + basisRows.length);
  console.log("[PASS] 9/10 live CLI --basis rendered " + basisRows.length + " basis rows");

  // 10. Live JSON with --basis includes Coinbase and fundingRate8h
  const basisJson = await runCli(["BTC", "ETH", "--basis", "--json"]);
  assert.equal(basisJson.code, 0, "live --basis --json failed: " + basisJson.stderr);
  const bj = JSON.parse(basisJson.stdout);
  const venues = new Set(bj.snapshots.map((s) => s.exchange));
  assert.ok(venues.has("coinbase"), "Coinbase perpetual-style futures should be included");
  assert.ok(bj.snapshots.every((s) => typeof s.fundingRate8h === "number"), "every snapshot should carry fundingRate8h");
  assert.ok(Array.isArray(bj.basis) && bj.basis.length >= 8, "JSON should include basis rows");
  console.log("[PASS] 10/10 live --basis --json: " + venues.size + " venues, " + bj.basis.length + " basis rows, Coinbase included");

  console.log(`\nAll 10 live smoke checks passed in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
