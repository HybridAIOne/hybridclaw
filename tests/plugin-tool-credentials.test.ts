import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

const temp = useTempDir();
useCleanMocks({ resetModules: true, unstubAllEnvs: true });

test('tool credentials are encrypted, plugin scoped, and unavailable to generic sinks or env fallback', {
  timeout: 90000,
}, async () => {
  const home = temp();
  const key = 'TOOL_ONLY__TEST_PLUGIN__SERVICE';
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', home);
  vi.stubEnv('HYBRIDCLAW_MASTER_KEY', 'a'.repeat(64));
  vi.stubEnv(key, 'environment-placeholder');
  const store = await import('../src/security/runtime-secrets.js');
  const { createPluginApi } = await import('../src/plugins/plugin-api.js');
  const { resolveStoredSecretForInjection } = await import(
    '../src/gateway/gateway-secret-injection.js'
  );
  const api = (pluginId = 'test-plugin', declared = true) =>
    createPluginApi({
      pluginId,
      pluginDir: home,
      cwd: home,
      homeDir: home,
      manager: {} as never,
      pluginConfig: {},
      config: JSON.parse(readFileSync('config.example.json', 'utf8')),
      registrationMode: 'full',
      declaredEnv: [key],
      declaredCredentials: declared ? [key] : [],
    });
  const owner = api();
  expect(owner.getCredential(key)).toBeUndefined();
  const file = store.saveNamedRuntimeSecrets({ [key]: 'test-store-value' });
  expect(readFileSync(file, 'utf8')).not.toContain('test-store-value');
  expect(store.listStoredRuntimeSecretNames()).toContain(key);
  expect(store.readStoredRuntimeSecret(key)).toBeNull();
  expect(store.readStoredRuntimeSecrets()).not.toHaveProperty(key);
  expect(() =>
    resolveStoredSecretForInjection({ secretName: key, sinkKind: 'dom' }),
  ).toThrow();
  expect(api('test-plugin', false).getCredential(key)).toBeUndefined();
  for (const other of ['test', 'test_plugin', 'other-plugin'])
    expect(api(other).getCredential(key)).toBeUndefined();
  expect(owner.getCredential(key)).toBe('test-store-value');
  store.saveNamedRuntimeSecrets({ [key]: 'test-rotation' });
  expect(owner.getCredential(key)).toBe('test-rotation');
  store.saveNamedRuntimeSecrets({ [key]: null });
  expect(owner.getCredential(key)).toBeUndefined();
});
