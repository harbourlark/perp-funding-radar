import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { Script } from "node:vm";
import { createFundingServer, type FundingServer, type FundingServerData, type FundingServerOptions } from "../src/server.js";
import { parseArgs } from "../src/cli.js";
import { DASHBOARD_JS } from "../src/dashboard.js";
import type { FundingSnapshot } from "../src/types.js";
import type { FundingHistoryOptions, FundingHistoryResult } from "../src/history.js";

function snapshot(exchange: FundingSnapshot["exchange"], apr: number, symbol = "BTC"): FundingSnapshot {
  return { exchange, symbol, contract: symbol, fundingRate: apr / 36500 * (exchange === "hyperliquid" ? 1 : 8) / 24,
    intervalHours: exchange === "hyperliquid" ? 1 : 8, annualisedAprPct: apr, markPrice: 100 };
}

function data(empty = false): FundingServerData {
  const fetchedAt = new Date().toISOString();
  const snapshots = empty ? [] : [
    snapshot("hyperliquid", 12), snapshot("binance", 8), snapshot("okx", -2),
    snapshot("hyperliquid", 5, "ETH"), snapshot("binance", 3, "ETH"),
  ];
  return {
    fetchedAt, symbols: ["BTC", "ETH"],
    basis: snapshots.map((s) => ({
      exchange: s.exchange, symbol: s.symbol, contract: s.contract, perpPrice: 100,
      perpPriceSource: "mark", spotPair: s.symbol + "USDT", spotPrice: 100, spotQuote: "USDT",
      basisBps: 0, basisAnnualisedPct: 0,
    })),
    errors: empty ? [{ exchange: "hyperliquid", message: "unavailable" }] : [],
    funding: { fetchedAt, symbols: ["BTC", "ETH"], snapshots, spreads: [], errors: empty ? [{ exchange: "hyperliquid", message: "unavailable" }] : [] },
  };
}

async function start(options: FundingServerOptions = {}): Promise<{ app: FundingServer; url: string }> {
  const app = createFundingServer({
    symbols: ["BTC", "ETH"], exchanges: ["hyperliquid", "binance", "okx"],
    intervalSec: 0, loadData: async () => data(), ...options,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  return { app, url: "http://127.0.0.1:" + (app.server.address() as AddressInfo).port };
}

test("server shares concurrent polls and filters funding, basis, spreads and CSV", async () => {
  let calls = 0;
  const { app, url } = await start({
    loadData: async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return data();
    },
  });
  try {
    const responses = await Promise.all([
      fetch(url + "/api/funding?symbols=BTC&exchanges=binance,okx"),
      fetch(url + "/api/basis?symbols=ETH"),
      fetch(url + "/api/funding?symbols=ETH&format=csv"),
    ]);
    assert.equal(calls, 1);
    const funding = await responses[0]!.json() as FundingServerData["funding"];
    assert.deepEqual(funding.snapshots.map((s) => s.exchange), ["binance", "okx"]);
    assert.equal(funding.spreads[0]!.aprSpreadPct, 10);
    const basis = await responses[1]!.json() as FundingServerData;
    assert.equal(basis.basis.length, 2);
    assert.ok(basis.basis.every((b) => b.symbol === "ETH"));
    const csv = await responses[2]!.text();
    assert.equal(csv.trim().split("\n").length, 3);
    assert.match(csv, /,ETH,/);
    for (const path of [
      "/api/funding?symbols=SOL", "/api/funding?symbols=", "/api/funding?exchanges=kraken",
      "/api/funding?format=xml", "/api/funding?unknown=1", "/api/funding?symbols=BTC&symbols=ETH",
      "/api/history", "/api/history?symbols=BTC&days=91", "/api/timeline?limit=0",
    ]) {
      assert.equal((await fetch(url + path)).status, 400, path);
    }
    assert.equal((await fetch(url + "/missing")).status, 404);
    assert.equal((await fetch(url + "/api/funding", { method: "POST" })).status, 405);
    const head = await fetch(url + "/", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    const page = await fetch(url + "/");
    assert.match(await page.text(), /Perp Funding Radar/);
    assert.ok(page.headers.get("content-security-policy"));
    new Script(DASHBOARD_JS);
    assert.equal(calls, 1);
  } finally {
    await app.close();
  }
});

test("server retains a bounded timeline and marks the last snapshot stale after failure", async () => {
  let fail = true;
  const { app, url } = await start({ timelineSize: 2, loadData: async () => data(fail) });
  try {
    assert.equal((await fetch(url + "/health")).status, 503);
    assert.equal((await fetch(url + "/api/funding")).status, 503);
    fail = false;
    await app.refresh();
    await app.refresh();
    await app.refresh();
    const timeline = await (await fetch(url + "/api/timeline?symbols=BTC&exchanges=hyperliquid,binance")).json() as {
      points: { snapshots: FundingSnapshot[]; spreads: { aprSpreadPct: number }[] }[];
    };
    assert.equal(timeline.points.length, 2);
    assert.equal(timeline.points[0]!.snapshots.length, 2);
    assert.equal(timeline.points[0]!.spreads[0]!.aprSpreadPct, 4);
    assert.equal((await (await fetch(url + "/health")).json() as { status: string }).status, "ok");
    fail = true;
    await assert.rejects(app.refresh());
    const stale = await (await fetch(url + "/api/funding")).json() as { stale: boolean; snapshots: FundingSnapshot[] };
    assert.equal(stale.stale, true);
    assert.equal(stale.snapshots.length, 5);
    assert.equal((await (await fetch(url + "/health")).json() as { status: string }).status, "degraded");
  } finally {
    await app.close();
  }
});

test("server caches settled history and retries failed history requests", async () => {
  let calls = 0;
  let fail = true;
  const { app, url } = await start({
    loadHistory: async (o: FundingHistoryOptions): Promise<FundingHistoryResult> => {
      calls++;
      if (fail) throw new Error("history unavailable");
      return {
        fetchedAt: new Date().toISOString(), start: "2026-12-01T00:00:00.000Z",
        end: "2026-12-02T00:00:00.000Z", symbols: o.symbols ?? [], series: [], errors: [],
      };
    },
  });
  try {
    const path = url + "/api/history?symbols=BTC&exchanges=hyperliquid&days=1";
    assert.equal((await fetch(path)).status, 502);
    fail = false;
    const results = await Promise.all([fetch(path), fetch(path)]);
    assert.deepEqual(results.map((r) => r.status), [200, 200]);
    assert.equal(calls, 2);
    const csv = await fetch(path + "&format=csv");
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
    assert.equal(calls, 2);
  } finally {
    await app.close();
  }
});

test("event stream sends initial and subsequent snapshots and closes cleanly", async () => {
  const { app, url } = await start({ intervalSec: 30 });
  const controller = new AbortController();
  try {
    const response = await fetch(url + "/api/events", { signal: controller.signal });
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (count: number) => {
      while ((text.match(/event: snapshot/g) ?? []).length < count) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Event stream ended early");
        text += decoder.decode(chunk.value, { stream: true });
      }
    };
    await until(1);
    const before = (text.match(/event: snapshot/g) ?? []).length;
    await app.refresh();
    await until(before + 1);
    await app.close();
  } finally {
    controller.abort();
    await app.close();
  }
});

test("CLI parses server options and rejects incompatible modes", () => {
  const parsed = parseArgs(["BTC", "--serve=8787", "--host", "::1", "--watch", "10"]);
  assert.equal(parsed.servePort, 8787);
  assert.equal(parsed.host, "::1");
  assert.equal(parsed.watchSec, 10);
  assert.equal(parseArgs(["--serve", "0"]).servePort, 0);
  assert.equal(parseArgs(["--serve", "8787"]).host, "127.0.0.1");
  for (const args of [
    ["--serve"], ["--serve", "65536"], ["--serve", "-1"], ["--serve", "1.5"],
    ["--host", "127.0.0.1"], ["--serve", "8787", "--history"],
    ["--serve", "8787", "--json"], ["--serve", "8787", "--alert-reversals"],
  ]) assert.throws(() => parseArgs(args));
});
