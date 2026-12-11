// The baseline records each existing finding by file and export so adding a
// second unused symbol in the same file still fails the check.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(
  new URL('./node_modules/knip/bin/knip.js', import.meta.url),
);
const baseline = new URL('./baseline.txt', import.meta.url);
const report = JSON.parse(
  execFileSync(
    process.execPath,
    [
      cli,
      '--production',
      '--include',
      'exports',
      '--reporter',
      'json',
      '--no-exit-code',
    ],
    { encoding: 'utf8' },
  ),
);
const findings = report.issues
  .flatMap((issue) =>
    (issue.exports ?? []).map(({ name }) => issue.file + '#' + name),
  )
  .sort();
const known = new Set(readFileSync(baseline, 'utf8').trimEnd().split('\n'));
const added = findings.filter((finding) => !known.has(finding));
if (added.length) {
  console.error('New unused production exports:\n' + added.join('\n'));
  process.exitCode = 1;
} else if (process.argv.includes('--prune')) {
  writeFileSync(baseline, findings.join('\n') + '\n');
}
console.log(`${findings.length} unused exports, ${added.length} new.`);
