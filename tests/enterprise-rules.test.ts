import { hash } from 'node:crypto';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { useTempDir } from './test-utils.js';

const temp = useTempDir();
const host = vi.hoisted(() => ({ dir: '' }));
vi.mock('@hybridaione/hybridclaw/plugin-sdk', () => ({
  get DATA_DIR() {
    return host.dir;
  },
}));

const rulesModule = '../plugins/enterprise-transactions/src/rules.js';
const { evaluateRules } = await import(rulesModule);
const example = path.resolve(
  'plugins/enterprise-transactions/enterprise-invoice-rules.example.json',
);
const bytes = readFileSync(example, 'utf8');
const table = JSON.parse(bytes);
const config = { tenantId: table.tenantId, rulesSha256: hash('sha256', bytes) };
const invoice = {
  currency: 'EUR',
  totalMinor: 250000,
  issueDate: '2026-03-01',
  dueDate: '2026-03-31',
};
let file: string;

beforeEach(() => {
  host.dir = temp();
  file = path.join(host.dir, 'enterprise-invoice-rules.json');
});

test('operator example permits inclusive boundaries and refuses unmatched rows or excess', () => {
  writeFileSync(file, bytes);
  const rules = { revision: table.revision, sha256: config.rulesSha256 };
  expect(evaluateRules(config, invoice)).toEqual({ rules });
  for (const [changes, code] of [
    [{ currency: 'GBP' }, 'currency_unlisted'],
    [{ currency: 'USD' }, 'total_limit'],
    [{ totalMinor: 250001 }, 'total_limit'],
    [{ dueDate: '2026-04-01' }, 'term_limit'],
  ] as const) {
    expect(evaluateRules(config, { ...invoice, ...changes })).toEqual({
      rules,
      code,
    });
  }
});

test('missing file, symlink, missing pin and file drift fail closed', () => {
  expect(evaluateRules(config, invoice).code).toBe('rules_unavailable');
  writeFileSync(file, bytes);
  expect(evaluateRules({ tenantId: table.tenantId }, invoice).code).toBe(
    'rules_unavailable',
  );
  writeFileSync(file, bytes + ' ');
  expect(evaluateRules(config, invoice).code).toBe('rules_unavailable');
  host.dir = temp();
  symlinkSync(example, path.join(host.dir, 'enterprise-invoice-rules.json'));
  expect(evaluateRules(config, invoice).code).toBe('rules_unavailable');
});

test.each([
  { schemaVersion: 2 },
  { tenantId: 'other' },
  { revision: '' },
  { extra: true },
  { rows: [] },
  { rows: [table.rows[0], table.rows[0]] },
  ...[
    { currency: 'XYZ' },
    { maxTotalMinor: 0 },
    { maxTotalMinor: 1.5 },
    { maxTotalMinor: Number.MAX_SAFE_INTEGER + 1 },
    { maxTermDays: -1 },
    { maxTermDays: '1' },
    { allow: true },
  ].map((changes) => ({ rows: [{ ...table.rows[0], ...changes }] })),
])('even a pinned malformed rule table fails closed %#', (changes) => {
  const raw = JSON.stringify({ ...table, ...changes }, null, 2) + '\n';
  writeFileSync(file, raw);
  expect(
    evaluateRules({ ...config, rulesSha256: hash('sha256', raw) }, invoice),
  ).toEqual({ code: 'rules_invalid' });
});

test('ambiguous duplicate JSON keys are rejected even with a matching pin', () => {
  const raw = bytes.replace(
    '"schemaVersion": 1',
    '"schemaVersion": 2, "schemaVersion": 1',
  );
  writeFileSync(file, raw);
  expect(
    evaluateRules({ ...config, rulesSha256: hash('sha256', raw) }, invoice)
      .code,
  ).toBe('rules_invalid');
});
