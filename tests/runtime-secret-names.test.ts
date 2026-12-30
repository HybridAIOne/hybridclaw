import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-secret-names-');
useCleanMocks({ resetModules: true, unstubAllEnvs: true });

async function setup() {
  const dataDir = makeTempDir();
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', dataDir);
  vi.stubEnv('HYBRIDCLAW_MASTER_KEY', 'a'.repeat(64));
  const secrets = await import('../src/security/runtime-secrets.js');
  const refs = await import('../src/security/secret-refs.js');
  return { dataDir, secrets, refs };
}

test.each([' OPENAI_API_KEY ', 'OPENAI_API_KEY\n', '\tOPENAI_API_KEY'])(
  'a padded secret name %j is not a secret name',
  async (name) => {
    const { secrets, refs } = await setup();
    expect(secrets.isRuntimeSecretName(name)).toBe(false);
    expect(() =>
      secrets.saveNamedRuntimeSecrets({ [name]: 'test-shadow' }),
    ).toThrow(/Invalid secret name/);
    expect(refs.parseSecretInput({ source: 'store', id: name }).kind).toBe(
      'invalid',
    );
    expect(secrets.readStoredRuntimeSecret(name)).toBeNull();
  },
);

test('a padded entry in an older store neither shadows nor lists', async () => {
  const { dataDir, secrets } = await setup();
  secrets.saveNamedRuntimeSecrets({
    OPENAI_API_KEY: 'test-real',
    OTHER_TOKEN: 'test-other',
  });
  const file = path.join(dataDir, 'credentials.json');
  const store = JSON.parse(fs.readFileSync(file, 'utf-8'));
  store.entries[' OPENAI_API_KEY '] = store.entries.OTHER_TOKEN;
  fs.writeFileSync(file, JSON.stringify(store));
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  expect(secrets.readStoredRuntimeSecret('OPENAI_API_KEY')).toBe('test-real');
  expect(secrets.listStoredRuntimeSecretNames()).toEqual([
    'OPENAI_API_KEY',
    'OTHER_TOKEN',
  ]);
});
