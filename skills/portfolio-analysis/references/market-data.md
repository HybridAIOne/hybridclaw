# Public market data for a portfolio review

Use the exact issuer share class for fees and the tracked index for economic exposure. For a swap ETF the substitute basket can be invested in a different market. Open dated issuer or index-provider factsheets, including the charts on the second page of index PDFs. Use compatible classifications and disclose when weights have different dates. Apply the same grouping to the benchmark.

Pass decimal weights to the local helper, for example:

```json
{"currency":"EUR","holdings":{"A":600,"B":400},"exposures":{"countries":{"A":{"Japan":0.2},"B":{"US":1}},"sectors":{"A":{"Financials":0.25},"B":{"Financials":0.1}}}}
```

Each dimension is a separate partition. The helper totals reported contributions and leaves undisclosed weights unclassified. Here financials account for 19% of the portfolio. If a fund's financials weight is missing, label the reported contribution as a lower bound. Keep rounding residuals separate and omit a rounded “other” row if it would make a fund total exceed 100%.

## Reproducible historical comparison

Use distribution-adjusted levels for each share class and a total-return benchmark, or a named investable tracker as a proxy. All series must be in the same reporting currency. Start with a completed year or the shared life of younger funds. For longer histories, clearly separate an index-proxy backtest from observed ETF returns.

For European ETFs one source is the justETF performance chart. Fetch each public ISIN separately using the available HTTP tool and save its response as a workspace artifact. The parameters below request full-resolution EUR values including distributions. Change the dates and currency as appropriate. Never place account or portfolio data in the URL.

```text
https://www.justetf.com/api/etfs/<ISIN>/performance-chart?locale=en&currency=EUR&valuesType=MARKET_VALUE&reduceData=false&includeDividends=true&features=DIVIDENDS&dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD
```

Inspect the returned dates and compare the endpoint ratio with the provider's stated performance (allow for rounded levels). Use a different distribution-adjusted source if they disagree materially. Keep repeated provider quotes for drawdown calculations, but do not use weekend carry-forwards to estimate trading-day volatility. A price series for a distributing ETF needs an explicit dividend adjustment.

Combine the downloaded artifacts locally. For example, with `a.json`, `b.json` and `reference.json` in the workspace:

```sh
node - <<'JS' | node skills/portfolio-analysis/scripts/analyze.cjs -
const fs = require('node:fs');
function levels(file) {
  const chart = JSON.parse(fs.readFileSync(file, 'utf8'));
  return chart.series.map(({date, value}) => ({date, value: value.raw}));
}
console.log(JSON.stringify({
  currency: 'EUR', holdings: {A: 600, B: 400},
  backtest: {assets: {A: levels('a.json'), B: levels('b.json')}, benchmark: levels('reference.json')}
}));
JS
```

The simulation starts with the supplied amounts, holds units fixed, reinvests distributions within each fund and leaves cash flat. The benchmark starts at the same value. Report the date intersection, number of observations and omitted dates. Show the largest drawdown and its peak and trough dates at the supplied frequency, and the 90-, 180- and 365-day comparisons where available. Each window reports its actual starting observation. Use the full path for drawdown, not just endpoint returns. Distinguish a recent reversal from a persistent trend and describe the observed time window. A historical replay of today's allocation cannot recover personal returns without actual trades and cash flows.
