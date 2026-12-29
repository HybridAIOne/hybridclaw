// Type-check the whole root test project. Existing diagnostics are tracked by
// file, diagnostic text and offending expression so line moves are harmless.
// Each occurrence must match exactly once. --base also forbids adding entries
// to cover new errors. A TypeScript version change rewords diagnostics, so
// there, test files the PR leaves untouched only have to keep their count.
// --prune can only remove entries for fixed diagnostics.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  API,
  flattenDiagnosticMessage,
  formatDiagnostics,
  sortAndDeduplicateDiagnostics,
} from 'typescript/sync';

const baselineFile = 'scripts/test-type-baseline.json';
const { base, prune } = parseArgs({
  options: { base: { type: 'string' }, prune: { type: 'boolean' } },
}).values;

function consume(entries, key) {
  const index = entries?.indexOf(key) ?? -1;
  if (index < 0) return false;
  entries.splice(index, 1);
  return true;
}

function unmatched(entries, allowed = {}) {
  const extra = [];
  for (const name of Object.keys(entries).sort()) {
    for (const key of entries[name].sort()) {
      if (!consume(allowed[name], key)) extra.push(`${name} ${key}`);
    }
  }
  return extra;
}

const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
if (base !== undefined) {
  if (!base.trim()) throw new Error('--base requires a Git ref');
  const git = (...args) => {
    const result = spawnSync('git', args, { encoding: 'utf8' });
    if (result.status !== 0) {
      console.error(`Cannot read ${base}. Check that the base is fetched.`);
      process.exit(1);
    }
    return result.stdout;
  };
  const readBase = (file) =>
    JSON.parse(git('show', '--end-of-options', `${base}:${file}`));
  const { devDependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
  const sameCompiler =
    readBase('package.json').devDependencies.typescript ===
    devDependencies.typescript;
  const edited = new Set(
    git(
      'diff',
      '--name-only',
      '-z',
      '--end-of-options',
      base,
      '--',
      'tests',
    ).split('\0'),
  );
  const comparable = (entries) =>
    Object.fromEntries(
      Object.entries(entries).map(([name, keys]) => [
        name,
        sameCompiler || edited.has(name)
          ? [...keys]
          : keys.map(() => 'diagnostic'),
      ]),
    );
  const added = unmatched(
    comparable(baseline),
    comparable(readBase(baselineFile)),
  );
  if (added.length) {
    console.error(`Baseline additions against ${base} (${added.length}):`);
    for (const entry of added) console.error(entry);
    process.exit(1);
  }
}

const api = new API();
try {
  const config = api.parseConfigFile('tsconfig.tests.json');
  // parseConfigFile recovers from JSON syntax errors without reporting them.
  const { error: configError } = api.readConfigFile('tsconfig.tests.json');
  const program = api.createProgram(config.fileNames, config.options);
  const diagnostics = sortAndDeduplicateDiagnostics([
    ...(configError ? [configError] : []),
    ...config.errors,
    ...program.getProgramDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSemanticDiagnostics(),
    ...program.getDeclarationDiagnostics(),
  ]);
  const current = {};
  let failures = 0;
  for (const diagnostic of diagnostics) {
    const { fileName, pos, end, code } = diagnostic;
    const name =
      fileName &&
      path.relative(process.cwd(), fileName).split(path.sep).join('/');
    const message = flattenDiagnosticMessage(diagnostic, '\n');
    const token =
      fileName && program.getSourceFile(fileName)?.text.slice(pos, end);
    const normalized = message
      .replaceAll('\\', '/')
      .replaceAll(process.cwd().split(path.sep).join('/') + '/', '')
      .replace(/"[^"]*\/node_modules\//g, '"node_modules/');
    const hash = createHash('sha256')
      .update(normalized + '\n' + token)
      .digest('hex')
      .slice(0, 16);
    const key = code + '-' + hash;
    if (name?.startsWith('tests/')) {
      current[name] ??= [];
      current[name].push(key);
      if (consume(baseline[name], key)) continue;
    }
    console.error(formatDiagnostics([diagnostic], program));
    failures++;
  }
  const stale = unmatched(baseline);
  if (prune && !failures && stale.length) {
    const sorted = Object.fromEntries(
      Object.keys(current)
        .sort()
        .map((name) => [name, current[name].sort()]),
    );
    writeFileSync(baselineFile, JSON.stringify(sorted, null, 2) + '\n');
    console.log(`Stale baseline entries removed: ${stale.length}.`);
  } else if (stale.length) {
    console.error(`Stale test type baseline entries (${stale.length}):`);
    for (const entry of stale) console.error(entry);
    console.error(
      'Fix any new errors, then run npm run typecheck:tests -- --prune.',
    );
    process.exitCode = 1;
  }
  if (failures) process.exitCode = 1;
  console.log(
    `Checked ${config.fileNames.length} project files; ${diagnostics.length - failures} existing test diagnostics, ${failures} new.`,
  );
} finally {
  api.close();
}
