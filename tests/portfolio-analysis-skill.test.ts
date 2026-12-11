import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { useTempDir } from './test-utils.js';

const script = 'skills/portfolio-analysis/scripts/analyze.cjs';
const portfolio = { currency: 'EUR', cash: 200, holdings: { A: 500, B: 300 } };
const temp = useTempDir('portfolio-analysis-');

function run(input: unknown, args = ['-']) {
  return spawnSync(process.execPath, [script, ...args], {
    input: JSON.stringify(input),
    encoding: 'utf8',
  });
}

test('reports weights within listed holdings when the cash balance is unknown', () => {
  const holdings = { 'Fund A': 600, 'Fund B': 200 };
  const result = run({ currency: 'EUR', holdings });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).current).toEqual({
    weightBasis: 'listed holdings',
    total: 800,
    holdings: [
      { asset: 'Fund A', value: 600, weight: 0.75 },
      { asset: 'Fund B', value: 200, weight: 0.25 },
    ],
  });
  expect(
    run({ currency: 'EUR', holdings, trade: { asset: 'Fund A', value: 50 } })
      .status,
  ).toBe(1);
});

test('reads the portfolio from a file and models a cash-funded purchase', () => {
  const file = path.join(temp(), 'portfolio.json');
  const input = JSON.stringify({
    ...portfolio,
    trade: { asset: 'A', value: 100 },
  });
  fs.writeFileSync(file, input);
  const output = run(null, [file]);
  expect(output.status, output.stderr).toBe(0);
  expect(JSON.parse(output.stdout)).toEqual({
    currency: 'EUR',
    current: {
      total: 1000,
      cash: 200,
      cashWeight: 0.2,
      holdings: [
        { asset: 'A', value: 500, weight: 0.5 },
        { asset: 'B', value: 300, weight: 0.3 },
      ],
    },
    proposed: {
      total: 1000,
      cash: 100,
      cashWeight: 0.1,
      holdings: [
        { asset: 'A', value: 600, weight: 0.6 },
        { asset: 'B', value: 300, weight: 0.3 },
      ],
    },
  });
  expect(fs.readFileSync(file, 'utf8')).toBe(input);
});

test('applies aligned returns to each snapshot and weights a fractional tail observation', () => {
  const history = [
    { A: -0.2, B: 0.1 }, // loss 70 before sale, 50 after
    { A: 0.02, B: -0.2 }, // loss 50 before sale, 52 after
    ...Array.from({ length: 28 }, () => ({ A: 0, B: 0 })),
  ];
  const output = run({
    ...portfolio,
    history,
    trade: { asset: 'A', value: -100 },
  });
  expect(output.status, output.stderr).toBe(0);
  const { current, proposed } = JSON.parse(output.stdout);
  expect(current.historicalLoss).toMatchObject({ observations: 30, var95: 50 });
  expect(current.historicalLoss.expectedShortfall95).toBeCloseTo(
    (70 + 25) / 1.5,
  );
  expect(proposed.cash).toBe(300);
  expect(proposed.historicalLoss.var95).toBe(50);
  expect(proposed.historicalLoss.expectedShortfall95).toBeCloseTo(
    (52 + 25) / 1.5,
  );
});

test.each([
  { trade: { asset: 'A', value: 201 } },
  { trade: { asset: 'B', value: -301 } },
  { trade: { asset: 'C', value: 50 }, history: [{ A: 0, B: 0 }] },
  { history: [{ A: 0, B: -1.1 }] },
  { holdings: { A: '500' } },
  { cash: 0, holdings: {} },
  { history: [] },
  { cash: null },
  { trades: [{ asset: 'A', value: 1 }] },
])(
  'rejects unusable input without producing a partial report (%j)',
  (patch) => {
    const output = run({ ...portfolio, ...patch });
    expect(output.status).toBe(1);
    expect(output.stdout).toBe('');
  },
);

test('offers command help and supports an all-cash snapshot', () => {
  expect(run(null, ['--help']).stdout).toContain('<portfolio.json | ->');
  const output = run({ currency: 'EUR', cash: 30, holdings: {} });
  expect(output.status, output.stderr).toBe(0);
  expect(JSON.parse(output.stdout)).toEqual({
    currency: 'EUR',
    current: { total: 30, cash: 30, cashWeight: 1, holdings: [] },
  });
});

test('reads downloaded total-return charts directly and checks their published return', () => {
  const file = path.join(temp(), 'fund.json');
  const series = [
    { date: '2025-01-02', value: { raw: 100 } },
    { date: '2025-01-03', value: { raw: 120 } },
  ];
  const input = {
    currency: 'EUR',
    holdings: { A: 400 },
    backtest: { assets: { A: file } },
  };
  fs.writeFileSync(file, JSON.stringify({ series, performance: { raw: 20 } }));
  const result = run(input);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).backtest.portfolio.endingValue).toBe(480);
  fs.writeFileSync(file, JSON.stringify({ series, performance: { raw: 10 } }));
  expect(run(input).status).toBe(1);
});

test('aggregates partial country and sector data without redistributing unknown exposure or cash', () => {
  const result = run({
    ...portfolio,
    exposures: {
      sectors: { A: { Finance: 0.4 }, B: { Finance: 0.2, Tech: 0.5 } },
      countries: { B: { Japan: 1 } },
    },
  });
  expect(result.status, result.stderr).toBe(0);
  const { exposures } = JSON.parse(result.stdout).current;
  expect(exposures.sectors.categories).toEqual([
    { name: 'Finance', amount: 260, weight: 0.26 },
    { name: 'Tech', amount: 150, weight: 0.15 },
  ]);
  expect(exposures.sectors.unclassifiedWeight).toBeCloseTo(0.39);
  expect(exposures.countries.unclassifiedWeight).toBe(0.5);
  expect(
    run({ ...portfolio, exposures: { sectors: { A: { X: 0.8, Y: 0.3 } } } })
      .status,
  ).toBe(1);
});

test('replays a buy-and-hold mix on common dates and measures drawdown from a prior peak', () => {
  const dates = ['2025-01-01', '2025-01-02', '2025-03-31', '2025-04-01'];
  const points = (values: number[]) =>
    values.map((value, i) => ({ date: dates[i], value }));
  const backtest = {
    assets: { A: points([100, 200, 80, 110]), B: points([100, 100, 100, 100]) },
    benchmark: [...points([10, 10, 11, 12]), { date: '2025-01-03', value: 8 }],
  };
  const result = run({ ...portfolio, backtest });
  expect(result.status, result.stderr).toBe(0);
  const replay = JSON.parse(result.stdout).backtest;
  expect(replay).toMatchObject({
    start: dates[0],
    end: dates[3],
    excludedDates: 1,
    observations: 4,
    portfolio: {
      endingValue: 1050,
      maxDrawdown: { peakDate: dates[1], troughDate: dates[2] },
    },
    benchmark: { endingValue: 1200 },
  });
  expect(replay.portfolio.maxDrawdown.rate).toBeCloseTo(-0.4);
  expect(replay.portfolio.trailing[90].totalReturn).toBeCloseTo(0.05);
  for (const bad of [
    [],
    [{ date: '2025-02-30', value: 1 }],
    [...backtest.benchmark, ...backtest.benchmark],
    [{ date: dates[0], value: 0 }],
  ]) {
    expect(
      run({ ...portfolio, backtest: { ...backtest, benchmark: bad } }).status,
    ).toBe(1);
  }
});

test('uses the empirical quantile and the worst whole observation for a 20-period history', () => {
  const history = [
    { A: -0.5 },
    ...Array.from({ length: 19 }, () => ({ A: 0.1 })),
  ];
  const output = run({
    currency: 'EUR',
    holdings: { A: 100 },
    cash: 0,
    history,
  });
  expect(output.status, output.stderr).toBe(0);
  expect(JSON.parse(output.stdout).current.historicalLoss).toEqual({
    observations: 20,
    var95: -10,
    expectedShortfall95: 50,
  });
});

test('quantifies weighted fees and independent market shocks before and after a trade', () => {
  const output = run({
    ...portfolio,
    trade: { asset: 'A', value: 100 },
    feeRates: { A: 0.002, B: 0.001 },
    scenarios: {
      correction: { A: -0.2, B: -0.2 },
      divergence: { A: -0.1, B: 0.05 },
    },
  });
  expect(output.status, output.stderr).toBe(0);
  const { current, proposed } = JSON.parse(output.stdout);
  expect(current.annualFundCosts.amount).toBeCloseTo(1.3);
  expect(current.annualFundCosts.rate).toBeCloseTo(0.0013);
  expect(proposed.annualFundCosts.amount).toBeCloseTo(1.5);
  expect(current.scenarios).toEqual([
    { name: 'correction', pnl: -160, endingValue: 840 },
    { name: 'divergence', pnl: -35, endingValue: 965 },
  ]);
  expect(proposed.scenarios[0].pnl).toBe(-180);
});

test.each([
  { feeRates: { A: 0 } },
  { feeRates: { A: -0.1, B: 0 } },
  { feeRates: { A: 2, B: 0 } },
  { scenarios: { shock: { A: -0.2 } } },
  { scenarios: { shock: { A: 0, B: -1.1 } } },
])(
  'refuses incomplete or invalid scenario or fee assumptions (%j)',
  (patch) => {
    const output = run({ ...portfolio, ...patch });
    expect(output.status).toBe(1);
    expect(output.stdout).toBe('');
  },
);
