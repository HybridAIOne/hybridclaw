import { expect, test, vi } from 'vitest';

import {
  buildSanitizedEnv,
  isSensitiveEnvName,
} from '@hybridclaw/shared/sensitive-env';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-sensitive-env-');
useCleanMocks({ resetModules: true, unstubAllEnvs: true });

test('buildSanitizedEnv rejects invalid source environments', () => {
  expect(() =>
    buildSanitizedEnv(null as unknown as Record<string, string | undefined>),
  ).toThrow(TypeError);
  expect(() =>
    buildSanitizedEnv(
      undefined as unknown as Record<string, string | undefined>,
    ),
  ).toThrow('buildSanitizedEnv: sourceEnv must be an object');
});

test('buildSanitizedEnv strips exact and pattern-matched credential names', () => {
  const sanitized = buildSanitizedEnv({
    ANTHROPIC_API_KEY: 'anthropic-secret',
    OPENAI_API_KEY: 'openai-secret',
    AWS_REGION: 'us-east-1',
    GITHUB_TOKEN: 'github-secret',
    HYBRIDCLAW_TEST_VISIBLE: 'visible',
  });

  expect(sanitized).toEqual({
    HYBRIDCLAW_TEST_VISIBLE: 'visible',
  });
  expect(isSensitiveEnvName('OPENAI_API_KEY')).toBe(true);
  expect(isSensitiveEnvName('ANTHROPIC_API_KEY')).toBe(true);
});

test.each([
  'API_KEY',
  'BREVO_SMTP_KEY',
  'HYBRIDCLAW_MASTER_KEY',
  'KEY',
  'TOKEN',
  'PASSWORD',
  'custom_service_secret',
])('isSensitiveEnvName treats %s as a credential', (name) => {
  expect(isSensitiveEnvName(name)).toBe(true);
});

test.each([
  'PATH',
  'HOME',
  'KEYCHAIN_PATH',
  'TOKENIZERS_PARALLELISM',
])('isSensitiveEnvName keeps %s', (name) => {
  expect(isSensitiveEnvName(name)).toBe(false);
});

test('buildSanitizedEnv strips caller-supplied credential names', () => {
  expect(
    buildSanitizedEnv(
      { SERVICE_LOGIN: 'user_a', HYBRIDCLAW_TEST_VISIBLE: 'visible' },
      [' service_login '],
    ),
  ).toEqual({ HYBRIDCLAW_TEST_VISIBLE: 'visible' });
});

test('every provider and runtime-secret key is a sensitive env name', async () => {
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', makeTempDir());
  vi.resetModules();
  const { PROVIDER_META } = await import('../src/providers/provider-meta.js');
  const { listRuntimeSecretMetadata } = await import(
    '../src/security/runtime-secrets.js'
  );
  const names = [
    ...Object.values(PROVIDER_META).flatMap((meta) => [
      ...('secretKey' in meta ? [meta.secretKey] : []),
      ...('envVars' in meta ? meta.envVars : []),
    ]),
    // With an empty store these are the built-in runtime secret keys.
    ...listRuntimeSecretMetadata().map((entry) => entry.name),
  ];
  expect(names.length).toBeGreaterThan(20);
  expect(names.filter((name) => !isSensitiveEnvName(name))).toEqual([]);
});
