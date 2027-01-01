import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fetchBasis, type BasisResult } from "./basis.js";
import { ALL_EXCHANGES } from "./exchanges/index.js";
import { formatError } from "./errors.js";
import { fetchFundingHistory, fundingHistoryToCsv, type FundingHistoryOptions, type FundingHistoryResult } from "./history.js";
import { DEFAULT_SYMBOLS, toRate8h } from "./radar.js";
import { normaliseSymbols } from "./symbols.js";
import type { ExchangeId, FundingSnapshot, RadarOptions, RadarResult } from "./types.js";
import { DASHBOARD_HTML, DASHBOARD_JS, DASHBOARD_CSS } from "./dashboard.js";

export type FundingServerData = BasisResult & { funding: RadarResult };

export interface FundingServerOptions extends RadarOptions {
  /** Seconds between background polls. 0 refreshes on demand only. Default 30. */
  intervalSec?: number;
  /** Number of recent polls retained in memory. Default 120. */
  timelineSize?: number;
  /** Custom loaders, mainly for testing or for wrapping the SDK requests. */
  loadData?: (options: RadarOptions) => Promise<FundingServerData>;
  loadHistory?: (options: FundingHistoryOptions) => Promise<FundingHistoryResult>;
}

export interface FundingTimelinePoint {
  fetchedAt: string;
  snapshots: Pick<FundingSnapshot, "exchange" | "symbol" | "contract" | "annualisedAprPct" | "markPrice">[];
  spreads: { symbol: string; aprSpreadPct: number }[];
}

export interface FundingServer {
  server: Server;
  refresh: () => Promise<FundingServerData>;
  close: () => Promise<void>;
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function csvCell(value: string | number | boolean | undefined): string {
  if (value === undefined) return "";
  let text = String(value);
  // Prevent spreadsheet applications from interpreting text as a formula.
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function fundingSnapshotsToCsv(result: RadarResult): string {
  const lines = [
    ["fetchedAt", "exchange", "symbol", "contract", "fundingRate", "intervalHours", "fundingRate8h",
      "annualisedAprPct", "markPrice", "indexPrice", "nextFundingTime"].join(","),
  ];
  for (const s of result.snapshots) {
    lines.push([
      result.fetchedAt, s.exchange, s.symbol, s.contract, s.fundingRate, s.intervalHours,
      s.fundingRate8h ?? toRate8h(s.fundingRate, s.intervalHours), s.annualisedAprPct,
      s.markPrice, s.indexPrice, s.nextFundingTime,
    ].map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

/** Create a read-only HTTP server. The caller starts it with server.listen(). */
export function createFundingServer(options: FundingServerOptions = {}): FundingServer {
  const requested = normaliseSymbols(options.symbols ?? []);
  const symbols = requested.length ? requested : [...DEFAULT_SYMBOLS];
  const exchanges = [...new Set(options.exchanges?.length ? options.exchanges : ALL_EXCHANGES)];
  for (const ex of exchanges) {
    if (!ALL_EXCHANGES.includes(ex)) throw new Error("Unknown exchange: " + ex);
  }
  const intervalSec = options.intervalSec ?? 30;
  if (!Number.isFinite(intervalSec) || (intervalSec !== 0 && (intervalSec < 5 || intervalSec > 86_400))) {
    throw new Error("intervalSec must be 0 or between 5 and 86400 seconds");
  }
  const timelineSize = options.timelineSize ?? 120;
  if (!Number.isInteger(timelineSize) || timelineSize < 1 || timelineSize > 10_000) {
    throw new Error("timelineSize must be an integer between 1 and 10000");
  }
  const timeoutMs = options.timeoutMs ?? 12_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs must be a positive finite number");

  const loadData = options.loadData ?? fetchBasis;
  const loadHistory = options.loadHistory ?? fetchFundingHistory;
  const clients = new Set<ServerResponse>();
  const timeline: FundingTimelinePoint[] = [];
  const historyCache = new Map<string, { expires: number; value: Promise<FundingHistoryResult> }>();
  let latest: FundingServerData | undefined;
  let inflight: Promise<FundingServerData> | undefined;
  let lastAttempt = 0;
  let lastError: string | undefined;
  let sequence = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let activeHistory = 0;

  function state() {
    return {
      sequence,
      stale: lastError !== undefined,
      ...(lastError !== undefined ? { refreshError: lastError } : {}),
    };
  }

  function snapshotEvent() {
    return latest ? { ...latest, ...state() } : { ...state() };
  }

  function sendEvent(res: ServerResponse, name: string, data: unknown): void {
    if (res.destroyed || res.writableEnded) return;
    // Drop clients that cannot keep up rather than buffering without limit.
    if (res.writableLength > 2_000_000) {
      clients.delete(res);
      res.destroy();
      return;
    }
    res.write("id: " + sequence + "\nevent: " + name + "\ndata: " + JSON.stringify(data) + "\n\n");
  }

  function broadcast(): void {
    const data = snapshotEvent();
    for (const client of clients) sendEvent(client, latest ? "snapshot" : "unavailable", data);
  }

  function refresh(): Promise<FundingServerData> {
    if (closed) return Promise.reject(new Error("Funding server is closed"));
    if (inflight) return inflight;
    lastAttempt = Date.now();
    inflight = (async () => {
      try {
        const data = await loadData({ symbols: [...symbols], exchanges: [...exchanges], timeoutMs });
        if (!data.funding.snapshots.length) {
          throw new Error("No funding data returned. " +
            data.errors.map((e) => e.exchange + ": " + e.message).join("; "));
        }
        if (!closed) {
          latest = data;
          lastError = undefined;
          sequence++;
          timeline.push({
            fetchedAt: data.funding.fetchedAt,
            snapshots: data.funding.snapshots.map((s) => ({
              exchange: s.exchange, symbol: s.symbol, contract: s.contract,
              annualisedAprPct: s.annualisedAprPct,
              ...(s.markPrice !== undefined ? { markPrice: s.markPrice } : {}),
            })),
            spreads: data.funding.spreads.map((s) => ({ symbol: s.symbol, aprSpreadPct: s.aprSpreadPct })),
          });
          if (timeline.length > timelineSize) timeline.splice(0, timeline.length - timelineSize);
        }
        return data;
      } catch (error) {
        if (!closed) {
          lastError = formatError(error);
          sequence++;
        }
        throw error;
      } finally {
        inflight = undefined;
        lastAttempt = Date.now();
        if (!closed) broadcast();
      }
    })();
    return inflight;
  }

  async function current(): Promise<FundingServerData> {
    const ttl = (intervalSec || 30) * 1000;
    const due = lastAttempt === 0 || Date.now() - lastAttempt >= ttl;
    if (inflight) {
      // Background updates do not block readers when a previous snapshot exists.
      if (latest && intervalSec !== 0) return latest;
      try {
        return await inflight;
      } catch (error) {
        if (latest) return latest;
        throw new RequestError(503, formatError(error));
      }
    }
    if (due) {
      try {
        return await refresh();
      } catch (error) {
        if (latest) return latest;
        throw new RequestError(503, formatError(error));
      }
    }
    if (latest) return latest;
    throw new RequestError(503, lastError ?? "No funding data available");
  }

  function filters(url: URL, allowed: string[]) {
    const p = url.searchParams;
    for (const key of p.keys()) {
      if (!allowed.includes(key)) throw new RequestError(400, "Unknown parameter: " + key);
      if (p.getAll(key).length > 1) throw new RequestError(400, "Repeated parameter: " + key);
    }
    let selectedSymbols = [...symbols];
    let selectedExchanges = [...exchanges];
    if (p.has("symbols")) {
      selectedSymbols = normaliseSymbols([p.get("symbols") ?? ""]);
      if (!selectedSymbols.length || selectedSymbols.some((s) => !symbols.includes(s))) {
        throw new RequestError(400, "symbols must be chosen from: " + symbols.join(", "));
      }
    }
    if (p.has("exchanges")) {
      const raw = (p.get("exchanges") ?? "").split(",").map((s) => s.trim().toLowerCase());
      const found: ExchangeId[] = [];
      for (const name of raw) {
        const ex = exchanges.find((e) => e === name);
        if (!ex) throw new RequestError(400, "exchanges must be chosen from: " + exchanges.join(", "));
        if (!found.includes(ex)) found.push(ex);
      }
      selectedExchanges = found;
    }
    const format = p.get("format") ?? "json";
    if (format !== "json" && format !== "csv") throw new RequestError(400, "format must be json or csv");
    return { selectedSymbols, selectedExchanges, format };
  }

  function getHistory(symbol: string, selectedExchanges: ExchangeId[], days: number): Promise<FundingHistoryResult> {
    const key = JSON.stringify([symbol, selectedExchanges, days]);
    const cached = historyCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    historyCache.delete(key);
    for (const [k, entry] of historyCache) {
      if (entry.expires <= Date.now()) historyCache.delete(k);
    }
    if (activeHistory >= 4) throw new RequestError(503, "Too many history requests; try again shortly");
    activeHistory++;
    const value = Promise.resolve().then(() => loadHistory({
      symbols: [symbol], exchanges: selectedExchanges, days, timeoutMs,
    }));
    const entry = { expires: Date.now() + 300_000, value };
    historyCache.set(key, entry);
    if (historyCache.size > 40) {
      const first = historyCache.keys().next().value;
      if (first !== undefined) historyCache.delete(first);
    }
    value.then(
      (result) => {
        activeHistory--;
        if (result.errors.length && historyCache.get(key) === entry) entry.expires = Date.now() + 30_000;
      },
      () => {
        activeHistory--;
        if (historyCache.get(key) === entry) historyCache.delete(key);
      },
    );
    return value;
  }

  function schedule(): void {
    if (closed || intervalSec === 0) return;
    pollTimer = setTimeout(() => {
      void refresh().catch(() => undefined).finally(schedule);
    }, intervalSec * 1000);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");

    const send = (status: number, type: string, body: string, filename?: string): void => {
      res.writeHead(status, {
        "Content-Type": type,
        ...(filename ? { "Content-Disposition": 'attachment; filename="' + filename + '"' } : {}),
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const json = (status: number, body: unknown): void =>
      send(status, "application/json; charset=utf-8", JSON.stringify(body) + "\n");

    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        throw new RequestError(405, "Only GET and HEAD are supported");
      }
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://localhost");
      } catch {
        throw new RequestError(400, "Invalid URL");
      }
      const path = url.pathname;
      if (path === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      const assets: Record<string, [string, string]> = {
        "/": ["text/html; charset=utf-8", DASHBOARD_HTML],
        "/dashboard.js": ["text/javascript; charset=utf-8", DASHBOARD_JS],
        "/dashboard.css": ["text/css; charset=utf-8", DASHBOARD_CSS],
      };
      if (Object.hasOwn(assets, path)) {
        const asset = assets[path]!;
        send(200, asset[0], asset[1]);
        return;
      }
      if (path === "/api/config") {
        json(200, { symbols, exchanges, intervalSec, timelineSize });
        return;
      }
      if (path === "/health") {
        const degraded = lastError !== undefined || (latest?.errors.length ?? 0) > 0;
        json(latest ? 200 : 503, {
          status: !latest ? "unavailable" : degraded ? "degraded" : "ok",
          fetchedAt: latest?.funding.fetchedAt ?? null,
          ...state(),
        });
        return;
      }
      if (path === "/api/events") {
        filters(url, []);
        if (req.method === "HEAD") {
          send(200, "text/event-stream", "");
          return;
        }
        if (clients.size >= 100) throw new RequestError(503, "Too many event stream clients");
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write("retry: 3000\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        res.on("close", () => clients.delete(res));
        if (latest) sendEvent(res, "snapshot", snapshotEvent());
        else void current().then((data) => {
          if (clients.has(res)) sendEvent(res, "snapshot", { ...data, ...state() });
        }).catch(() => undefined);
        return;
      }
      if (!["/api/funding", "/api/basis", "/api/timeline", "/api/history"].includes(path)) {
        throw new RequestError(404, "Not found");
      }
      const allowed = ["symbols", "exchanges"];
      if (path === "/api/funding" || path === "/api/history") allowed.push("format");
      if (path === "/api/history") allowed.push("days");
      if (path === "/api/timeline") allowed.push("limit");
      const f = filters(url, allowed);
      const match = (row: { symbol: string; exchange: ExchangeId }) =>
        f.selectedSymbols.includes(row.symbol) && f.selectedExchanges.includes(row.exchange);
      const venueErrors = <T extends { exchange: ExchangeId }>(errors: T[]) =>
        errors.filter((e) => f.selectedExchanges.includes(e.exchange));

      if (path === "/api/history") {
        const raw = url.searchParams.get("days") ?? "7";
        if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 90) {
          throw new RequestError(400, "days must be an integer between 1 and 90");
        }
        if (f.selectedSymbols.length !== 1) {
          throw new RequestError(400, "History requires one symbol, for example symbols=" + symbols[0]);
        }
        let result: FundingHistoryResult;
        try {
          result = await getHistory(f.selectedSymbols[0]!, f.selectedExchanges, Number(raw));
        } catch (error) {
          if (error instanceof RequestError) throw error;
          throw new RequestError(502, formatError(error));
        }
        if (f.format === "csv") send(200, "text/csv; charset=utf-8", fundingHistoryToCsv(result), "funding-history.csv");
        else json(200, result);
        return;
      }

      let limit = timelineSize;
      if (path === "/api/timeline" && url.searchParams.has("limit")) {
        const raw = url.searchParams.get("limit") ?? "";
        if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > timelineSize) {
          throw new RequestError(400, "limit must be an integer between 1 and " + timelineSize);
        }
        limit = Number(raw);
      }
      const data = await current();
      if (path === "/api/timeline") {
        const points = timeline.slice(-limit).map((point) => ({
          fetchedAt: point.fetchedAt,
          snapshots: point.snapshots.filter(match),
          spreads: point.snapshots.length === 0 ? [] : computeSpreadSummary(point.snapshots.filter(match), f.selectedSymbols),
        }));
        json(200, { ...state(), points });
        return;
      }
      if (path === "/api/basis") {
        json(200, {
          fetchedAt: data.fetchedAt, symbols: f.selectedSymbols,
          basis: data.basis.filter(match), errors: venueErrors(data.errors), ...state(),
        });
        return;
      }
      const snapshots = data.funding.snapshots.filter(match);
      const result: RadarResult = {
        fetchedAt: data.funding.fetchedAt,
        symbols: f.selectedSymbols,
        snapshots,
        spreads: [],
        errors: venueErrors(data.funding.errors),
      };
      for (const symbol of f.selectedSymbols) {
        const rows = snapshots.filter((s) => s.symbol === symbol)
          .sort((a, b) => b.annualisedAprPct - a.annualisedAprPct);
        const highest = rows[0];
        const lowest = rows[rows.length - 1];
        if (rows.length >= 2 && highest && lowest) {
          const original = data.funding.spreads.find((s) => s.symbol === symbol);
          const unfiltered = f.selectedExchanges.length === exchanges.length;
          result.spreads.push(unfiltered && original ? original : {
            symbol, highest, lowest,
            aprSpreadPct: Number((highest.annualisedAprPct - lowest.annualisedAprPct).toFixed(4)),
          });
        }
      }
      if (f.format === "csv") send(200, "text/csv; charset=utf-8", fundingSnapshotsToCsv(result), "funding.csv");
      else json(200, { ...result, ...state() });
    } catch (error) {
      if (!res.headersSent) json(error instanceof RequestError ? error.status : 500, { error: formatError(error) });
      else res.end();
    }
  }

  const server = createServer((req, res) => { void handle(req, res); });
  server.on("listening", () => {
    if (closed) return;
    if (heartbeat) clearInterval(heartbeat);
    if (pollTimer) clearTimeout(pollTimer);
    heartbeat = setInterval(() => {
      for (const client of clients) client.write(": heartbeat\n\n");
    }, 15_000);
    heartbeat.unref();
    if (intervalSec > 0) void refresh().catch(() => undefined).finally(schedule);
  });

  return {
    server,
    refresh,
    close: () => new Promise<void>((resolve, reject) => {
      closed = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (heartbeat) clearInterval(heartbeat);
      for (const client of clients) client.end();
      clients.clear();
      server.close((error?: NodeJS.ErrnoException) => {
        if (error && error.code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      });
      server.closeAllConnections();
    }),
  };
}

function computeSpreadSummary(
  rows: FundingTimelinePoint["snapshots"],
  symbols: string[],
): FundingTimelinePoint["spreads"] {
  const out: FundingTimelinePoint["spreads"] = [];
  for (const symbol of symbols) {
    const values = rows.filter((r) => r.symbol === symbol).map((r) => r.annualisedAprPct);
    if (values.length >= 2) {
      out.push({ symbol, aprSpreadPct: Number((Math.max(...values) - Math.min(...values)).toFixed(4)) });
    }
  }
  return out;
}
