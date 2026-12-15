# Skynet

Skynet is a browser-based paper-trading terminal with 64 crypto, FX, and commodity instruments. It includes a watchlist, interactive charts, market, limit and stop orders, a pending-order list, a portfolio, and simulated deposits and withdrawals.

This handoff is based on the private Skynet demo's source revision `db7a916`. It adds a platform-independent local runner and a configurable market-data bridge. The hosted demo uses the managed ChatGPT sign-in gateway. This source package can run locally without a ChatGPT account.

## Run locally

1. Install Node.js 22 or later, which includes npm.
2. Open a terminal in the extracted `Skynet_Source_Code` folder.
3. Run `npm run dev`.
4. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

The default local session starts in **Market data** with $100,000 in virtual cash, pulling live quotes and charts for all 64 instruments from the built-in Yahoo Finance adapter (crypto, FX, and commodities — no API key required). If the live feed is unreachable, the terminal falls back to Sample data automatically, and you can switch modes any time from the header. To force offline sample mode, copy `.env.example` to `.env` and set `SKYNET_DEV_DATA=sample`. No npm package installation is required.

## Source map

| Path | Purpose |
| --- | --- |
| `web/index.html` and `web/styles.css` | Trading terminal layout and visual design |
| `web/app.js` | Charts, watchlist, order ticket, portfolio, and funding screens |
| `web/ledger.js` | Simulated orders, reservations, fills, deposits, and withdrawals |
| `worker/index.js` | Worker entry point and HTTP routes |
| `worker/instruments.js` | Instrument catalogue and provider symbol mappings |
| `worker/providers/yahoo-data.js` | Built-in live feed (Yahoo Finance) for all 64 instruments, quotes and charts |
| `worker/providers/public-data.js` | Kraken and Gold API integrations (fallback for coins Yahoo omits) |
| `worker/providers/custom-data.js` | Optional server-side market-data bridge |
| `worker/identity.js` | Server-side identity boundary for managed sign-in or your auth provider |
| `scripts/dev.mjs` | Loopback-only local preview |
| `docs/INTEGRATIONS.md` | API contracts, external auth hookup, and payment or broker integration boundaries |

## Build and verify

```bash
npm run build
npm run validate
```

The build creates a self-contained ESM Worker at `dist/server/index.js`. It serves the browser files and the read-only market-data API. Build from the source files when making changes instead of editing the generated bundle.

Portfolio state and activity are saved per account and per mode in that browser. Pending orders are evaluated while the terminal is open. All orders, deposits, and withdrawals in the current implementation are simulated. The optional market bridge connects prices and candles. Payment, brokerage, and external identity services require their own server-side integrations.
