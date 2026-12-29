import fs from 'node:fs';
import path from 'node:path';

import { expect, it, vi } from 'vitest';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hc-future-config-');
useCleanMocks({
  cleanup: cleanupGatewayRuntime,
  resetModules: true,
  unstubAllEnvs: true,
  unstubAllGlobals: true,
});

const currentVersion: number = JSON.parse(
  fs.readFileSync(new URL('../config.example.json', import.meta.url), 'utf-8'),
).version;
const futureVersion = currentVersion + 1;
const incompatible = new RegExp(
  `schema v${futureVersion}.*v${currentVersion}.*Upgrade`,
);

function prepareRuntimeHome(): string {
  const dir = makeTempDir();
  vi.stubEnv('HOME', dir);
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', dir);
  vi.stubEnv('GATEWAY_API_TOKEN', 'test-key');
  return path.join(dir, 'config.json');
}

function writeFutureConfig(configPath: string): Buffer {
  const bytes = Buffer.from(`{
  "version": ${futureVersion},
  "ops": {"gatewayInternalBaseUrl": "http://gateway.test", "future": {"enabled": true}},
  "futureSection": {"nested": ["keep this"]}
}
`);
  fs.writeFileSync(configPath, bytes, { mode: 0o600 });
  return bytes;
}

it('sends a chat through the configured gateway without writing future config or revisions', async () => {
  const configPath = prepareRuntimeHome();
  const original = writeFutureConfig(configPath);
  const fetch = vi.fn(async () =>
    Response.json({ status: 'success', result: 'hello', toolsUsed: [] }),
  );
  vi.stubGlobal('fetch', fetch);

  const { gatewayChat } = await import('../src/gateway/gateway-client.js');
  expect(fs.readFileSync(configPath).equals(original)).toBe(true);

  await expect(
    gatewayChat({
      sessionId: 's1',
      guildId: null,
      channelId: 'web',
      userId: 'user-1',
      username: 'web',
      content: 'hello',
    }),
  ).resolves.toMatchObject({ status: 'success', result: 'hello' });
  expect(fetch).toHaveBeenCalledWith(
    'http://gateway.test/api/chat',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer test-key' }),
    }),
  );

  const config = await import('../src/config/runtime-config.js');
  expect(config.getRuntimeConfig().version).toBe(futureVersion);
  expect(fs.readFileSync(configPath).equals(original)).toBe(true);
  expect(fs.existsSync(config.runtimeConfigRevisionPath())).toBe(false);
});

it('keeps existing revision state intact when reading or trying to replace a future config', async () => {
  const configPath = prepareRuntimeHome();
  const config = await import('../src/config/runtime-config.js');
  const supported = config.updateRuntimeConfig((draft) => {
    draft.discord.prefix = '!test';
  });
  const lastGood = config.getLastKnownGoodRuntimeConfigState();
  const revisions = config.listRuntimeConfigRevisions();
  expect(lastGood).not.toBeNull();
  expect(revisions).toHaveLength(1);
  const original = writeFutureConfig(configPath);

  const mutator = vi.fn();
  expect(() => config.reloadRuntimeConfig()).toThrow(incompatible);
  expect(() => config.updateRuntimeConfig(mutator)).toThrow(incompatible);
  expect(mutator).not.toHaveBeenCalled();
  expect(() => config.saveRuntimeConfig(supported)).toThrow(incompatible);
  expect(() => config.restoreLastKnownGoodRuntimeConfig()).toThrow(
    incompatible,
  );
  expect(() => config.restoreRuntimeConfigRevision(revisions[0].id)).toThrow(
    incompatible,
  );

  await cleanupGatewayRuntime();
  vi.resetModules();
  await import('../src/gateway/gateway-client.js');
  const reloaded = await import('../src/config/runtime-config.js');
  expect(fs.readFileSync(configPath).equals(original)).toBe(true);
  expect(reloaded.getLastKnownGoodRuntimeConfigState()).toEqual(lastGood);
  expect(reloaded.listRuntimeConfigRevisions()).toEqual(revisions);
});

it('rejects a future-version replacement even when the file on disk is supported', async () => {
  const configPath = prepareRuntimeHome();
  const config = await import('../src/config/runtime-config.js');
  const original = fs.readFileSync(configPath);
  const draft = { ...config.getRuntimeConfig(), version: futureVersion };

  expect(() => config.saveRuntimeConfig(draft)).toThrow(incompatible);
  expect(fs.readFileSync(configPath).equals(original)).toBe(true);
});

it('rechecks the disk schema when an update began against a supported file', async () => {
  const configPath = prepareRuntimeHome();
  const config = await import('../src/config/runtime-config.js');
  const lastGood = config.getLastKnownGoodRuntimeConfigState();
  let futureBytes: Buffer | undefined;

  expect(() =>
    config.updateRuntimeConfig((draft) => {
      futureBytes = writeFutureConfig(configPath);
      draft.discord.prefix = '!test';
    }),
  ).toThrow(incompatible);

  expect(fs.readFileSync(configPath)).toEqual(futureBytes);
  expect(config.getLastKnownGoodRuntimeConfigState()).toEqual(lastGood);
  expect(config.listRuntimeConfigRevisions()).toHaveLength(0);
});
