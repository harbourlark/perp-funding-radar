import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExchangeId, FundingSnapshot, RadarResult } from "./types.js";

export interface FundingMonitorOptions {
  /** Absolute annualised funding rate, in percentage points. */
  fundingApr?: number;
  /** Cross-exchange difference in annualised funding rate, in percentage points. */
  spreadApr?: number;
  /** Emit an event when funding changes between positive and negative. */
  reversals?: boolean;
}

export interface FundingEvent {
  time: string;
  type: "triggered" | "resolved" | "reversal";
  condition: "funding" | "spread" | "reversal";
  symbol: string;
  exchange?: ExchangeId;
  value: number;
  previous?: number;
  threshold?: number;
  message: string;
}

export interface FundingMonitorState {
  version: 1;
  rules: string;
  rates: Record<string, FundingSnapshot>;
  active: Record<string, FundingEvent>;
}

export class FundingMonitorInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FundingMonitorInputError";
  }
}

export function validateMonitorOptions(options: FundingMonitorOptions): void {
  for (const name of ["fundingApr", "spreadApr"] as const) {
    const value = options[name];
    if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
      throw new FundingMonitorInputError(name + " must be a positive finite number");
    }
  }
  if (options.fundingApr === undefined && options.spreadApr === undefined && !options.reversals) {
    throw new FundingMonitorInputError("Set at least one funding monitor condition");
  }
}

function rulesKey(o: FundingMonitorOptions): string {
  return JSON.stringify({
    fundingApr: o.fundingApr ?? null,
    spreadApr: o.spreadApr ?? null,
    reversals: Boolean(o.reversals),
  });
}

export function createFundingMonitorState(options: FundingMonitorOptions): FundingMonitorState {
  validateMonitorOptions(options);
  return { version: 1, rules: rulesKey(options), rates: {}, active: {} };
}

const marketKey = (s: Pick<FundingSnapshot, "exchange" | "symbol" | "contract">): string =>
  JSON.stringify([s.exchange, s.symbol, s.contract]);

/** Compare one radar result with saved state without changing the supplied state. */
export function evaluateFundingMonitor(
  result: RadarResult,
  state: FundingMonitorState,
  options: FundingMonitorOptions,
): { events: FundingEvent[]; state: FundingMonitorState } {
  validateMonitorOptions(options);
  if (state.rules !== rulesKey(options)) {
    throw new FundingMonitorInputError("Saved monitor state uses different conditions; choose another state file");
  }
  const rates: FundingMonitorState["rates"] = { ...state.rates };
  const active: FundingMonitorState["active"] = { ...state.active };
  const events: FundingEvent[] = [];
  const time = result.fetchedAt;

  function condition(key: string, current: boolean, event: FundingEvent): void {
    const existing = Object.hasOwn(active, key) ? active[key] : undefined;
    if (current && !existing) {
      Object.defineProperty(active, key, { value: event, enumerable: true, writable: true, configurable: true });
      events.push(event);
    } else if (!current && existing) {
      delete active[key];
      events.push({
        ...event,
        type: "resolved",
        previous: existing.value,
        message: "Resolved: " + existing.message,
      });
    }
  }

  for (const snapshot of result.snapshots) {
    if (!Number.isFinite(snapshot.annualisedAprPct)) continue;
    const key = marketKey(snapshot);
    const previous = Object.hasOwn(rates, key) ? rates[key] : undefined;
    const value = snapshot.annualisedAprPct;
    const label = snapshot.exchange + " " + snapshot.contract;
    if (
      options.reversals &&
      previous &&
      ((previous.annualisedAprPct < 0 && value > 0) ||
        (previous.annualisedAprPct > 0 && value < 0))
    ) {
      events.push({
        time,
        type: "reversal",
        condition: "reversal",
        symbol: snapshot.symbol,
        exchange: snapshot.exchange,
        value,
        previous: previous.annualisedAprPct,
        message: label + " funding reversed from " + previous.annualisedAprPct.toFixed(2) +
          "% to " + value.toFixed(2) + "% annualised",
      });
    }
    if (options.fundingApr !== undefined) {
      condition("funding:" + key, Math.abs(value) >= options.fundingApr, {
        time,
        type: "triggered",
        condition: "funding",
        symbol: snapshot.symbol,
        exchange: snapshot.exchange,
        value,
        ...(previous ? { previous: previous.annualisedAprPct } : {}),
        threshold: options.fundingApr,
        message: label + " annualised funding is " + value.toFixed(2) +
          "% (absolute threshold " + options.fundingApr + "%)",
      });
    }
    // A zero rate does not erase the previous non-zero direction.
    if (value !== 0 || !previous) {
      Object.defineProperty(rates, key, {
        value: { ...snapshot }, enumerable: true, writable: true, configurable: true,
      });
    }
  }

  if (options.spreadApr !== undefined) {
    for (const spread of result.spreads) {
      condition("spread:" + spread.symbol, spread.aprSpreadPct >= options.spreadApr, {
        time,
        type: "triggered",
        condition: "spread",
        symbol: spread.symbol,
        value: spread.aprSpreadPct,
        threshold: options.spreadApr,
        message: spread.symbol + " funding spread is " + spread.aprSpreadPct.toFixed(2) +
          " annualised percentage points (" + spread.highest.exchange + " and " +
          spread.lowest.exchange + ")",
      });
    }
  }

  // Missing exchange or market data leaves its previous conditions unchanged.
  return { events, state: { version: 1, rules: state.rules, rates, active } };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseState(raw: unknown): FundingMonitorState {
  const bad = () => new FundingMonitorInputError("Invalid funding monitor state file");
  if (
    !isObject(raw) || raw.version !== 1 || typeof raw.rules !== "string" ||
    !isObject(raw.rates) || !isObject(raw.active)
  ) throw bad();
  for (const [key, s] of Object.entries(raw.rates)) {
    if (
      !isObject(s) || typeof s.exchange !== "string" || typeof s.symbol !== "string" ||
      typeof s.contract !== "string" || typeof s.annualisedAprPct !== "number" ||
      !Number.isFinite(s.annualisedAprPct) ||
      marketKey({ exchange: s.exchange as ExchangeId, symbol: s.symbol, contract: s.contract }) !== key
    ) throw bad();
  }
  for (const event of Object.values(raw.active)) {
    if (
      !isObject(event) || typeof event.message !== "string" ||
      typeof event.value !== "number" || !Number.isFinite(event.value)
    ) throw bad();
  }
  // The checks above validate the fields consumed by evaluateFundingMonitor.
  return raw as unknown as FundingMonitorState;
}

export async function loadFundingMonitorState(
  path: string,
  options: FundingMonitorOptions,
): Promise<FundingMonitorState> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") return createFundingMonitorState(options);
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FundingMonitorInputError("Invalid JSON in funding monitor state file " + path);
  }
  const state = parseState(parsed);
  if (state.rules !== rulesKey(options)) {
    throw new FundingMonitorInputError("Saved monitor state uses different conditions; choose another state file");
  }
  return state;
}

export async function saveFundingMonitorState(path: string, state: FundingMonitorState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

export async function recordFundingMonitor(
  path: string,
  result: RadarResult,
  events: FundingEvent[],
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify({ ...result, events }) + "\n", { mode: 0o600 });
}
