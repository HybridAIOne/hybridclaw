/**
 * Doctor flags a pre-in-place-install home copy of a bundled, dependency-free
 * plugin (it shadows the bundled copy and misses its updates and skills), and
 * its fix switches the plugin back to the bundled copy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir('hybridclaw-doctor-bundled-plugins-');
useCleanMocks({ resetModules: true, unstubAllEnvs: true });

async function setup(withHomeCopy: boolean) {
  const homeDir = makeTempDir();
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', homeDir);
  vi.stubEnv('HYBRIDCLAW_DISABLE_CONFIG_WATCHER', '1');
  if (withHomeCopy) {
    const dir = path.join(homeDir, 'plugins', 'media-tools');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'hybridclaw.plugin.yaml'),
      'id: media-tools\nversion: 0.0.1\nentrypoint: index.js\n',
    );
    fs.writeFileSync(path.join(dir, 'index.js'), 'export default {};\n');
  }
  const config = await import('../src/config/runtime-config.ts');
  config.ensureRuntimeConfigFile();
  const { checkBundledPluginCopies } = await import(
    '../src/doctor/checks/bundled-plugins.ts'
  );
  return { homeDir, config, checkBundledPluginCopies };
}

test('no home copies is ok', async () => {
  const { checkBundledPluginCopies } = await setup(false);
  const [result] = await checkBundledPluginCopies();
  expect(result.severity).toBe('ok');
  expect(result.fix).toBeUndefined();
});

test('a home copy of a bundled plugin warns, and the fix restores the bundled copy', async () => {
  const { homeDir, config, checkBundledPluginCopies } = await setup(true);
  const [result] = await checkBundledPluginCopies();
  expect(result.severity).toBe('warn');
  expect(result.message).toContain('media-tools');

  await result.fix?.apply();

  expect(fs.existsSync(path.join(homeDir, 'plugins', 'media-tools'))).toBe(
    false,
  );
  expect(
    config
      .getRuntimeConfig()
      .plugins.list.find((entry) => entry.id === 'media-tools')?.enabled,
  ).toBe(true);
  expect((await checkBundledPluginCopies())[0].severity).toBe('ok');
});
