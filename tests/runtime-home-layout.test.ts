import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeConfig } from '../src/config/runtime-config.ts';
import { useTempDir } from './test-utils.ts';

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_CWD = process.cwd();
const ORIGINAL_HYBRIDAI_API_KEY = process.env.HYBRIDAI_API_KEY;
const ORIGINAL_OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const ORIGINAL_HF_TOKEN = process.env.HF_TOKEN;
const ORIGINAL_OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const ORIGINAL_GROQ_API_KEY = process.env.GROQ_API_KEY;
const ORIGINAL_DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
const ORIGINAL_GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ORIGINAL_GOOGLE_API_KEY = process.env.GOOGLE_API_KEY;
const ORIGINAL_BRAVE_API_KEY = process.env.BRAVE_API_KEY;
const ORIGINAL_PERPLEXITY_API_KEY = process.env.PERPLEXITY_API_KEY;
const ORIGINAL_TAVILY_API_KEY = process.env.TAVILY_API_KEY;
const ORIGINAL_DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const ORIGINAL_EMAIL_PASSWORD = process.env.EMAIL_PASSWORD;
const ORIGINAL_WEB_API_TOKEN = process.env.WEB_API_TOKEN;
const ORIGINAL_GATEWAY_API_TOKEN = process.env.GATEWAY_API_TOKEN;
const ORIGINAL_HYBRIDCLAW_MASTER_KEY = process.env.HYBRIDCLAW_MASTER_KEY;
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(TEST_DIR, '..');

const makeTempDir = useTempDir();

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

async function importFreshRuntimeSecrets(homeDir: string) {
  process.env.HOME = homeDir;
  vi.resetModules();
  return import('../src/security/runtime-secrets.ts');
}

async function importFreshRuntimeSecretsBootstrap(homeDir: string) {
  process.env.HOME = homeDir;
  vi.resetModules();
  return import('../src/security/runtime-secrets-bootstrap.ts');
}

async function importFreshRuntimeConfig(homeDir: string) {
  process.env.HOME = homeDir;
  vi.resetModules();
  return import('../src/config/runtime-config.ts');
}

async function importFreshConfigGlobals(homeDir: string) {
  process.env.HOME = homeDir;
  vi.resetModules();
  return import('../src/config/config.ts');
}

function readSecretStoreFile(homeDir: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(
      path.join(homeDir, '.hybridclaw', 'credentials.json'),
      'utf-8',
    ),
  ) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  process.chdir(ORIGINAL_CWD);
  restoreEnvVar('HOME', ORIGINAL_HOME);
  restoreEnvVar('HYBRIDAI_API_KEY', ORIGINAL_HYBRIDAI_API_KEY);
  restoreEnvVar('OPENROUTER_API_KEY', ORIGINAL_OPENROUTER_API_KEY);
  restoreEnvVar('HF_TOKEN', ORIGINAL_HF_TOKEN);
  restoreEnvVar('OPENAI_API_KEY', ORIGINAL_OPENAI_API_KEY);
  restoreEnvVar('GROQ_API_KEY', ORIGINAL_GROQ_API_KEY);
  restoreEnvVar('DEEPGRAM_API_KEY', ORIGINAL_DEEPGRAM_API_KEY);
  restoreEnvVar('GEMINI_API_KEY', ORIGINAL_GEMINI_API_KEY);
  restoreEnvVar('GOOGLE_API_KEY', ORIGINAL_GOOGLE_API_KEY);
  restoreEnvVar('BRAVE_API_KEY', ORIGINAL_BRAVE_API_KEY);
  restoreEnvVar('PERPLEXITY_API_KEY', ORIGINAL_PERPLEXITY_API_KEY);
  restoreEnvVar('TAVILY_API_KEY', ORIGINAL_TAVILY_API_KEY);
  restoreEnvVar('DISCORD_TOKEN', ORIGINAL_DISCORD_TOKEN);
  restoreEnvVar('EMAIL_PASSWORD', ORIGINAL_EMAIL_PASSWORD);
  restoreEnvVar('WEB_API_TOKEN', ORIGINAL_WEB_API_TOKEN);
  restoreEnvVar('GATEWAY_API_TOKEN', ORIGINAL_GATEWAY_API_TOKEN);
  restoreEnvVar('HYBRIDCLAW_MASTER_KEY', ORIGINAL_HYBRIDCLAW_MASTER_KEY);
});

describe('runtime secrets', () => {
  it('bootstraps and migrates plaintext credentials from ~/.hybridclaw/credentials.json', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const credentialsPath = path.join(
      homeDir,
      '.hybridclaw',
      'credentials.json',
    );
    fs.mkdirSync(path.dirname(credentialsPath), { recursive: true });
    fs.writeFileSync(
      credentialsPath,
      `${JSON.stringify(
        {
          HYBRIDAI_API_KEY: 'hai-1234567890abcdef',
          OPENROUTER_API_KEY: 'or-1234567890abcdef',
          HF_TOKEN: 'hf_1234567890abcdef',
          OPENAI_API_KEY: 'sk-test-openai-key',
          GROQ_API_KEY: 'gsk_test_groq',
          DEEPGRAM_API_KEY: 'deepgram-test-key',
          GEMINI_API_KEY: 'gemini-test-key',
          GOOGLE_API_KEY: 'google-test-key',
          DISCORD_TOKEN: 'discord-token',
          EMAIL_PASSWORD: 'email-password',
        },
        null,
        2,
      )}\n`,
      'utf-8',
    );
    delete process.env.HYBRIDAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.HF_TOKEN;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.DISCORD_TOKEN;
    delete process.env.EMAIL_PASSWORD;

    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    const runtimeSecretsBootstrap =
      await importFreshRuntimeSecretsBootstrap(homeDir);
    runtimeSecretsBootstrap.bootstrapRuntimeSecrets();

    expect(runtimeSecrets.runtimeSecretsPath()).toBe(credentialsPath);
    expect(runtimeSecrets.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-1234567890abcdef',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('OPENROUTER_API_KEY')).toBe(
      'or-1234567890abcdef',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('HF_TOKEN')).toBe(
      'hf_1234567890abcdef',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('OPENAI_API_KEY')).toBe(
      'sk-test-openai-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GROQ_API_KEY')).toBe(
      'gsk_test_groq',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('DEEPGRAM_API_KEY')).toBe(
      'deepgram-test-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GEMINI_API_KEY')).toBe(
      'gemini-test-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GOOGLE_API_KEY')).toBe(
      'google-test-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('DISCORD_TOKEN')).toBe(
      'discord-token',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('EMAIL_PASSWORD')).toBe(
      'email-password',
    );
    const stored = readSecretStoreFile(homeDir);
    expect(stored.version).toBe(1);
    expect(JSON.stringify(stored)).not.toContain('hai-1234567890abcdef');
    expect(
      fs.existsSync(
        path.join(homeDir, '.hybridclaw', 'credentials.json.legacy'),
      ),
    ).toBe(false);
    expect(process.env.HYBRIDAI_API_KEY).toBeUndefined();
  });

  it('drops reserved non-secret config keys during plaintext credential migration', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const credentialsPath = path.join(
      homeDir,
      '.hybridclaw',
      'credentials.json',
    );
    fs.mkdirSync(path.dirname(credentialsPath), { recursive: true });
    fs.writeFileSync(
      credentialsPath,
      `${JSON.stringify(
        {
          HYBRIDAI_API_KEY: 'hai-1234567890abcdef',
          CONTAINER_IMAGE: 'hybridclaw-agent',
          CONTAINER_MEMORY: '2g',
          CONTAINER_CPUS: '4',
          CONTAINER_TIMEOUT: '300000',
          DISCORD_PREFIX: '!claw',
          HEALTH_PORT: '8080',
          LOG_LEVEL: 'debug',
          DB_PATH: '/tmp/hybridclaw.db',
        },
        null,
        2,
      )}\n`,
      'utf-8',
    );

    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    const runtimeSecretsBootstrap =
      await importFreshRuntimeSecretsBootstrap(homeDir);
    runtimeSecretsBootstrap.bootstrapRuntimeSecrets();

    expect(runtimeSecrets.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-1234567890abcdef',
    );
    expect(
      runtimeSecrets.readStoredRuntimeSecret('CONTAINER_IMAGE'),
    ).toBeNull();
    expect(
      runtimeSecrets.readStoredRuntimeSecret('CONTAINER_MEMORY'),
    ).toBeNull();
    expect(runtimeSecrets.readStoredRuntimeSecret('CONTAINER_CPUS')).toBeNull();
    expect(
      runtimeSecrets.readStoredRuntimeSecret('CONTAINER_TIMEOUT'),
    ).toBeNull();
    expect(runtimeSecrets.readStoredRuntimeSecret('DISCORD_PREFIX')).toBeNull();
    expect(runtimeSecrets.readStoredRuntimeSecret('HEALTH_PORT')).toBeNull();
    expect(runtimeSecrets.readStoredRuntimeSecret('LOG_LEVEL')).toBeNull();
    expect(runtimeSecrets.readStoredRuntimeSecret('DB_PATH')).toBeNull();

    const stored = readSecretStoreFile(homeDir);
    expect(JSON.stringify(stored)).not.toContain('CONTAINER_IMAGE');
    expect(JSON.stringify(stored)).not.toContain('CONTAINER_MEMORY');
    expect(JSON.stringify(stored)).not.toContain('CONTAINER_CPUS');
    expect(JSON.stringify(stored)).not.toContain('CONTAINER_TIMEOUT');
    expect(JSON.stringify(stored)).not.toContain('DISCORD_PREFIX');
    expect(JSON.stringify(stored)).not.toContain('HEALTH_PORT');
    expect(JSON.stringify(stored)).not.toContain('LOG_LEVEL');
    expect(JSON.stringify(stored)).not.toContain('DB_PATH');
  });

  it('prefers stored runtime secrets over live env fallbacks for web search providers', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.BRAVE_API_KEY = 'env-brave-key';
    process.env.PERPLEXITY_API_KEY = 'env-perplexity-key';
    process.env.TAVILY_API_KEY = 'env-tavily-key';

    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveNamedRuntimeSecrets({
      BRAVE_API_KEY: 'stored-brave-key',
      PERPLEXITY_API_KEY: 'stored-perplexity-key',
      TAVILY_API_KEY: 'stored-tavily-key',
    });

    const config = await importFreshConfigGlobals(homeDir);

    expect(config.BRAVE_API_KEY).toBe('stored-brave-key');
    expect(config.PERPLEXITY_API_KEY).toBe('stored-perplexity-key');
    expect(config.TAVILY_API_KEY).toBe('stored-tavily-key');
  });

  it('persists a generated gateway API token for local CLI clients', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    delete process.env.WEB_API_TOKEN;
    delete process.env.GATEWAY_API_TOKEN;

    const firstConfig = await importFreshConfigGlobals(homeDir);
    const generatedToken = firstConfig.GATEWAY_API_TOKEN;

    expect(generatedToken).toMatch(/^[a-f0-9]{48}$/);
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    expect(
      runtimeSecrets.readStoredRuntimeSecret('GATEWAY_API_TOKEN'),
    ).toBeNull();

    expect(firstConfig.ensureGatewayApiTokenPersisted()).toBe(generatedToken);

    expect(runtimeSecrets.readStoredRuntimeSecret('GATEWAY_API_TOKEN')).toBe(
      generatedToken,
    );

    const secondConfig = await importFreshConfigGlobals(homeDir);
    expect(secondConfig.GATEWAY_API_TOKEN).toBe(generatedToken);
  });

  it('saves credentials under ~/.hybridclaw/credentials.json', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const credentialsPath = path.join(
      homeDir,
      '.hybridclaw',
      'credentials.json',
    );
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);

    const writtenPath = runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-fedcba0987654321',
      OPENROUTER_API_KEY: 'or-fedcba0987654321',
      HF_TOKEN: 'hf_fedcba0987654321',
      OPENAI_API_KEY: 'sk-saved-openai-key',
      GROQ_API_KEY: 'gsk_saved_groq',
      DEEPGRAM_API_KEY: 'deepgram-saved-key',
      GEMINI_API_KEY: 'gemini-saved-key',
      GOOGLE_API_KEY: 'google-saved-key',
      DISCORD_TOKEN: 'discord-token',
      EMAIL_PASSWORD: 'email-password',
    });

    expect(writtenPath).toBe(credentialsPath);
    const stored = readSecretStoreFile(homeDir);
    expect(stored.version).toBe(1);
    expect(JSON.stringify(stored)).not.toContain('hai-fedcba0987654321');
    expect(fs.statSync(path.join(homeDir, '.hybridclaw')).mode & 0o777).toBe(
      0o700,
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-fedcba0987654321',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('OPENROUTER_API_KEY')).toBe(
      'or-fedcba0987654321',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('HF_TOKEN')).toBe(
      'hf_fedcba0987654321',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('OPENAI_API_KEY')).toBe(
      'sk-saved-openai-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GROQ_API_KEY')).toBe(
      'gsk_saved_groq',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('DEEPGRAM_API_KEY')).toBe(
      'deepgram-saved-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GEMINI_API_KEY')).toBe(
      'gemini-saved-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GOOGLE_API_KEY')).toBe(
      'google-saved-key',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('DISCORD_TOKEN')).toBe(
      'discord-token',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('EMAIL_PASSWORD')).toBe(
      'email-password',
    );
  });

  it('rejects reserved non-secret config names in the named secret store', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);

    expect(() =>
      runtimeSecrets.saveNamedRuntimeSecrets({ CONTAINER_MEMORY: '2g' }),
    ).toThrow(/reserved for non-secret runtime config/);
  });

  it('migrates supported secrets from .env into ~/.hybridclaw/credentials.json', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const cwdDir = makeTempDir('hybridclaw-runtime-cwd-');
    const envPath = path.join(cwdDir, '.env');
    const credentialsPath = path.join(
      homeDir,
      '.hybridclaw',
      'credentials.json',
    );
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    fs.writeFileSync(
      envPath,
      [
        'HYBRIDAI_API_KEY=hai-from-dot-env',
        'OPENROUTER_API_KEY=or-from-dot-env',
        'HF_TOKEN=hf-from-dot-env',
        'OPENAI_API_KEY=sk-from-dot-env',
        'GROQ_API_KEY=gsk-from-dot-env',
        'DEEPGRAM_API_KEY=deepgram-from-dot-env',
        'GEMINI_API_KEY=gemini-from-dot-env',
        'GOOGLE_API_KEY=google-from-dot-env',
        'DISCORD_TOKEN=discord-from-dot-env',
        'EMAIL_PASSWORD=email-password-from-dot-env',
        'UNRELATED=value',
        '',
      ].join('\n'),
      'utf-8',
    );
    delete process.env.HYBRIDAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.HF_TOKEN;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.DISCORD_TOKEN;
    delete process.env.EMAIL_PASSWORD;
    process.chdir(cwdDir);

    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.loadRuntimeSecrets();

    expect(infoSpy).toHaveBeenCalledWith(
      `Migrating .env to ${credentialsPath}`,
    );
    expect(readSecretStoreFile(homeDir).version).toBe(1);
    expect(runtimeSecrets.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('OPENROUTER_API_KEY')).toBe(
      'or-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('HF_TOKEN')).toBe(
      'hf-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('OPENAI_API_KEY')).toBe(
      'sk-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GROQ_API_KEY')).toBe(
      'gsk-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('DEEPGRAM_API_KEY')).toBe(
      'deepgram-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GEMINI_API_KEY')).toBe(
      'gemini-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('GOOGLE_API_KEY')).toBe(
      'google-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('DISCORD_TOKEN')).toBe(
      'discord-from-dot-env',
    );
    expect(runtimeSecrets.readStoredRuntimeSecret('EMAIL_PASSWORD')).toBe(
      'email-password-from-dot-env',
    );
    expect(fs.readFileSync(envPath, 'utf-8')).toContain(
      'HYBRIDAI_API_KEY=hai-from-dot-env',
    );
  });

  it('reads updated managed secrets when credentials.json changes', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');

    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({ HF_TOKEN: 'hf-old-token' });
    expect(runtimeSecrets.readStoredRuntimeSecret('HF_TOKEN')).toBe(
      'hf-old-token',
    );

    runtimeSecrets.saveRuntimeSecrets({ HF_TOKEN: 'hf-new-token' });
    expect(runtimeSecrets.readStoredRuntimeSecret('HF_TOKEN')).toBe(
      'hf-new-token',
    );

    runtimeSecrets.saveRuntimeSecrets({ HF_TOKEN: null });
    expect(runtimeSecrets.readStoredRuntimeSecret('HF_TOKEN')).toBeNull();
  });

  it('fails closed when the master key does not match the encrypted store', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-master-key-mismatch-test',
    });

    process.env.HYBRIDCLAW_MASTER_KEY = 'wrong-master-key';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reloaded = await importFreshRuntimeSecrets(homeDir);

    expect(reloaded.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to decrypt'),
    );
  });

  it('does not migrate .env secrets over an unreadable encrypted store', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const cwdDir = makeTempDir('hybridclaw-runtime-cwd-');
    const envPath = path.join(cwdDir, '.env');
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-preserve-existing-secret',
    });
    const encryptedBefore = fs.readFileSync(
      runtimeSecrets.runtimeSecretsPath(),
      'utf-8',
    );

    fs.writeFileSync(envPath, 'HYBRIDAI_API_KEY=hai-from-dot-env\n', 'utf-8');
    process.chdir(cwdDir);
    process.env.HYBRIDCLAW_MASTER_KEY = 'wrong-master-key';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const reloaded = await importFreshRuntimeSecrets(homeDir);

    reloaded.loadRuntimeSecrets();

    expect(fs.readFileSync(reloaded.runtimeSecretsPath(), 'utf-8')).toBe(
      encryptedBefore,
    );
    expect(reloaded.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to decrypt'),
    );
    expect(infoSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Migrating .env to'),
    );
  });

  it.each([
    ['another master key', 'wrong-master-key'],
    ['no master key', undefined],
  ])('leaves the stored secrets alone with %s', async (_case, key) => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({ HYBRIDAI_API_KEY: 'hai-kept' });
    const filePath = runtimeSecrets.runtimeSecretsPath();
    const before = fs.readFileSync(filePath, 'utf-8');

    restoreEnvVar('HYBRIDCLAW_MASTER_KEY', key);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const locked = await importFreshRuntimeSecrets(homeDir);

    expect(() =>
      locked.saveRuntimeSecrets({ GATEWAY_API_TOKEN: 'new-token' }),
    ).toThrow(/Nothing was saved.*master key/);
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(before);

    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const unlocked = await importFreshRuntimeSecrets(homeDir);
    expect(unlocked.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-kept',
    );
    unlocked.saveRuntimeSecrets({ GATEWAY_API_TOKEN: 'new-token' });
    expect(unlocked.readStoredRuntimeSecrets()).toEqual({
      GATEWAY_API_TOKEN: 'new-token',
      HYBRIDAI_API_KEY: 'hai-kept',
    });
  });

  it('starts without its master key and keeps the stored secrets', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    delete process.env.GATEWAY_API_TOKEN;
    delete process.env.WEB_API_TOKEN;
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({ HYBRIDAI_API_KEY: 'hai-kept' });
    const filePath = runtimeSecrets.runtimeSecretsPath();
    const before = fs.readFileSync(filePath, 'utf-8');

    delete process.env.HYBRIDCLAW_MASTER_KEY;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = await importFreshConfigGlobals(homeDir);
    config.ensureGatewayApiTokenPersisted();

    expect(config.GATEWAY_API_TOKEN).not.toBe('');
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(before);
  });

  it('keeps an entry it cannot decrypt until that entry is changed', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.HYBRIDCLAW_MASTER_KEY = 'other-master-key';
    const other = await importFreshRuntimeSecrets(homeDir);
    other.saveRuntimeSecrets({ OPENAI_API_KEY: 'openai-other-key' });
    const filePath = other.runtimeSecretsPath();
    const foreign = (
      readSecretStoreFile(homeDir).entries as Record<string, unknown>
    ).OPENAI_API_KEY;
    fs.rmSync(filePath);

    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({ HYBRIDAI_API_KEY: 'hai-readable' });
    const mixed = readSecretStoreFile(homeDir);
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        ...mixed,
        entries: { ...(mixed.entries as object), OPENAI_API_KEY: foreign },
      }),
    );

    runtimeSecrets.saveRuntimeSecrets({ GROQ_API_KEY: 'groq-added' });
    runtimeSecrets.saveRuntimeSecrets({
      GROQ_API_KEY: null,
      HYBRIDAI_API_KEY: null,
    });
    expect(readSecretStoreFile(homeDir).entries).toEqual({
      OPENAI_API_KEY: foreign,
    });

    // Nothing shows any more whether this is the right key.
    expect(() =>
      runtimeSecrets.saveRuntimeSecrets({ GROQ_API_KEY: 'groq-added' }),
    ).toThrow(/master key.*secret unset.*It holds: OPENAI_API_KEY\./);
  });

  it('removes a secret by name without the master key', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-kept',
      OPENAI_API_KEY: 'openai-given-up',
    });

    delete process.env.HYBRIDCLAW_MASTER_KEY;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const locked = await importFreshRuntimeSecrets(homeDir);
    locked.saveRuntimeSecrets({ OPENAI_API_KEY: null });
    expect(fs.existsSync(path.join(homeDir, '.hybridclaw/credentials.master.key'))).toBe(
      false,
    );

    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    expect(locked.readStoredRuntimeSecrets()).toEqual({
      HYBRIDAI_API_KEY: 'hai-kept',
    });

    delete process.env.HYBRIDCLAW_MASTER_KEY;
    locked.saveRuntimeSecrets({ HYBRIDAI_API_KEY: null });
    locked.saveRuntimeSecrets({ GROQ_API_KEY: 'groq-new-start' });
    expect(locked.readStoredRuntimeSecrets()).toEqual({
      GROQ_API_KEY: 'groq-new-start',
    });
  });

  it('a value in .env does not replace an entry it cannot decrypt', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const cwdDir = makeTempDir('hybridclaw-runtime-cwd-');
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-readable',
      OPENAI_API_KEY: 'openai-stored',
    });
    const store = readSecretStoreFile(homeDir) as {
      entries: Record<string, { ciphertext: string }>;
    };
    const damaged = store.entries.HYBRIDAI_API_KEY.ciphertext;
    store.entries.OPENAI_API_KEY.ciphertext = damaged;
    fs.writeFileSync(
      runtimeSecrets.runtimeSecretsPath(),
      `${JSON.stringify(store)}\n\n`,
    );
    fs.writeFileSync(
      path.join(cwdDir, '.env'),
      'OPENAI_API_KEY=openai-old\nGROQ_API_KEY=groq-old\n',
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});

    runtimeSecrets.loadRuntimeSecrets(cwdDir);

    expect(runtimeSecrets.readStoredRuntimeSecrets()).toEqual({
      GROQ_API_KEY: 'groq-old',
      HYBRIDAI_API_KEY: 'hai-readable',
    });
    expect(readSecretStoreFile(homeDir).entries).toMatchObject({
      OPENAI_API_KEY: { ciphertext: damaged },
    });
  });

  it.each([
    ['replaced', 'openai-new', { OPENAI_API_KEY: 'openai-new' }],
    ['deleted', null, {}],
  ])('lets an entry it cannot decrypt be %s', async (_case, value, stored) => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.HYBRIDCLAW_MASTER_KEY = 'correct-master-key';
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-readable',
      OPENAI_API_KEY: 'openai-old',
    });
    const store = readSecretStoreFile(homeDir) as {
      entries: Record<string, { ciphertext: string }>;
    };
    store.entries.OPENAI_API_KEY.ciphertext =
      store.entries.HYBRIDAI_API_KEY.ciphertext;
    fs.writeFileSync(
      runtimeSecrets.runtimeSecretsPath(),
      `${JSON.stringify(store)}\n\n`,
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    runtimeSecrets.saveRuntimeSecrets({ OPENAI_API_KEY: value });

    expect(
      (await importFreshRuntimeSecrets(homeDir)).readStoredRuntimeSecrets(),
    ).toEqual({ HYBRIDAI_API_KEY: 'hai-readable', ...stored });
  });

  it('does not replace a credentials file it cannot parse', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    const filePath = runtimeSecrets.runtimeSecretsPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const damaged = '{"KEY": x-key}';
    fs.writeFileSync(filePath, damaged);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(runtimeSecrets.migrateLegacyRuntimeSecretsFile()).toBe(false);
    expect(() =>
      runtimeSecrets.saveRuntimeSecrets({ GATEWAY_API_TOKEN: 'new-token' }),
    ).toThrow(/Nothing was saved.*cannot be read: it is not valid JSON\./);
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(damaged);
    // JSON.parse would quote the line.
    expect(warn).toHaveBeenCalled();
    expect(warn.mock.calls.join()).not.toContain('x-key');
  });

  it.each([
    '',
    '\n',
    '{}',
    '{"version": 1, "entries": {}}',
  ])('saves into a credentials file that holds only %j', async (content) => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    const filePath = runtimeSecrets.runtimeSecretsPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);

    runtimeSecrets.saveRuntimeSecrets({ GATEWAY_API_TOKEN: 'new-token' });

    expect(runtimeSecrets.readStoredRuntimeSecret('GATEWAY_API_TOKEN')).toBe(
      'new-token',
    );
  });

  it('restores the legacy plaintext file when encrypted migration validation fails', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const cwdDir = makeTempDir('hybridclaw-runtime-cwd-');
    const credentialsPath = path.join(
      homeDir,
      '.hybridclaw',
      'credentials.json',
    );
    const legacyPath = `${credentialsPath}.legacy`;
    const plaintextCredentials = `${JSON.stringify(
      { HYBRIDAI_API_KEY: 'hai-validation-rollback-test' },
      null,
      2,
    )}\n`;
    fs.mkdirSync(path.dirname(credentialsPath), { recursive: true });
    fs.writeFileSync(credentialsPath, plaintextCredentials, 'utf-8');
    process.chdir(cwdDir);

    const originalReadFileSync = fs.readFileSync.bind(fs);
    let credentialsReadCount = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((filePath, options) => {
      if (String(filePath) === credentialsPath && options === 'utf-8') {
        credentialsReadCount += 1;
        if (credentialsReadCount === 2) {
          return '{"version":1,"entries":' as never;
        }
      }
      return originalReadFileSync(filePath as never, options as never) as never;
    }) as typeof fs.readFileSync);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtimeSecretsBootstrap =
      await importFreshRuntimeSecretsBootstrap(homeDir);

    runtimeSecretsBootstrap.bootstrapRuntimeSecrets();

    expect(fs.readFileSync(credentialsPath, 'utf-8')).toBe(
      plaintextCredentials,
    );
    expect(fs.existsSync(legacyPath)).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to migrate legacy plaintext credentials'),
    );
  });

  it('treats runtime home permission fixes as best effort', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-best-effort-permissions',
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const chmodSpy = vi.spyOn(fs, 'chmodSync').mockImplementation((target) => {
      if (target === path.join(homeDir, '.hybridclaw')) {
        throw new Error('read-only filesystem');
      }
    });

    const reloaded = await importFreshRuntimeSecrets(homeDir);

    expect(reloaded.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-best-effort-permissions',
    );
    expect(chmodSpy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to set permissions'),
    );
  });

  it('preserves the previous encrypted store when atomic secret writes fail', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({
      HYBRIDAI_API_KEY: 'hai-before-atomic-write-failure',
    });
    const encryptedBefore = fs.readFileSync(
      runtimeSecrets.runtimeSecretsPath(),
      'utf-8',
    );
    const originalRenameSync = fs.renameSync.bind(fs);
    vi.spyOn(fs, 'renameSync').mockImplementation(((source, destination) => {
      if (
        String(destination) === runtimeSecrets.runtimeSecretsPath() &&
        String(source).includes('.tmp-')
      ) {
        throw new Error('simulated rename failure');
      }
      return originalRenameSync(source, destination);
    }) as typeof fs.renameSync);

    expect(() =>
      runtimeSecrets.saveRuntimeSecrets({
        HYBRIDAI_API_KEY: 'hai-after-atomic-write-failure',
      }),
    ).toThrow(/simulated rename failure/);
    expect(fs.readFileSync(runtimeSecrets.runtimeSecretsPath(), 'utf-8')).toBe(
      encryptedBefore,
    );

    const reloaded = await importFreshRuntimeSecrets(homeDir);
    expect(reloaded.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-before-atomic-write-failure',
    );
  });

  it('prefers stored secrets over shell-provided fallbacks during config refresh', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-secrets-');
    process.env.HF_TOKEN = 'hf-from-shell';

    const runtimeSecrets = await importFreshRuntimeSecrets(homeDir);
    runtimeSecrets.saveRuntimeSecrets({ HF_TOKEN: 'hf-from-file' });
    const config = await importFreshConfigGlobals(homeDir);
    config.refreshRuntimeSecretsFromEnv();

    expect(config.HUGGINGFACE_API_KEY).toBe('hf-from-file');
  });
});

describe('runtime home layout', () => {
  it('does not probe or migrate runtime files in the current working directory', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-home-');
    const cwdDir = makeTempDir('hybridclaw-runtime-cwd-');
    const legacyConfigPath = path.join(cwdDir, 'config.json');
    const legacyDataDir = path.join(cwdDir, 'data');
    const legacyMarkerPath = path.join(legacyDataDir, 'marker.txt');
    const legacyConfig = JSON.parse(
      fs.readFileSync(
        path.join(WORKSPACE_ROOT, 'config.example.json'),
        'utf-8',
      ),
    ) as RuntimeConfig;

    legacyConfig.hybridai.defaultModel = 'legacy/cwd-model';

    fs.writeFileSync(
      legacyConfigPath,
      `${JSON.stringify(legacyConfig, null, 2)}\n`,
      'utf-8',
    );
    fs.mkdirSync(legacyDataDir, { recursive: true });
    fs.writeFileSync(legacyMarkerPath, 'legacy-data\n', 'utf-8');

    process.chdir(cwdDir);
    await importFreshRuntimeConfig(homeDir);

    const homeConfigPath = path.join(homeDir, '.hybridclaw', 'config.json');
    const homeConfig = JSON.parse(
      fs.readFileSync(homeConfigPath, 'utf-8'),
    ) as RuntimeConfig;

    expect(homeConfig.hybridai.defaultModel).not.toBe('legacy/cwd-model');
    expect(fs.existsSync(legacyConfigPath)).toBe(true);
    expect(fs.readFileSync(legacyMarkerPath, 'utf-8')).toBe('legacy-data\n');
    expect(
      fs.existsSync(path.join(homeDir, '.hybridclaw', 'migration-backups')),
    ).toBe(false);
  });

  it('does not treat ~/.hybridclaw/data as a legacy cwd data directory when launched from runtime home', async () => {
    const homeDir = makeTempDir('hybridclaw-runtime-home-');
    const runtimeHomeDir = path.join(homeDir, '.hybridclaw');
    const runtimeDataDir = path.join(runtimeHomeDir, 'data');
    const runtimeMarkerPath = path.join(runtimeDataDir, 'marker.txt');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    fs.mkdirSync(runtimeDataDir, { recursive: true });
    fs.writeFileSync(runtimeMarkerPath, 'runtime-data\n', 'utf-8');

    process.chdir(runtimeHomeDir);
    await importFreshRuntimeConfig(homeDir);

    expect(fs.readFileSync(runtimeMarkerPath, 'utf-8')).toBe('runtime-data\n');
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('runtime data migration failed'),
    );
    expect(fs.existsSync(path.join(runtimeHomeDir, 'migration-backups'))).toBe(
      false,
    );
  });
});
