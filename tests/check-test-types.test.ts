import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('test-types-');
const script = path.resolve('scripts/check-test-types.mjs');
const file = 'tests/sample.ts';
// TS2304 for the bare identifiers in the fixtures, independent of line number.
const missing = '2304-9d73312af18c96c5';
const other = '2304-244f2caf00b5d929';
type Baseline = Record<string, string[]>;

function project(source: string, baseline: Baseline) {
  const cwd = makeTempDir();
  mkdirSync(path.join(cwd, 'tests'));
  mkdirSync(path.join(cwd, 'scripts'));
  writeFileSync(
    path.join(cwd, 'tsconfig.tests.json'),
    JSON.stringify({
      compilerOptions: { types: [], lib: ['es5'], noEmit: true },
      include: ['tests/*.ts'],
    }),
  );
  const writeCompiler = (typescript: string) =>
    writeFileSync(
      path.join(cwd, 'package.json'),
      JSON.stringify({ devDependencies: { typescript } }),
    );
  writeCompiler('1.0.0');
  const baselineFile = path.join(cwd, 'scripts/test-type-baseline.json');
  const writeBaseline = (entries: Baseline) =>
    writeFileSync(baselineFile, JSON.stringify(entries));
  const writeSource = (text: string) => writeFileSync(path.join(cwd, file), text);
  writeBaseline(baseline);
  writeSource(source);
  return {
    writeBaseline,
    writeCompiler,
    writeSource,
    readBaseline: () => readFileSync(baselineFile, 'utf8'),
    snapshot() {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      git('add', 'package.json', 'scripts/test-type-baseline.json');
      return git('write-tree');
    },
    run: (...args: string[]) =>
      spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' }),
  };
}

it('prunes only unused occurrences and rejects a reintroduced error', () => {
  const fixture = project('\nmissing;\nother;\nmissing;', {
    [file]: [missing, other, missing, missing],
    'tests/deleted.ts': [other],
  });
  const base = fixture.snapshot();
  const before = fixture.readBaseline();
  const stale = fixture.run('--base', base);
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain(`tests/deleted.ts ${other}\n${file} ${missing}`);
  expect(fixture.readBaseline()).toBe(before);

  expect(fixture.run('--prune', '--base', base).status).toBe(0);
  expect(JSON.parse(fixture.readBaseline())).toEqual({
    [file]: [other, missing, missing],
  });
  expect(fixture.run('--base', base).status).toBe(0);
  fixture.writeSource('other;\nmissing;\nmissing;\nmissing;');
  const result = fixture.run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('sample.ts(4,1): error TS2304');
});

it('leaves stale entries untouched when pruning would also add an error', () => {
  const fixture = project('missing;\nmissing;', { [file]: [missing, other] });
  const before = fixture.readBaseline();
  const result = fixture.run('--prune');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('sample.ts(2,1): error TS2304');
  expect(result.stderr).toContain(other);
  expect(fixture.readBaseline()).toBe(before);
});

it.each<[string, Baseline]>([
  ['a replacement fingerprint', { [file]: [other, other] }],
  ['an extra occurrence', { [file]: [missing, other] }],
  ['a transfer between files', { 'tests/old.ts': [missing, missing] }],
])('rejects %s even when the submitted baseline matches', (_, original) => {
  const fixture = project('missing;\nmissing;', original);
  const base = fixture.snapshot();
  fixture.writeBaseline({ [file]: [missing, missing] });
  const before = fixture.readBaseline();
  expect(fixture.run().status).toBe(0);
  const result = fixture.run('--base', base);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`${file} ${missing}`);
  expect(fixture.readBaseline()).toBe(before);
});

it('compares per-file counts when the compiler version changes', () => {
  const fixture = project('missing;\nmissing;', { [file]: [other, other] });
  const base = fixture.snapshot();
  fixture.writeCompiler('2.0.0');
  fixture.writeBaseline({ [file]: [missing, missing] });
  expect(fixture.run('--base', base).status).toBe(0);

  fixture.writeSource('missing;\nmissing;\nmissing;');
  fixture.writeBaseline({ [file]: [missing, missing, missing] });
  expect(fixture.run().status).toBe(0);
  expect(fixture.run('--base', base).status).toBe(1);
});

it('checks additions against the base before pruning stale entries', () => {
  const fixture = project('missing;', {});
  const base = fixture.snapshot();
  fixture.writeBaseline({ [file]: [missing, other] });
  const before = fixture.readBaseline();
  expect(fixture.run('--base', base, '--prune').status).toBe(1);
  expect(fixture.readBaseline()).toBe(before);
});

it.each(['', 'absent-ref'])('fails closed for base "%s"', (base) => {
  const fixture = project('', { [file]: [missing] });
  fixture.snapshot();
  const before = fixture.readBaseline();
  expect(fixture.run('--base', base, '--prune').status).toBe(1);
  expect(fixture.readBaseline()).toBe(before);
});
