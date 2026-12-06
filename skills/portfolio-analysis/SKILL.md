---
name: portfolio-analysis
description: Analyze investment portfolio weights, concentration and the effect of a hypothetical cash-funded purchase or sale. Estimate historical tail loss when aligned asset returns are available.
metadata:
  hybridclaw:
    category: finance
---

# Portfolio analysis

Work from the holdings, cash and valuation date the user supplies. Keep this workflow read-only. A hypothetical trade changes a calculation only. Never submit an order or send holdings to an external service.

Use current market values in one reporting currency. For quantities, multiply by the corresponding dated prices. For mixed currencies, use dated FX rates and state their source. Ask for missing cash, prices or FX when they affect the requested result. If the user supplies a partial portfolio, label the coverage. The helper models long-only, unlevered holdings and cash. Options, margin and other nonlinear exposures need a different valuation model.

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

The example keeps the total at EUR 1,000. FUND-A rises from 50% to 60% and cash falls from 20% to 10%. Report the largest exposures, the cash share, and any change in percentage points. Treat each fund as one holding unless the user supplies its constituents. The scenario assumes unchanged prices and excludes fees and taxes.

For historical risk, add `history`, an array of equally weighted observations, such as `[{"FUND-A": -0.02, "FUND-B": 0.01}]`. Use decimal total returns in the reporting currency over the same period for every asset held in either snapshot. Align dates before running the helper. Disclose the common date range, observation count, return frequency and any excluded dates. Never invent returns or fill missing returns with zero.

The helper applies each observed return vector to today's and the proposed holdings, assuming zero cash return. It reports the empirical 95th percentile of loss (VaR) and the mean of the worst 5% of outcomes (expected shortfall) in reporting currency. Positive values are losses. With fewer than 20 observations, the worst observation alone determines expected shortfall. Explain sample limitations and identify estimates as historical scenarios. If returns are unavailable, report the allocation analysis and identify the data needed to estimate tail loss.
