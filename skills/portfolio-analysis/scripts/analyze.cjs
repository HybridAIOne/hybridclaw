const fs = require('node:fs');
const backtest = require('./backtest.cjs');

const usage =
  'Usage: node skills/portfolio-analysis/scripts/analyze.cjs <portfolio.json | ->';

function record(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
}

function fields(value, allowed, label) {
  for (const key of Object.keys(record(value, label))) {
    if (!allowed.includes(key))
      throw new Error(`Unknown field in ${label}: ${key}`);
  }
}

function finite(value, label) {
  if (!Number.isFinite(value))
    throw new Error(`${label} must be a finite number`);
  return value;
}

function assetName(name) {
  if (typeof name !== 'string' || !name.trim() || name !== name.trim()) {
    throw new Error(
      'Provide a nonempty asset identifier without surrounding whitespace',
    );
  }
  return name;
}

function scenarioPnl(positions, row, label) {
  record(row, label);
  let pnl = 0;
  for (const [asset, value] of positions) {
    if (value === 0) continue;
    const change = finite(row[asset], `${label}.${asset}`);
    if (change < -1) throw new Error(`${label}.${asset} is below -100%`);
    pnl += value * change;
  }
  return finite(pnl, 'Scenario P&L');
}

// Equal-weight empirical distribution. A fractional observation at the 5%
// boundary contributes only its share of the tail to expected shortfall.
function historicalRisk(positions, history) {
  const losses = history
    .map((row, i) => -scenarioPnl(positions, row, `history[${i}]`))
    .sort((a, b) => b - a);
  const whole = Math.floor(losses.length / 20);
  const fraction = (losses.length % 20) / 20;
  const tailSize = losses.length / 20;
  const boundary = losses[whole];
  let expectedShortfall = boundary * (fraction / tailSize);
  for (let i = 0; i < whole; i++) expectedShortfall += losses[i] / tailSize;
  return {
    observations: losses.length,
    var95: boundary,
    expectedShortfall95: finite(expectedShortfall, 'Expected shortfall'),
  };
}

function lookThrough(positions, total, dimensions) {
  const breakdowns = Object.create(null);
  for (const [dimension, funds] of Object.entries(
    record(dimensions, 'exposures'),
  )) {
    record(funds, dimension);
    const amounts = new Map();
    let unclassified = 0;
    for (const [asset, value] of positions) {
      if (value === 0) continue;
      const weights = Object.hasOwn(funds, asset)
        ? record(funds[asset], asset)
        : {};
      let covered = 0;
      for (const [category, weight] of Object.entries(weights)) {
        if (finite(weight, category) < 0 || weight > 1)
          throw new Error('Exposure weights must be between 0 and 1');
        covered += weight;
        amounts.set(category, (amounts.get(category) ?? 0) + value * weight);
      }
      if (covered > 1 + 1e-10) throw new Error('Category weights exceed 100%');
      unclassified += value * Math.max(0, 1 - covered);
    }
    breakdowns[dimension] = {
      categories: [...amounts]
        .sort((a, b) => b[1] - a[1])
        .map(([name, amount]) => ({ name, amount, weight: amount / total })),
      unclassifiedWeight: unclassified / total,
    };
  }
  return breakdowns;
}

function snapshot(
  positions,
  cash,
  { history, feeRates, scenarios, exposures },
) {
  const total = finite(
    [...positions.values()].reduce((sum, value) => sum + value, cash ?? 0),
    'Portfolio total',
  );
  if (total <= 0)
    throw new Error('Portfolio value including cash must be positive');
  const result = {
    total,
    ...(cash === undefined
      ? { weightBasis: 'listed holdings' }
      : { cash, cashWeight: cash / total }),
    holdings: [...positions]
      .map(([asset, value]) => ({ asset, value, weight: value / total }))
      .sort((a, b) => b.value - a.value),
    ...(history && { historicalLoss: historicalRisk(positions, history) }),
  };
  if (feeRates !== undefined) {
    record(feeRates, 'feeRates');
    let annualCost = 0;
    for (const [asset, value] of positions) {
      if (value === 0) continue;
      const rate = finite(feeRates[asset], `feeRates.${asset}`);
      if (rate < 0 || rate > 1)
        throw new Error('Fee rates must be between 0 and 1');
      annualCost += value * rate;
    }
    result.annualFundCosts = { amount: annualCost, rate: annualCost / total };
  }
  if (exposures !== undefined)
    result.exposures = lookThrough(positions, total, exposures);
  if (scenarios !== undefined) {
    result.scenarios = Object.entries(record(scenarios, 'scenarios')).map(
      ([name, row]) => {
        const pnl = scenarioPnl(positions, row, `scenarios.${name}`);
        return {
          name,
          pnl,
          endingValue: finite(total + pnl, 'Scenario ending value'),
        };
      },
    );
  }
  return result;
}

function analyze(input) {
  fields(
    input,
    [
      'currency',
      'cash',
      'holdings',
      'trade',
      'history',
      'feeRates',
      'scenarios',
      'exposures',
      'backtest',
    ],
    'portfolio',
  );
  if (
    typeof input.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(input.currency)
  ) {
    throw new Error('Provide one three-letter reporting currency');
  }
  const cash =
    input.cash === undefined ? undefined : finite(input.cash, 'cash');
  if (cash !== undefined && cash < 0)
    throw new Error('Cash must be nonnegative');
  const positions = new Map(Object.entries(record(input.holdings, 'holdings')));
  for (const [asset, value] of positions) {
    assetName(asset);
    if (finite(value, asset) < 0)
      throw new Error('Holdings must be nonnegative');
  }
  if (input.history !== undefined) {
    if (!Array.isArray(input.history) || !input.history.length)
      throw new Error('Provide at least one history row');
  }
  const current = snapshot(positions, cash, input);
  const result = { currency: input.currency, current };
  if (input.backtest !== undefined) {
    fields(input.backtest, ['assets', 'benchmark'], 'backtest');
    result.backtest = backtest(positions, cash, input.backtest);
  }
  if (input.trade !== undefined) {
    if (cash === undefined)
      throw new Error('Provide the cash balance to model a trade');
    fields(input.trade, ['asset', 'value'], 'trade');
    const asset = assetName(input.trade.asset);
    const change = finite(input.trade.value, 'trade.value');
    const position = (positions.get(asset) ?? 0) + change;
    if (change === 0 || position < 0 || change > cash) {
      throw new Error(
        'Trade must be nonzero and covered by available cash or holdings',
      );
    }
    positions.set(asset, position);
    result.proposed = snapshot(positions, cash - change, input);
  }
  return result;
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
  } else {
    if (args.length !== 1) throw new Error(usage);
    const source = fs.readFileSync(args[0] === '-' ? 0 : args[0], 'utf8');
    console.log(JSON.stringify(analyze(JSON.parse(source)), null, 2));
  }
} catch (error) {
  console.error(
    error instanceof SyntaxError ? 'Invalid portfolio JSON' : error.message,
  );
  process.exitCode = 1;
}
