export type ExchangeId =
  | "hyperliquid"
  | "binance"
  | "bybit"
  | "okx"
  | "bitget"
  | "gateio"
  | "kucoin"
  | "kraken"
  | "htx"
  | "coinbase";

export interface FundingSnapshot {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  /** Periodic funding rate as a decimal (e.g. 0.0001 = 0.01%). */
  fundingRate: number;
  /** Settlement interval in hours (e.g. 1 for Hyperliquid, 8 for most CEX perps). */
  intervalHours: number;
  /** Funding rate rescaled to an 8 hour window (fundingRate * (8 / intervalHours)). */
  fundingRate8h?: number;
  /** Annualised funding rate percentage (fundingRate * (24 / intervalHours) * 365 * 100). */
  annualisedAprPct: number;
  markPrice?: number;
  indexPrice?: number;
  nextFundingTime?: number;
}

export interface ExchangeError {
  exchange: ExchangeId;
  message: string;
}

export interface SymbolSpread {
  symbol: string;
  highest: FundingSnapshot;
  lowest: FundingSnapshot;
  /** Difference in annualised APR percentage points between highest and lowest venue. */
  aprSpreadPct: number;
}

export interface RadarResult {
  fetchedAt: string;
  symbols: string[];
  snapshots: FundingSnapshot[];
  spreads: SymbolSpread[];
  errors: ExchangeError[];
}

export interface RadarOptions {
  symbols?: string[];
  exchanges?: ExchangeId[];
  timeoutMs?: number;
}
