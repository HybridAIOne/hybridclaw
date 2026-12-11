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
