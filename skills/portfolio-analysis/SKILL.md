---
name: portfolio-analysis
description: Analyze investment portfolios, ETF benchmark exposures and diversification. Calculate allocation, hypothetical trades and historical tail loss from aligned returns.
metadata:
  hybridclaw:
    category: finance
---

# Portfolio analysis

Work from the holdings, cash and valuation date the user supplies. Keep this workflow read-only. A hypothetical trade changes a calculation only. Never submit an order or send holdings to an external service.

Use supplied market values in one reporting currency. For quantities or mixed currencies, use dated prices or FX rates and cite their source. When cash is unspecified, omit `cash` and report weights within the listed investments. A trade simulation requires the cash balance. The helper models long-only, unlevered holdings.

## Interpret the holdings

When asked to analyze funds, explain what the largest positions invest in and what that means for the combination. For each distinct public fund or benchmark, use `web_search` and `web_fetch` to consult an issuer factsheet or the index provider. Query one public identifier or benchmark name at a time. Keep balances, quantities, account details and the portfolio composition local.

For shorthand or a likely typo, state the plausible benchmark interpretation as an assumption and give the analysis that follows from it. If several benchmarks fit, explain the difference that matters and ask one focused question. An exact share class or ISIN is needed for fund-specific facts such as fees, hedging or performance.

Combine the calculated weights with the verified mandates. Identify meaningful regional, asset-class or sector exposures, whether the funds cover similar markets, and material gaps. Two broad equity funds can hold hundreds of companies while sharing equity-market risk. For a numerical overlap or country breakdown, use dated holdings or weights from compatible sources. When sources are unavailable, distinguish the known allocation from any conditional interpretation. Cite the sources used.

Run the bundled helper with a JSON file in the workspace or pass JSON on standard input using `-`. It needs only Node.js.

```sh
node skills/portfolio-analysis/scripts/analyze.cjs portfolio.json
```

For example, the following input compares a snapshot with buying 100 currency units of FUND-A using cash. A negative trade value models a sale. Omit `trade` for current holdings alone.

```json
{
  "currency": "EUR",
  "cash": 200,
  "holdings": { "FUND-A": 500, "FUND-B": 300 },
  "trade": { "asset": "FUND-A", "value": 100 }
}
```

The example keeps the total at EUR 1,000. FUND-A rises from 50% to 60% and cash falls from 20% to 10%. The scenario assumes unchanged prices and excludes fees and taxes.

For historical risk, add `history`, an array of equally weighted observations, such as `[{"FUND-A": -0.02, "FUND-B": 0.01}]`. Use decimal total returns in the reporting currency over the same period for every asset held in either snapshot. Align dates before running the helper. Disclose the common date range, observation count, return frequency and any excluded dates. Never invent returns or fill missing returns with zero.

The helper applies each observed return vector to today's and the proposed holdings, assuming zero cash return. It reports the empirical 95th percentile of loss (VaR) and the mean of the worst 5% of outcomes (expected shortfall) in reporting currency. Positive values are losses. With fewer than 20 observations, the worst observation alone determines expected shortfall. Explain sample limitations and identify estimates as historical scenarios. If returns are unavailable, report the allocation analysis and identify the data needed to estimate tail loss.
