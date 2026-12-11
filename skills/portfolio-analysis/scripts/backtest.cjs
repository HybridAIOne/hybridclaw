// Replay starting amounts as buy-and-hold investments on common valuation dates.
// Input levels include reinvested distributions and use the reporting currency.
const fs = require('node:fs');

function datedLevels(source) {
  let points = source;
  if (typeof source === 'string') {
    const chart = JSON.parse(fs.readFileSync(source, 'utf8'));
    if (!Array.isArray(chart.series))
      throw new Error('Chart file has no series');
    points = chart.series.map(({ date, value }) => ({
      date,
      value: value.raw,
    }));
    if (points.length > 1 && Number.isFinite(chart.performance?.raw)) {
      const gain = (points.at(-1).value / points[0].value - 1) * 100;
      // The provider rounds displayed levels. Reject a materially different return basis.
      if (Math.abs(gain - chart.performance.raw) > 0.1)
        throw new Error(
          'Chart levels disagree with the published total return',
        );
    }
  }
  if (!Array.isArray(points))
    throw new Error('Expected dated level observations');
  const levels = new Map();
  for (const { date, value } of points) {
    const time = Date.parse(date);
    if (
      !Number.isFinite(time) ||
      new Date(time).toISOString().slice(0, 10) !== date ||
      levels.has(date)
    ) {
      throw new Error('Expected unique ISO calendar dates');
    }
    if (!Number.isFinite(value) || value <= 0)
      throw new Error('Expected positive total-return levels');
    levels.set(date, value);
  }
  return levels;
}

function summarizePath(dates, values) {
  const last = values.at(-1);
  let peak = 0;
  let drawdown = { rate: 0, peakDate: dates[0], troughDate: dates[0] };
  for (const [i, value] of values.entries()) {
    if (!Number.isFinite(value)) throw new Error('Non-finite backtest value');
    if (value > values[peak]) peak = i;
    const rate = value / values[peak] - 1;
    if (rate < drawdown.rate)
      drawdown = { rate, peakDate: dates[peak], troughDate: dates[i] };
  }
  // Use the last common quote at or before each cutoff and expose its actual date.
  const trailing = {};
  for (const days of [90, 180, 365]) {
    const cutoffTime = Date.parse(dates.at(-1)) - days * 86_400_000;
    const cutoff = new Date(cutoffTime).toISOString().slice(0, 10);
    const i = dates.findLastIndex((date) => date <= cutoff);
    if (i >= 0 && cutoffTime - Date.parse(dates[i]) <= 7 * 86_400_000) {
      trailing[days] = { start: dates[i], totalReturn: last / values[i] - 1 };
    }
  }
  return {
    endingValue: last,
    totalReturn: last / values[0] - 1,
    maxDrawdown: drawdown,
    trailing,
  };
}

module.exports = function backtest(positions, cash, input) {
  const invested = [...positions].filter(([, value]) => value > 0);
  const sleeves = invested.map(([asset, amount]) => ({
    amount,
    levels: datedLevels(input.assets?.[asset]),
  }));
  const benchmark =
    input.benchmark === undefined ? undefined : datedLevels(input.benchmark);
  const series = sleeves.map((sleeve) => sleeve.levels);
  if (benchmark) series.push(benchmark);
  const union = new Set(series.flatMap((levels) => [...levels.keys()]));
  const dates = [...union]
    .filter((date) => series.every((levels) => levels.has(date)))
    .sort();
  if (dates.length < 2)
    throw new Error('Backtest needs at least two common valuation dates');
  const start = dates[0];
  const values = dates.map((date) =>
    sleeves.reduce(
      (value, sleeve) =>
        value +
        sleeve.amount * (sleeve.levels.get(date) / sleeve.levels.get(start)),
      cash ?? 0,
    ),
  );
  const result = {
    start,
    end: dates.at(-1),
    observations: dates.length,
    excludedDates: union.size - dates.length,
    portfolio: summarizePath(dates, values),
  };
  if (benchmark) {
    result.benchmark = summarizePath(
      dates,
      dates.map(
        (date) => values[0] * (benchmark.get(date) / benchmark.get(start)),
      ),
    );
  }
  return result;
};
