# Skynet integration guide

## 1. Market data

The built-in adapter reads Kraken spot ticker and candle data and Gold API metal quotes. Use `worker/instruments.js` for app instrument IDs and provider symbols. Instruments without a live mapping are available in Sample data mode. TradingView links lead to external reference charts and are independent of the quotes used by the simulator.

Connect another provider through a server-side HTTPS service. Have that service fetch or subscribe to the vendor feed, normalize it to the contracts below, and keep vendor credentials on the server. Skynet sends an optional bearer token to the bridge, then applies the normalized results over its built-in results. Missing or invalid bridge entries fall back to the built-in feed when available.

| Runtime setting | Value |
| --- | --- |
| `SKYNET_DEV_DATA` | `market` to test provider calls in the local runner |
| `SKYNET_MARKET_DATA_URL` | HTTPS base URL with a trailing slash recommended. For example, `https://prices.example.com/skynet/` |
| `SKYNET_MARKET_DATA_TOKEN` | Optional bearer credential for the bridge. Keep it in server-side secrets |
| `SKYNET_MARKET_DATA_HISTORY` | Set to `1` if the bridge implements the history endpoint |

The app refreshes quotes approximately every 15 seconds while its tab is visible. Requests to the bridge use a five-second deadline and do not follow redirects. Successful quote responses are cached for approximately 12 seconds and candles for 50 seconds. If your vendor provides a WebSocket, terminate it within your bridge and return the latest cached snapshot from the HTTPS routes below.

### GET /quotes

Return a JSON object keyed by Skynet instrument ID. `price` is a positive numeric USD quote per unit, `time` is a Unix timestamp in **milliseconds**, `feed` is `live`, `closed`, or `stale`, and `change` is a numeric percentage or `null`. Send the provider's observation time. The adapter downgrades live records older than three minutes to stale and skips timestamps more than one minute in the future. The simulator fills market orders only against an executable quote.

```json
{
  "WTI": {
    "price": 72.41,
    "time": 1797332400000,
    "feed": "live",
    "change": 0.48,
    "source": "Example provider"
  }
}
```

During testing, replace the example timestamp with the current observation time. Omit unsupported instruments. Keep each instrument's price unit consistent across quote and candle responses. If a new instrument is quoted in another currency, convert it to USD in the bridge or extend the simulator's conversion logic before making it available to trade.

### GET /history?market=WTI&interval=15

`market` is a Skynet instrument ID. Supported intervals are 5, 15, 60, 240, and 1440 minutes. Return candles as `[timestamp, open, high, low, close]`, with timestamps in Unix **seconds**. Skynet displays up to 80 candles. Return an empty candle array when data is unavailable.

```json
{
  "source": "Example provider",
  "candles": [
    [1797331500, 72.10, 72.50, 72.00, 72.30],
    [1797332400, 72.30, 72.52, 72.27, 72.41]
  ]
}
```

Provider references are available in the [Kraken market data documentation](https://docs.kraken.com/api-reference/market-data/get-ticker-information) and the [Gold API documentation](https://gold-api.com/docs).

## 2. Account login

The local runner injects a development identity and listens on `127.0.0.1`. Serve a public or shared deployment using a managed sign-in gateway or your own verified session layer.

| Deployment | Integration point |
| --- | --- |
| Managed ChatGPT Sites | Use a Site registered in your own workspace. Make a local `.openai/hosting.json` from the included example and set its project ID. Configure `SKYNET_TRUST_SITES_IDENTITY=1` only in the managed deployment, where the Sites gateway supplies the authenticated visitor headers. Configure access separately in Sites. |
| Your own runtime | Keep gateway header trust disabled. Verify the caller's session using your auth SDK and pass a server-only `resolveIdentity(request)` function to the Worker. Return a stable `{id, name}` for verified users and `null` for unauthenticated requests. Use a subject identifier qualified by issuer when accounts can come from multiple identity providers. |

For a self-hosted wrapper, configure `SKYNET_SIGN_IN_PATH` and `SKYNET_SIGN_OUT_PATH` to point to same-origin routes served by that wrapper. The Worker uses these paths for sign-in and sign-out links. Your wrapper owns redirects, callbacks, session handling and sign-out.

```js
import skynet from './dist/server/index.js';

// Call this from the host application after wiring in its auth provider.
export function handleSkynet(request, runtimeEnv, auth) {
  return skynet.fetch(request, {
    ...runtimeEnv,
    SKYNET_SIGN_IN_PATH: '/auth/sign-in',
    SKYNET_SIGN_OUT_PATH: '/auth/sign-out',
    async resolveIdentity(currentRequest) {
      const session = await auth.getVerifiedSession(currentRequest);
      if (!session) return null;
      return {id: session.issuer + ':' + session.subject, name: session.displayName};
    },
  });
}
```

`getVerifiedSession` represents your deployed authentication SDK's verified session method. For OpenID Connect, follow your provider's web application setup and the [OpenID Connect specification](https://openid.net/specs/openid-connect-core-1_0.html).

## 3. Funding and brokerage

The current deposit, withdrawal, and order engine in `web/ledger.js` is a browser simulation. It remains the implementation for paper mode. If a later project adds real money or broker execution, use separate backend services for those actions.

| Integration | Where to wire it |
| --- | --- |
| Payment acceptance | Implement an authenticated deposit endpoint in a server-side funding service. Have it create a provider-hosted checkout or equivalent sandbox payment session and return the redirect or approved session details to the funding UI. |
| Withdrawals or payouts | Use an authenticated server-side payout workflow with account ownership checks, available balance, and payout status tracking. The demo withdrawal dialog is a UI starting point. |
| Payment webhooks | Add an isolated server endpoint, verify signatures using the provider SDK, and process events idempotently against a durable transaction record. Update balances from accepted provider events and reconciliation, rather than from the browser's success screen. |
| Broker or exchange execution | Add an authenticated server-side order service for the chosen broker's sandbox. Persist orders and executions in the backend, with idempotency, balance reservations, and reconciliation before adding live routing. |

Use separate environments and credentials for paper, sandbox, and any future real-money environment. Keep API keys, webhook secrets, broker credentials and payment details out of the browser bundle. For a payment provider example, see [Stripe's webhook documentation](https://docs.stripe.com/webhooks).
