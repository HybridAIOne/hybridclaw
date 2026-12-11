---
name: portfolio-analysis
description: Analyze investment portfolios and ETFs. Look through funds to countries and sectors, backtest allocations against a benchmark, explain trends, costs and downside, and model hypothetical trades.
metadata:
  hybridclaw:
    category: finance
---

# Portfolio analysis

Work from the holdings, cash and valuation date the user supplies. Keep this workflow read-only. A hypothetical trade changes a calculation only. Never submit an order or send holdings to an external service.

**Once ETF identifiers are known, start a full review by reading `skills/portfolio-analysis/references/market-data.md`.** Download one distribution-adjusted chart per public ISIN, including a comparison ETF, through `http_request`. Give the saved JSON paths directly to the local helper's `backtest` field. Fetch the dated country and sector tables in the same research pass. If the benchmark series is missing, run the portfolio history alone and disclose the missing comparison.

Use supplied market values in one reporting currency. For quantities or mixed currencies, use dated prices or FX rates and cite their source. When cash is unspecified, omit `cash` and report weights within the listed investments. A trade simulation requires the cash balance. The helper models long-only, unlevered holdings.

## Interpret the holdings

When asked to analyze funds, explain what the largest positions invest in and what that means for the combination. For each distinct public fund or benchmark, use `web_search` and `web_fetch` to consult an issuer factsheet or the index provider. Query one public identifier or benchmark name at a time. Keep balances, quantities, account details and the portfolio composition local.

For shorthand or a likely typo, state the plausible benchmark interpretation as an assumption and give the analysis that follows from it. If several benchmarks fit, explain the difference that matters and ask one focused question. An exact share class or ISIN is needed for fund-specific facts such as fees, hedging or performance.

Combine the calculated weights with the verified mandates. Identify meaningful regional, asset-class or sector exposures, whether the funds cover similar markets, and material gaps. Two broad equity funds can hold hundreds of companies while sharing equity-market risk. For a numerical overlap or country breakdown, use dated holdings or weights from compatible sources. When sources are unavailable, distinguish the known allocation from any conditional interpretation. Cite the sources used.

When the user supplies a ticker, WKN or ISIN in a follow-up, carry forward their original analysis request, amounts and currency. Match identifiers to previously described mandates even if the order changes. Open the issuer's record for the exact ISIN and check its ongoing charges directly. Search snippets and neighboring share classes can quote different fees. Discard sources for superseded benchmarks and complete the analysis in that reply.

## What drives the result?

For an open-ended portfolio review, lead with the largest exposure or risk and support it with the following calculations. For a narrow question, answer the requested part.

- **Benchmark.** Pick a broad, relevant reference and explain why it fits. Compare the most material region, sector or asset-class weight on a like-for-like basis. Give both weights, their difference in percentage points, the reference date and source. A reference allocation is a yardstick. If several funds hold the same exposure, sum each fund's portfolio weight times its exposure. Use index exposure for swap funds. Reserve exact holdings overlap for compatible full constituent lists.
- **Annual cost.** Look up the ongoing fee for each exact share class. Give the portfolio's weighted rate and annual amount at current values. Specify the basis and exclude taxes and trading costs. If only some fees are available, report the known contribution and its coverage.
- **Downside.** Choose explicit hypothetical percentage moves that illustrate this portfolio's main risk. Show the resulting gain or loss in the reporting currency and the remaining value. Where two sleeves behave differently, compare a shock to one sleeve with a broad decline. These are sensitivities without an assigned probability. Use historical risk metrics only with suitable return data.
- **Interpretation.** State what would drive underperformance or outperformance against the reference. Explain any relevant gaps, payout policy or replication risk. Distinguish an intentional tilt from a mismatch with the user's goal. For personal realized performance, obtain dated transactions and cash flows; current position values alone describe today's exposure.

For a full ETF review, use [the market-data workflow](references/market-data.md) to obtain the following evidence yourself using public identifiers. Report these together with the above calculations:

- Look through every fund to its major countries and sectors at a comparable date. Show combined weights, material differences from the benchmark and how much remains unclassified. Keep issuer domicile, currency exposure and company revenue geography distinct.
- Replay the current allocation over common historical coverage in the reporting currency. Compare total return, recent relative trends and maximum peak-to-trough loss with a broad benchmark. State the dates, reinvestment and rebalancing assumptions. If a data source fails, try another and report what can be measured.
- Relate the largest active weights to the observed results without claiming attribution from exposures alone. For a requested theme such as AI or energy transition, distinguish verified constituent exposure from a narrative. Quantify a theme only with a documented definition, dated constituents and coverage. If asked for additions, explain which measured gap each option addresses and model the effect of an illustrative allocation on that gap.

## Local calculations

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
  "trade": { "asset": "FUND-A", "value": 100 },
  "feeRates": { "FUND-A": 0.002, "FUND-B": 0.001 },
  "scenarios": { "equity decline": { "FUND-A": -0.2, "FUND-B": -0.2 } }
}
```

Both optional maps use decimal rates and require an entry for each invested asset. In the example the current annual fund cost is EUR 1.30 and the hypothetical decline costs EUR 160. After the purchase these rise to EUR 1.50 and EUR 180. The trade itself assumes unchanged prices. Each scenario holds cash flat and applies its shocks once to the starting positions.

For historical risk, add `history`, an array of equally weighted observations, such as `[{"FUND-A": -0.02, "FUND-B": 0.01}]`. Use decimal total returns in the reporting currency over the same period for every asset held in either snapshot. Align dates before running the helper. Disclose the common date range, observation count, return frequency and any excluded dates. Never invent returns or fill missing returns with zero.

The helper applies each observed return vector to today's and the proposed holdings, assuming zero cash return. It reports the empirical 95th percentile of loss (VaR) and the mean of the worst 5% of outcomes (expected shortfall) in reporting currency. Positive values are losses. With fewer than 20 observations, the worst observation alone determines expected shortfall. Explain sample limitations and identify estimates as historical scenarios. If returns are unavailable, report the allocation analysis and identify the data needed to estimate tail loss.
