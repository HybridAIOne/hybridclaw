// Type-check the whole root test project. Existing diagnostics are tracked by
// file, diagnostic text and offending expression so line moves are harmless.
// Each occurrence must match exactly once. --base also forbids adding entries
// to cover new errors. --prune can only remove entries for fixed diagnostics.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';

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
  const ref = `${base}:${baselineFile}`;
  const result = spawnSync('git', ['show', '--end-of-options', ref], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error(`Cannot read ${ref}. Check that the base is fetched.`);
    process.exit(1);
  }
  const added = unmatched(baseline, JSON.parse(result.stdout));
  if (added.length) {
    console.error(`Baseline additions against ${base} (${added.length}):`);
    for (const entry of added) console.error(entry);
    process.exit(1);
  }
}

const config = ts.getParsedCommandLineOfConfigFile(
  'tsconfig.tests.json',
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(
        ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
      );
    },
  },
);
const program = ts.createProgram(config.fileNames, config.options);
const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
const current = {};
let failures = 0;
for (const diagnostic of diagnostics) {
  const { file, start, length, code, messageText } = diagnostic;
  const name =
    file &&
    path.relative(process.cwd(), file.fileName).split(path.sep).join('/');
  const message = ts.flattenDiagnosticMessageText(messageText, '\n');
  const token = file?.text.slice(start, start + length);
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
  console.error(
    ts.formatDiagnostic(diagnostic, {
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      getCanonicalFileName: (value) => value,
      getNewLine: () => '\n',
    }),
  );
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
