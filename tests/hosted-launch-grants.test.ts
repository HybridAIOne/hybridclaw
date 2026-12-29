import path from 'node:path';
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
  const { claimHostedLaunchGrant } = await import(
    '../src/memory/hosted-launch-grants.js'
  );
  const { closeDatabase } = await import('../src/memory/database.js');
  expect(claimHostedLaunchGrant('grant-a', 1_300, 1_000)).toBe(true);
  closeDatabase();
  expect(claimHostedLaunchGrant('grant-a', 1_300, 1_001)).toBe(false);
  expect(claimHostedLaunchGrant('grant-b', 1_300, 1_001)).toBe(true);
  expect(claimHostedLaunchGrant('expired-grant', 1_000, 1_001)).toBe(false);
});

test('upgrading a v84 database enables hosted launch grant replay protection', async () => {
  const { closeDatabase, initDatabase, withMemoryDatabase } = await import(
    '../src/memory/database.js'
  );
  const { claimHostedLaunchGrant } = await import(
    '../src/memory/hosted-launch-grants.js'
  );
  const dbPath = path.join(makeTempDir(), 'v84.db');
  initDatabase({ dbPath, quiet: true });
  withMemoryDatabase((db) => {
    db.exec(`
      DROP TABLE spent_hosted_launch_grants;
      DELETE FROM migrations WHERE version > 84;
      PRAGMA user_version = 84;
    `);
  });
  closeDatabase();

  initDatabase({ dbPath, quiet: true });

  expect(claimHostedLaunchGrant('grant-a', 1_300, 1_000)).toBe(true);
  expect(claimHostedLaunchGrant('grant-a', 1_300, 1_001)).toBe(false);
});
