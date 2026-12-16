import fs from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const ci = parse(fs.readFileSync('.github/workflows/ci.yml', 'utf8'));
const guide = fs.readFileSync(
  'docs/content/developer-guide/eval-harness.md',
  'utf8',
);
const job = ci.jobs.test;
const steps: {
  run?: string;
  if?: string;
  env?: Record<string, string>;
}[] = job.steps;
const gate = 'npm run eval:trace-judge:gate';
const table = guide
  .split('\n')
  .filter((line) => line.startsWith('|'))
  .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
const header = table.find(([label]) => label === 'Event') ?? [];
const key = /^With `(\w+)`$/.exec(header[2] ?? '')?.[1];
if (!key) throw new Error(`Invalid live gate column: ${header[2]}`);

test('the offline gate always runs and the live gate requires the secret', () => {
  expect(job.if).toBeUndefined();
  expect(header[1]).toBe(`Without \`${key}\``);
  const offline = steps.filter((step) => step.run === gate);
  expect(offline).toHaveLength(1);
  expect(offline[0]?.if).toBeUndefined();
  const live = steps.filter((step) => step.run === `${gate}:live`);
  expect(live).toHaveLength(1);
  expect(job.env[`HAS_${key}`]).toBe(`\${{ secrets.${key} != '' }}`);
  expect(live[0]?.env?.[key]).toBe(`\${{ secrets.${key} }}`);
  // Match the exact guards. Never execute expressions or shell from a PR.
  expect(live[0]?.if).toBe(`env.HAS_${key} == 'true'`);
  const skip = steps.find((step) => step.if === `env.HAS_${key} != 'true'`);
  expect(skip?.run).toMatch(/^echo "[^"\n]*"$/);
});

test.each(['pull_request', 'push'])(
  'documents both live gate outcomes for %s',
  (event) => {
    expect(ci.on).toHaveProperty(event);
    if (event === 'push') expect(ci.on.push.branches).toContain('main');
    const label = event === 'push' ? '`push` to `main`' : '`pull_request`';
    const row = table.find(([name]) => name === label);
    expect(row?.slice(1)).toEqual(['Skip', 'Run']);
  },
);
