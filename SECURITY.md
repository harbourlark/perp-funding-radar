# Security Policy

## Scope

`perp-funding-radar` queries public market data endpoints only and does not require API keys, private keys, or wallet credentials.

If you extend the library to use authenticated endpoints on any exchange SDK:
- Always enforce strict IP whitelists on API keys.
- Grant only the minimum permissions required for your integration (never enable withdrawal permissions for trading or monitoring scripts).
- On Hyperliquid, use a dedicated API/agent wallet without withdrawal rights.

## Reporting a vulnerability

Please report security issues privately by opening a GitHub Security Advisory on `harbourlark/perp-funding-radar` rather than filing a public issue with exploit details.
