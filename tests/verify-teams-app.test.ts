import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { clearEvidence, writeResult } from '../scripts/verify-teams-app.js';
import {
  checkTeamsDownload,
  TEAMS_APP,
  TEAMS_CASE,
  TEAMS_SCREENSHOTS,
} from './helpers/teams-app.js';
import { writeZipArchive } from './helpers/zip-archive.js';
import { useTempDir } from './test-utils.js';

const tempDir = useTempDir('teams-evidence-');
const passed = { name: TEAMS_CASE, state: 'passed', meta: TEAMS_APP } as const;

function screenshots() {
  const dir = tempDir();
  fs.copyFileSync(
    'docs/static/teams-color.png',
    path.join(dir, TEAMS_SCREENSHOTS[0]),
  );
  fs.copyFileSync(
    'docs/static/teams-outline.png',
    path.join(dir, TEAMS_SCREENSHOTS[1]),
  );
  return dir;
}

test('only a fresh run can publish the Teams result', () => {
  const dir = screenshots();
  const file = path.join(dir, 'result.json');
  writeResult(dir, 'revision-a', [passed]);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
    revision: 'revision-a',
    caseName: TEAMS_CASE,
    status: 'passed',
    manifest: TEAMS_APP,
  });
  clearEvidence(dir);
  expect(fs.readdirSync(dir)).toEqual([]);
  expect(() => writeResult(dir, 'revision-b', [passed])).toThrow();
  expect(fs.existsSync(file)).toBe(false);
});

test.each([
  ['zero tests', []],
  ['another passing case', [{ ...passed, name: 'another case' }]],
  ['skipped', [{ ...passed, state: 'skipped' }]],
  ['failed', [{ ...passed, state: 'failed' }]],
  ['duplicate case', [passed, passed]],
  ['absent manifest fields', [{ ...passed, meta: {} }]],
] satisfies [string, Parameters<typeof writeResult>[2]][])(
  'rejects %s even with both screenshots',
  (_, tests) => {
    const dir = screenshots();
    expect(() => writeResult(dir, 'revision', tests)).toThrow();
    expect(fs.existsSync(path.join(dir, 'result.json'))).toBe(false);
  },
);

test.each(TEAMS_SCREENSHOTS)('requires a valid %s', (name) => {
  const dir = screenshots();
  const file = path.join(dir, name);
  fs.unlinkSync(file);
  expect(() => writeResult(dir, 'revision', [passed])).toThrow();
  fs.writeFileSync(file, 'invalid');
  expect(() => writeResult(dir, 'revision', [passed])).toThrow();
});

test('rejects duplicate screenshots', () => {
  const dir = screenshots();
  fs.copyFileSync(
    path.join(dir, TEAMS_SCREENSHOTS[0]),
    path.join(dir, TEAMS_SCREENSHOTS[1]),
  );
  expect(() => writeResult(dir, 'revision', [passed])).toThrow(/distinct/);
});

test.each([
  { id: 'wrong-org' },
  { webApplicationInfo: { id: 'wrong-app' } },
  { validDomains: ['other.example.com'] },
  { staticTabs: [{ contentUrl: 'https://other.example.com/' }] },
])('rejects a downloaded ZIP with altered fields %j', async (changes) => {
  const zip = path.join(tempDir(), 'app.zip');
  const manifest = {
    id: 'org',
    webApplicationInfo: { id: TEAMS_APP.appId },
    validDomains: TEAMS_APP.validDomains,
    staticTabs: [{ contentUrl: TEAMS_APP.hubUrl }],
    ...changes,
  };
  await writeZipArchive(zip, [
    { name: 'manifest.json', content: JSON.stringify(manifest) },
  ]);
  await expect(checkTeamsDownload(zip, 'org')).rejects.toThrow();
});

test('rejects invalid archives, missing manifests and invalid JSON', async () => {
  const zip = path.join(tempDir(), 'app.zip');
  fs.writeFileSync(zip, 'PK manifest.json');
  await expect(checkTeamsDownload(zip, 'org')).rejects.toThrow();
  await writeZipArchive(zip, [{ name: 'other.json', content: '{}' }]);
  await expect(checkTeamsDownload(zip, 'org')).rejects.toThrow();
  await writeZipArchive(zip, [{ name: 'manifest.json', content: '{' }]);
  await expect(checkTeamsDownload(zip, 'org')).rejects.toThrow(SyntaxError);
});
