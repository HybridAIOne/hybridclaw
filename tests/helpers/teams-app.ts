import assert from 'node:assert/strict';
import { scanClawArchive } from '../../src/agents/claw-security.js';
import { HOSTED_TEST_AUDIENCE } from './hosted-launch.js';

export const TEAMS_CASE =
  'download reports the missing tenant, then ships the org app once configured';
export const TEAMS_SCREENSHOTS = ['missing-tenant.png', 'ready.png'] as const;
export const TEAMS_APP = {
  appId: '00000000-0000-4000-8000-000000000001',
  validDomains: [new URL(HOSTED_TEST_AUDIENCE).hostname],
  hubUrl: `${HOSTED_TEST_AUDIENCE}/teams/hub?host=teams`,
};

export async function checkTeamsDownload(zip: string, orgAppId: string) {
  const { entryNames, textEntries } = await scanClawArchive(zip, {
    textEntries: ['manifest.json'],
  });
  assert.equal(
    entryNames.filter((name) => name === 'manifest.json').length,
    1,
    'Expected one manifest.json in the Teams app ZIP',
  );
  const manifest = JSON.parse(textEntries['manifest.json']);
  assert(orgAppId);
  assert.equal(manifest.id, orgAppId);
  assert(Array.isArray(manifest.staticTabs));
  const fields = {
    appId: manifest.webApplicationInfo.id,
    validDomains: manifest.validDomains,
    hubUrl: manifest.staticTabs[0].contentUrl,
  };
  assert.deepEqual(fields, TEAMS_APP);
  return fields;
}
