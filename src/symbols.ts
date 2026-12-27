/**
 * Symbol normalisation shared by the CLI and the library.
 *
 * Users can pass a base asset (BTC), a venue contract name (BTCUSDT, BTC-USDT-SWAP,
 * BTC_USDT, XBTUSDTM, PF_XBTUSD), a comma-separated list, or a Hyperliquid HIP-3
 * market (xyz:TSLA). Everything is reduced to the upper-case base asset, except
 * HIP-3 names, which keep their lower-case DEX prefix (xyz:TSLA).
 */

const QUOTE_SUFFIXES = ["USDTM", "USDCM", "USDT", "USDC", "USD"];

function normaliseOne(raw: string): string {
  let s = raw.trim();
  if (!s) return "";

  const colon = s.indexOf(":");
  if (colon > 0 && colon < s.length - 1) {
    const dex = s.slice(0, colon).toLowerCase();
    const coin = s.slice(colon + 1).toUpperCase();
    return dex + ":" + coin;
  }

  s = s.toUpperCase();
  if (s.startsWith("PF_") || s.startsWith("PI_")) s = s.slice(3);
  s = s.replace(/-SWAP$/, "");
  s = s.replace(/[/_-]/g, "");
  for (const quote of QUOTE_SUFFIXES) {
    if (s.endsWith(quote) && s.length > quote.length) {
      s = s.slice(0, -quote.length);
      break;
    }
  }
  // Kraken and KuCoin use XBT for Bitcoin.
  if (s === "XBT") s = "BTC";
  return s;
}

/** Normalise and deduplicate requested symbols, splitting comma-separated entries. */
export function normaliseSymbols(inputs: readonly string[]): string[] {
  const out: string[] = [];
  for (const input of inputs) {
    for (const part of input.split(",")) {
      const sym = normaliseOne(part);
      if (sym && !out.includes(sym)) out.push(sym);
    }
  }
  return out;
}

/** Split a normalised symbol into a Hyperliquid HIP-3 DEX prefix and coin, if it has one. */
export function splitHip3(symbol: string): { dex: string; coin: string } | undefined {
  const colon = symbol.indexOf(":");
  if (colon <= 0) return undefined;
  return { dex: symbol.slice(0, colon), coin: symbol.slice(colon + 1) };
}
