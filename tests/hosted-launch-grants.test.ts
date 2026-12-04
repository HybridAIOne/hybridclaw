import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hosted-launch-grants-');
useCleanMocks({ unstubAllEnvs: true });
beforeEach(() => vi.stubEnv('HYBRIDCLAW_DATA_DIR', makeTempDir()));
afterEach(async () => {
  const { closeDatabase } = await import('../src/memory/database.js');
  closeDatabase();
  vi.resetModules();
});

test('a hosted launch grant can be consumed only once across a database reopen', async () => {
  const { claimHostedLaunchGrant } = await import('../src/memory/hosted-launch-grants.js');
  const { closeDatabase } = await import('../src/memory/database.js');
  expect(claimHostedLaunchGrant('grant-a', 1_300, 1_000)).toBe(true);
  closeDatabase();
  expect(claimHostedLaunchGrant('grant-a', 1_300, 1_001)).toBe(false);
  expect(claimHostedLaunchGrant('grant-b', 1_300, 1_001)).toBe(true);
  expect(claimHostedLaunchGrant('expired-grant', 1_000, 1_001)).toBe(false);
});
