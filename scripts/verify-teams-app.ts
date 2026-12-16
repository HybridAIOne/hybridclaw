import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { TestState } from 'vitest/node';
import {
  TEAMS_APP,
  TEAMS_CASE,
  TEAMS_SCREENSHOTS,
} from '../tests/helpers/teams-app.js';

const consoleFile = 'tests/console-admin.e2e.test.ts';
const resultFile = 'result.json';

export function clearEvidence(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of [resultFile, ...TEAMS_SCREENSHOTS]) {
    fs.rmSync(path.join(dir, name), { force: true });
  }
}

export function writeResult(
  dir: string,
  revision: string,
  tests: { name: string; state: TestState; meta: unknown }[],
) {
  const matches = tests.filter((test) => test.name === TEAMS_CASE);
  assert.equal(matches.length, 1, `Expected exactly one case: ${TEAMS_CASE}`);
  const [test] = matches;
  assert.equal(test.state, 'passed', `Teams case ${test.state}: ${test.name}`);
  assert.deepEqual(test.meta, TEAMS_APP);
  const [missing, ready] = TEAMS_SCREENSHOTS.map((name) => {
    const png = fs.readFileSync(path.join(dir, name));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name);
    assert.equal(png.subarray(-8, -4).toString(), 'IEND', name);
    return png;
  });
  assert(!missing.equals(ready), 'Expected two distinct Teams screenshots');
  const result = {
    revision,
    caseName: test.name,
    status: test.state,
    manifest: test.meta,
  };
  fs.writeFileSync(
    path.join(dir, resultFile),
    `${JSON.stringify(result, null, 2)}\n`,
  );
}

if (import.meta.main) {
  const dir = path.resolve('output/playwright/teams-app');
  clearEvidence(dir);
  const { values } = parseArgs({
    options: { 'all-console': { type: 'boolean' } },
  });
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  // CI already built the console and gateway for its full browser suite.
  if (!values['all-console']) {
    assert(process.env.npm_execpath, 'Run via npm run verify:teams-app');
    execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
      stdio: 'inherit',
    });
  }
  process.env.HYBRIDCLAW_RUN_CONSOLE_E2E = '1';
  process.env.HYBRIDCLAW_TEAMS_EVIDENCE_DIR = dir;
  const { startVitest } = await import('vitest/node');
  const vitest = await startVitest('test', [consoleFile], {
    watch: false,
    project: 'e2e',
    testNamePattern: values['all-console'] ? undefined : TEAMS_CASE,
  });
  try {
    const tests = vitest.state
      .getTestModules()
      .filter((mod) => mod.relativeModuleId === consoleFile)
      .flatMap((mod) =>
        Array.from(mod.children.allTests(), (test) => ({
          name: test.name,
          state: test.result().state,
          meta: test.meta(),
        })),
      );
    if (!process.exitCode) {
      writeResult(dir, revision, tests);
      console.log(`Teams app evidence: ${dir}`);
    }
  } finally {
    await vitest.close();
  }
}
