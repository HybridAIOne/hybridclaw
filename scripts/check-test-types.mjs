// Type-check the whole root test project. Existing diagnostics are tracked by
// file, diagnostic text and offending expression so line moves are harmless.
// Each matching occurrence spends one entry; new diagnostics still fail in
// files carrying debt. --prune removes entries for diagnostics that have been fixed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const baselineFile = 'scripts/test-type-baseline.json';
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
const prune = process.argv.includes('--prune');
const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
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
    const known = baseline[name]?.indexOf(key) ?? -1;
    if (known >= 0) {
      baseline[name].splice(known, 1);
      continue;
    }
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
if (
  prune &&
  !failures &&
  Object.values(baseline).some((entries) => entries.length)
) {
  const sorted = Object.fromEntries(
    Object.keys(current)
      .sort()
      .map((name) => [name, current[name].sort()]),
  );
  writeFileSync(baselineFile, JSON.stringify(sorted, null, 2) + '\n');
}
if (failures) process.exitCode = 1;
console.log(
  `Checked ${config.fileNames.length} project files; ${diagnostics.length - failures} existing test diagnostics, ${failures} new.`,
);
