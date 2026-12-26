# multi-exchange-cointegration-cli

```sh
npm install multi-exchange-cointegration-cli
npx multi-exchange-cointegration-cli analyze gateio:BTC okx:BTC --format json
```

**Hyperliquid fee disclosure.** The installed `@siebly/hyperliquid-api` 1.2.0 SDK sets a referral code and may approve a **0.1% builder fee** during live use. It can submit additional signed actions for these purposes. Review this before enabling any private action.

To install from GitHub with Node.js 22.16+ and npm, use

```sh
npm install github:LostInSpacexoxo/multi-exchange-cointegration-cli
npx multi-exchange-cointegration-cli --help
```

This CLI and typed ESM library compare hourly markets across ten venues. Scans, analysis and order previews require no API keys. All commands default to dry-run. Statistical estimates offer no guarantee of future performance or executable prices. This project uses the Siebly SDKs because their TypeScript request and response types and built-in signing make exchange integration easy. The CLI uses REST, collects no telemetry and installs no postinstall hook.

## Keyless commands

Use `venue:ASSET` with an uppercase base asset. The first market is the dependent variable. Kraken and Coinbase use USD, Hyperliquid uses native perpetuals and mid prices, and the remaining venues use USDT spot markets. Kraken maps BTC to XBT. Use the venue's own asset spelling for other aliases.

```sh
npx multi-exchange-cointegration-cli scan binance:BTC,kraken:BTC coinbase:ETH,bybit:ETH gateio:BTC,okx:BTC
npx multi-exchange-cointegration-cli analyze binance:BTC kraken:BTC --holdout 30 --lag 1 --format csv
npx multi-exchange-cointegration-cli plan-order gateio:BTC okx:BTC --entry 1 --budget 80 --format json
npx multi-exchange-cointegration-cli execute gateio:BTC okx:BTC --entry 1 --budget 80
```

All commands take `--format table|json|csv`. Table is the default. CSV flattens nested fields, quotes cells and prefixes formula-like text with an apostrophe. Each scan argument is a comma-separated pair. The scanner accepts 1–45 pairs, fetches each market once with up to four concurrent workers, isolates venue failures and ranks by ascending residual test statistic. Failed pairs appear in the report. If all fail, the CLI exits nonzero. **Multiple comparisons increase false positives.** The reported 5% tests are unadjusted, including when you try several lags or reverse pairs.

The first example at the top returned the following public data on 2026-12-26. Values will change.

```json
{
  "left": "gateio:BTC",
  "right": "okx:BTC",
  "samples": 168,
  "lastTime": 1798318800000,
  "beta": 0.9999929034527985,
  "intercept": 0.0000656947183319545,
  "lag": 1,
  "adf": -7.688049729335001,
  "critical5": -3.372962073577396,
  "cointegrated": true,
  "halfLife": 0.42498442564809175,
  "meanReverting": true,
  "spread": 0.0000942695219912082,
  "z": 1.3199100500191767,
  "previousZ": 0.3700041231742546,
  "signal": "hold",
  "validation": null,
  "method": "Approximate Engle-Granger 5% residual test. Statistical estimates only, no guarantees."
}
```

With the lower example entry threshold of 1, the public dry-run preview for that candle produced these legs. The projected hourly total was 79.962559587 with two projected open orders in an empty journal.

| Symbol | Side | Limit | Quantity | Notional |
| --- | --- | ---: | ---: | ---: |
| BTC_USDT | sell | 49359.9 | 0.00081 | 39.981519 |
| BTC-USDT | buy | 49358.7 | 0.00081001 | 39.981040587 |

## Reading the estimates

- `--limit` defaults to 168 bars and accepts 60–299. Times are UTC opening timestamps in milliseconds. Only completed bars are aligned on exact timestamps. Invalid closes, duplicate times, gaps inside the overlap, singular fits and fewer than 60 training bars fail closed.
- The Engle–Granger test assumes two I(1) price series. Check this assumption separately. The regression is `log(left) = intercept + beta × log(right) + spread`. Direction matters. The second regression explains spread differences with the prior spread and `--lag` lagged differences (fixed 0–12, default 1), without a constant or trend.
- `adf` is the t-statistic on the lagged spread. The approximate 5% Engle–Granger residual critical value uses the [2010 response surface, two variables with a constant](https://github.com/statsmodels/statsmodels/blob/main/statsmodels/tsa/adfvalues.py#L261-L267). With `n = samples - 1` it is `-3.33613 - 6.1101/n - 6.823/n²`. A more negative statistic rejects no cointegration. Ordinary univariate ADF cutoffs would be inappropriate here.
- The Ornstein–Uhlenbeck estimate fits an AR(1) with intercept to the spread. For `0 < phi < 1`, half-life is `-log(2)/log(phi)` hours. Otherwise the continuous mean-reversion model is unsupported, with `meanReverting=false` and a null half-life. Negative coefficients can indicate oscillation.
- `--holdout 30` reserves the last 30 observations. Use 0 to disable or at least 20 for validation. Training fixes the intercept and hedge ratio. Later spreads provide a separate mean, half-life and RMS relative to training. A high RMS ratio indicates a larger spread out of sample. Validation is descriptive and assumes no transactions.
- The rolling z-score includes the latest completed spread and uses sample standard deviation over `--window` bars (default 30). An outward crossing of `--entry` (2) gives short spread above the band and long below, subject to cointegration and valid training and optional holdout half-lives. `--exit` (0.5) and `--stop` (4) mark absolute z-score zones. Exit and stop are informational. No background process monitors positions.

## Planning and live safeguards

Only positive-beta entries on the latest completed hour qualify. A missing crossing or failed safety check exits nonzero. `--budget` is gross quote value across both legs (default 100). The left target is budget divided by one plus beta. The right target is beta times rounded left notional. Limit prices use current public tickers rounded down for buys and up for sells, and quantities round down to whole lots. The plan checks public increments, base minimums and quote minimums, and rejects hedge error above 5% of the right leg. Hyperliquid uses [perpetual tick and size rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size) and a [10 USD minimum](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses).

This is a beta hedge. Unequal notionals, USD versus stablecoin basis, fees, funding, latency and independent fills leave exposure. USD and stablecoin quote units count one-for-one for caps. You need available spot inventory for sells and sufficient collateral for perpetuals. The tool reserves its local risk budget only. It does not check balances, borrow assets or reserve exchange funds.

| Hard limit | Amount |
| --- | ---: |
| Each limit order | 100 |
| Rolling hour | 250 |
| UTC calendar day | 500 |
| Open or pending orders | 3 |

- Only `execute`, `cancel-owned` and `status-owned` accept `--live`. Each live call also requires `--confirm`. Without both, no signed requests are sent. `plan-order` always previews. Live execution fetches a fresh plan, so prices and quantities can change from an earlier preview.
- Supply credentials through the process environment only. For each venue except Hyperliquid, use the uppercase venue name followed by `_API_KEY` and `_API_SECRET`. Coinbase uses a CDP key name and PEM signing key. Kraken expects a base64 secret. KuCoin, OKX and Bitget also require `_PASSPHRASE`. HTX needs `HTX_ACCOUNT_ID`. Hyperliquid uses only `HYPERLIQUID_PRIVATE_KEY`. Never pass credentials as arguments. Use narrowly scoped credentials without withdrawal access.
- Keep one trusted local journal at `~/.multi-exchange-cointegration-cli/orders.sqlite`. Protect it and keep the system clock accurate. The limits apply across credentials sharing this file. Separate machines or home directories do not share caps. A SQLite write transaction reserves both legs before submission. Fills and cancellations still count toward time limits. A pair cannot be submitted twice on one candle.
- Orders are sent sequentially. A partial or uncertain first response stops the second submission. A failure on the second leg can leave exposure. Review `results`, `filled` and `imbalance` immediately. An acknowledgment alone provides no fill guarantee. The CLI never automatically retries, cancels or hedges ambiguous submissions. Unknown outcomes and interrupted submissions retain pending slots. Reconcile them directly with the venue before further trading. Never delete or reset the journal to bypass a cap.
- Use the local `results[].id` with `status-owned` or `cancel-owned`. Both verify a credential-bound authentication code covering the journal ID, venue, symbol and exchange order ID, even for a dry preview. Run `status-owned` with both live flags for each acknowledged leg to refresh its cumulative fills. Asynchronous cancellation acknowledgments retain a slot until confirmed closed. Orders without a known venue ID require manual reconciliation. The CLI cannot cancel arbitrary venue IDs.

## ESM library

```ts
import { analyze, execute, fetchMarket, scan, type Pair } from 'multi-exchange-cointegration-cli'

const pair: Pair = [
  { venue: 'gateio', asset: 'BTC' },
  { venue: 'okx', asset: 'BTC' }
]
const [left, right] = await Promise.all(pair.map(m => fetchMarket(m)))
console.log(analyze(left.candles, right.candles, { holdout: 30 }))
console.log(await scan([pair], { lag: 2 }))
// Preview only. Rejects if there is no eligible entry.
console.log(await execute(pair, { budget: 80 }))
```

The package also exports `fetchRules`, `halfLife`, `planOrder`, `cancelOwned`, `statusOwned`, `caps`, `venues` and `symbolOf`. Private library actions require both `live: true` and `confirm: true`. The library builds the plan from public data before execution.

## SDKs and attribution

Signed orders and cancellations go through the installed SDK clients. The project keeps their default attribution. Local HTTP tests inspect the following order fields and headers.

| Venue | SDK and version | Source | Observed attribution |
| --- | --- | --- | --- |
| gateio | [gateio-api 1.9.0](https://www.npmjs.com/package/gateio-api) | [GitHub](https://github.com/sieblyio/gateio-api) | X-Gate-Channel-Id |
| kucoin | [kucoin-api 2.8.1](https://www.npmjs.com/package/kucoin-api) | [GitHub](https://github.com/sieblyio/kucoin-api) | KC-API-PARTNER and KC-API-PARTNER-SIGN |
| coinbase | [coinbase-api 1.6.0](https://www.npmjs.com/package/coinbase-api) | [GitHub](https://github.com/sieblyio/coinbase-api) | cbnode client_order_id prefix |
| hyperliquid | [@siebly/hyperliquid-api 1.2.0](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [GitHub](https://github.com/sieblyio/hyperliquid-api) | setReferrer and builder when approved |
| kraken | [@siebly/kraken-api 1.3.1](https://www.npmjs.com/package/@siebly/kraken-api) | [GitHub](https://github.com/sieblyio/kraken-api) | broker |
| htx | [@siebly/htx-api 1.2.1](https://www.npmjs.com/package/@siebly/htx-api) | [GitHub](https://github.com/sieblyio/htx-api) | channel_code and client-order-id prefix |
| binance | [binance 3.9.0](https://www.npmjs.com/package/binance) | [GitHub](https://github.com/sieblyio/binance) | x-C5MUFJUJ newClientOrderId prefix |
| bybit | [bybit-api 4.10.2](https://www.npmjs.com/package/bybit-api) | [GitHub](https://github.com/sieblyio/bybit-api) | x-referer |
| okx | [okx-api 3.4.0](https://www.npmjs.com/package/okx-api) | [GitHub](https://github.com/sieblyio/okx-api) | tag |
| bitget | [bitget-api 3.4.1](https://www.npmjs.com/package/bitget-api) | [GitHub](https://github.com/sieblyio/bitget-api) | X-CHANNEL-API-CODE |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
RUN_LIVE_TESTS=1 npm run test:live
```

Offline tests use synthetic data, temporary journals and loopback HTTP. The package check needs npm registry access and tar. The opt-in smoke test calls public BTC candles and tickers on all ten venues and fails if any venue fails. Without the environment gate it exits nonzero.

MIT license. See [LICENSE](LICENSE).
