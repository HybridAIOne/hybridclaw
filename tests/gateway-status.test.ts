import { getChannelPluginCatalogEntry } from '../src/channels/channel-plugin-catalog.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import { useTempDir } from './test-utils.js';
import YAML from 'yaml';
import type { RuntimeConfig } from '../src/config/runtime-config.js';

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_CWD = process.cwd();
const ORIGINAL_DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const ORIGINAL_HYBRIDAI_API_KEY = process.env.HYBRIDAI_API_KEY;
const ORIGINAL_OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const ORIGINAL_ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const ORIGINAL_MISTRAL_API_KEY = process.env.MISTRAL_API_KEY;
const ORIGINAL_HF_TOKEN = process.env.HF_TOKEN;
const ORIGINAL_MSTEAMS_APP_ID = process.env.MSTEAMS_APP_ID;
const ORIGINAL_MSTEAMS_APP_PASSWORD = process.env.MSTEAMS_APP_PASSWORD;
const ORIGINAL_MSTEAMS_TENANT_ID = process.env.MSTEAMS_TENANT_ID;

const makeTempHome = useTempDir('hybridclaw-gateway-status-');

function writeRuntimeConfig(
  homeDir: string,
  mutator?: (config: RuntimeConfig) => void,
): void {
  const configPath = path.join(homeDir, '.hybridclaw', 'config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const config = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'config.example.json'), 'utf-8'),
  ) as RuntimeConfig;
  config.ops.dbPath = path.join(
    homeDir,
    '.hybridclaw',
    'data',
    'hybridclaw.db',
  );
  mutator?.(config);
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8');
  fs.chmodSync(configPath, 0o600);
}

function readMainAgentPolicy(homeDir: string): Record<string, unknown> {
  return YAML.parse(
    fs.readFileSync(mainAgentPolicyPath(homeDir), 'utf-8'),
  ) as Record<string, unknown>;
}

function mainAgentPolicyPath(homeDir: string): string {
  return path.join(
    homeDir,
    '.hybridclaw',
    'data',
    'agents',
    'main',
    'workspace',
    '.hybridclaw',
    'policy.yaml',
  );
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.sig`;
}

afterEach(async () => {
  try {
    await cleanupGatewayRuntime();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock('../src/logger.js');
    vi.doUnmock('../src/plugins/plugin-manager.js');
    vi.doUnmock('../src/providers/openrouter-discovery.js');
    vi.doUnmock('../src/providers/hybridai-discovery.js');
    vi.doUnmock('../src/providers/model-catalog.js');
    vi.doUnmock('../src/providers/local-discovery.js');
    vi.doUnmock('../src/auth/anthropic-auth.js');
    vi.doUnmock('../src/providers/hybridai-health.js');
    vi.doUnmock('../src/providers/local-health.js');
    vi.doUnmock('../src/infra/container-setup.js');
    vi.resetModules();
    restoreEnvVar('HOME', ORIGINAL_HOME);
    process.chdir(ORIGINAL_CWD);
    restoreEnvVar('DISCORD_TOKEN', ORIGINAL_DISCORD_TOKEN);
    restoreEnvVar('HYBRIDAI_API_KEY', ORIGINAL_HYBRIDAI_API_KEY);
    restoreEnvVar('OPENROUTER_API_KEY', ORIGINAL_OPENROUTER_API_KEY);
    restoreEnvVar('ANTHROPIC_API_KEY', ORIGINAL_ANTHROPIC_API_KEY);
    restoreEnvVar('MISTRAL_API_KEY', ORIGINAL_MISTRAL_API_KEY);
    restoreEnvVar('HF_TOKEN', ORIGINAL_HF_TOKEN);
    restoreEnvVar('MSTEAMS_APP_ID', ORIGINAL_MSTEAMS_APP_ID);
    restoreEnvVar('MSTEAMS_APP_PASSWORD', ORIGINAL_MSTEAMS_APP_PASSWORD);
    restoreEnvVar('MSTEAMS_TENANT_ID', ORIGINAL_MSTEAMS_TENANT_ID);
  }
});

function mockHealthProbes(options?: {
  hybridaiReachable?: boolean;
  hybridaiError?: string;
  localBackends?: Array<{
    backend: 'ollama' | 'lmstudio' | 'vllm';
    reachable: boolean;
    latencyMs?: number;
    error?: string;
    modelCount?: number;
  }>;
}): void {
  const reachable = options?.hybridaiReachable ?? false;
  const localBackends = new Map(
    (options?.localBackends || []).map((entry) => [
      entry.backend,
      {
        backend: entry.backend,
        reachable: entry.reachable,
        latencyMs: entry.latencyMs ?? 10,
        ...(entry.error ? { error: entry.error } : {}),
        ...(typeof entry.modelCount === 'number'
          ? { modelCount: entry.modelCount }
          : {}),
      },
    ]),
  );
  vi.doMock('../src/providers/hybridai-health.js', () => ({
    hybridAIProbe: {
      get: vi.fn(async () => ({
        reachable,
        latencyMs: 10,
        modelCount: 3,
        ...(reachable ? {} : { error: options?.hybridaiError ?? 'mocked' }),
      })),
      peek: vi.fn(() => null),
      invalidate: vi.fn(),
    },
  }));
  vi.doMock('../src/providers/local-health.js', () => ({
    localBackendsProbe: {
      get: vi.fn(async () => new Map(localBackends)),
      peek: vi.fn(() => new Map(localBackends)),
      invalidate: vi.fn(),
    },
    checkConnection: vi.fn(),
    checkAllBackends: vi.fn(async () => new Map()),
  }));
}

test('getGatewayStatus includes build/runtime diagnostics', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir);
  vi.resetModules();
  mockHealthProbes();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });

  const status = await getGatewayStatus({ refreshProviderHealth: false });

  expect(status.localModelsSupported).toBe(
    process.platform === 'darwin' && process.arch === 'arm64' &&
    Number.parseInt(os.release(), 10) >= 24,
  );

  expect(status.build).toMatchObject({
    version: status.version,
    packageRoot: process.cwd(),
    cwd: process.cwd(),
    execPath: process.execPath,
    nodeVersion: process.version,
    pid: process.pid,
    ppid: process.ppid,
    startedAt: expect.any(String),
    staleBuild: expect.any(Boolean),
  });
  expect(status.build?.entrypoint).toBeTruthy();
  expect(status.build?.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'gateway-http-proxy',
        sourcePath: path.join(
          process.cwd(),
          'src/gateway/gateway-http-proxy.ts',
        ),
        buildPath: path.join(process.cwd(), 'dist/cli.js'),
        status: expect.stringMatching(
          /^(ok|source_newer|missing_source|missing_build)$/,
        ),
      }),
    ]),
  );
});

test('getGatewayStatus uses cached HybridAI health when probe exceeds deadline', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-test-gateway-status-timeout';
  writeRuntimeConfig(homeDir);
  vi.resetModules();

  const hybridAIGet = vi.fn(() => new Promise<never>(() => {}));
  vi.doMock('../src/providers/hybridai-health.js', () => ({
    hybridAIProbe: {
      get: hybridAIGet,
      peek: vi.fn(() => ({
        reachable: true,
        latencyMs: 42,
        modelCount: 7,
      })),
      invalidate: vi.fn(),
    },
  }));
  vi.doMock('../src/providers/local-health.js', () => ({
    localBackendsProbe: {
      get: vi.fn(async () => new Map()),
      peek: vi.fn(() => new Map()),
      invalidate: vi.fn(),
    },
    checkConnection: vi.fn(),
    checkAllBackends: vi.fn(async () => new Map()),
  }));

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });

  vi.useFakeTimers();
  const statusPromise = getGatewayStatus();
  await vi.advanceTimersByTimeAsync(750);
  const status = await statusPromise;

  expect(hybridAIGet).toHaveBeenCalledTimes(1);
  expect(status.providerHealth?.hybridai).toMatchObject({
    reachable: true,
    latencyMs: 42,
    modelCount: 7,
  });
});

test('getGatewayStatus uses cached HybridAI health when probe rejects', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-test-gateway-status-reject';
  writeRuntimeConfig(homeDir);
  vi.resetModules();

  const hybridAIGet = vi.fn(async () => {
    throw new Error('probe failed');
  });
  vi.doMock('../src/providers/hybridai-health.js', () => ({
    hybridAIProbe: {
      get: hybridAIGet,
      peek: vi.fn(() => ({
        reachable: true,
        latencyMs: 39,
        modelCount: 6,
      })),
      invalidate: vi.fn(),
    },
  }));
  vi.doMock('../src/providers/local-health.js', () => ({
    localBackendsProbe: {
      get: vi.fn(async () => new Map()),
      peek: vi.fn(() => new Map()),
      invalidate: vi.fn(),
    },
    checkConnection: vi.fn(),
    checkAllBackends: vi.fn(async () => new Map()),
  }));

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });

  const status = await getGatewayStatus();

  expect(hybridAIGet).toHaveBeenCalledTimes(1);
  expect(status.providerHealth?.hybridai).toMatchObject({
    reachable: true,
    latencyMs: 39,
    modelCount: 6,
  });
});

test('getGatewayStatus omits Codex health when Codex was never configured', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir);
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });

  const status = await getGatewayStatus({ refreshProviderHealth: false });

  expect(status.codex).toMatchObject({
    authenticated: false,
    reloginRequired: true,
  });
  expect(status.providerHealth?.codex).toBeUndefined();
});

test('getGatewayStatus keeps Codex login health when Codex is selected', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'openai-codex/gpt-5.4';
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });

  const status = await getGatewayStatus({ refreshProviderHealth: false });

  expect(status.providerHealth?.codex).toMatchObject({
    kind: 'remote',
    reachable: false,
    error: 'Login required',
    loginRequired: true,
    detail: 'Login required',
  });
});

test('getGatewayStatus includes Codex auth state', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-test-gateway-status-1234567890';
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { saveCodexAuthStore, extractExpiresAtFromJwt } = await import(
    '../src/auth/codex-auth.ts'
  );
  const { initDatabase } = await import('../src/memory/db.ts');
  const accessToken = makeJwt({
    exp: Math.floor(Date.now() / 1000) + 600,
    chatgpt_account_id: 'acct_gateway',
  });

  saveCodexAuthStore(
    {
      version: 1,
      credentials: {
        accessToken,
        refreshToken: 'refresh_gateway',
        accountId: 'acct_gateway',
        expiresAt: extractExpiresAtFromJwt(accessToken),
        provider: 'openai-codex',
        authMethod: 'oauth',
        source: 'device-code',
        lastRefresh: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    },
  );
  const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (
      url.origin === 'https://chatgpt.com' &&
      url.pathname === '/backend-api/codex/models'
    ) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'gpt-5-codex',
              context_window: 400_000,
              max_output_tokens: 128_000,
            },
            {
              id: 'gpt-5.4',
              context_window: 400_000,
              max_output_tokens: 128_000,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  initDatabase({ quiet: true });

  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const status = await getGatewayStatus();

  expect(status.codex).toMatchObject({
    authenticated: true,
    source: 'device-code',
    accountId: 'acct_gateway',
    reloginRequired: false,
  });
  expect(status.codex?.expiresAt).toBeGreaterThan(Date.now());
  expect(status.providerHealth?.codex).toMatchObject({
    kind: 'remote',
    reachable: true,
    modelCount: 12,
  });
  const codexRequest = fetchMock.mock.calls
    .map(([input, init]) => ({
      url: new URL(String(input)),
      init: init as RequestInit | undefined,
    }))
    .find(
      ({ url }) =>
        url.origin === 'https://chatgpt.com' &&
        url.pathname === '/backend-api/codex/models',
    );
  expect(codexRequest).toBeDefined();
  expect(codexRequest?.url.searchParams.get('client_version')).toBeTruthy();
  expect(status.hybridai).toEqual({
    apiKeyConfigured: true,
    apiKeySource: 'env',
  });
  expect(status.providerHealth?.hybridai).toMatchObject({
    kind: 'remote',
    reachable: true,
    modelCount: expect.any(Number),
  });
});

test('getGatewayAdminModels discovers Codex models from the models endpoint', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();

  const { saveCodexAuthStore, extractExpiresAtFromJwt } = await import(
    '../src/auth/codex-auth.ts'
  );
  const accessToken = makeJwt({
    exp: Math.floor(Date.now() / 1000) + 600,
    chatgpt_account_id: 'acct_gateway_models',
  });
  saveCodexAuthStore(
    {
      version: 1,
      credentials: {
        accessToken,
        refreshToken: 'refresh_gateway_models',
        accountId: 'acct_gateway_models',
        expiresAt: extractExpiresAtFromJwt(accessToken),
        provider: 'openai-codex',
        authMethod: 'oauth',
        source: 'device-code',
        lastRefresh: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    },
  );
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'openai-codex/gpt-5-codex';
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });

  const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (
      url.origin === 'https://chatgpt.com' &&
      url.pathname === '/backend-api/codex/models'
    ) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'gpt-5-codex',
              context_window: 400_000,
              max_output_tokens: 128_000,
            },
            {
              id: 'gpt-5.4',
              context_window: 400_000,
              max_output_tokens: 128_000,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminModels } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await getGatewayAdminModels();

  expect(result.providerStatus?.codex).toMatchObject({
    modelCount: 12,
  });
  const codexRequest = fetchMock.mock.calls
    .map(([input, init]) => ({
      url: new URL(String(input)),
      init: init as RequestInit | undefined,
    }))
    .find(
      ({ url }) =>
        url.origin === 'https://chatgpt.com' &&
        url.pathname === '/backend-api/codex/models',
    );
  expect(codexRequest).toBeDefined();
  expect(codexRequest?.url.searchParams.get('client_version')).toBeTruthy();
  expect(result.models).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'openai-codex/gpt-5-codex',
        contextWindow: 400_000,
        maxTokens: 128_000,
      }),
      expect.objectContaining({
        id: 'openai-codex/gpt-5.4',
        contextWindow: 400_000,
        maxTokens: 128_000,
      }),
      expect.objectContaining({
        id: 'openai-codex/gpt-5.4-mini',
        contextWindow: 400_000,
        maxTokens: null,
      }),
    ]),
  );
});

test('model list codex uses the current Codex models payload shape', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { saveCodexAuthStore, extractExpiresAtFromJwt } = await import(
    '../src/auth/codex-auth.ts'
  );
  const accessToken = makeJwt({
    exp: Math.floor(Date.now() / 1000) + 600,
    chatgpt_account_id: 'acct_gateway_model_list_codex',
  });
  saveCodexAuthStore(
    {
      version: 1,
      credentials: {
        accessToken,
        refreshToken: 'refresh_gateway_model_list_codex',
        accountId: 'acct_gateway_model_list_codex',
        expiresAt: extractExpiresAtFromJwt(accessToken),
        provider: 'openai-codex',
        authMethod: 'oauth',
        source: 'device-code',
        lastRefresh: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    },
  );
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });

  const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (
      url.origin === 'https://chatgpt.com' &&
      url.pathname === '/backend-api/codex/models'
    ) {
      return new Response(
        JSON.stringify({
          models: [
            {
              slug: 'gpt-5.2-codex',
              display_name: 'gpt-5.2-codex',
              supported_in_api: true,
              context_window: 272_000,
            },
            {
              slug: 'legacy-hidden-preview',
              display_name: 'legacy-hidden-preview',
              supported_in_api: false,
              context_window: 1,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-codex-current-shape',
    guildId: null,
    channelId: 'channel-model-list-codex-current-shape',
    args: ['model', 'list', 'codex'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (codex)');
  expect(result.text).toContain('openai-codex/gpt-5.2-codex');
  expect(result.text).toContain('openai-codex/gpt-5.3-codex');
  expect(result.text).toContain('openai-codex/gpt-5.3-codex-spark');
  expect(result.text).toContain('openai-codex/gpt-5.4');
  expect(result.text).toContain('openai-codex/gpt-5.4-mini');
  expect(result.text).not.toContain('legacy-hidden-preview');
  expect(result.text).not.toContain('No models available for provider');
  const codexRequest = fetchMock.mock.calls
    .map(([input, init]) => ({
      url: new URL(String(input)),
      init: init as RequestInit | undefined,
    }))
    .find(
      ({ url }) =>
        url.origin === 'https://chatgpt.com' &&
        url.pathname === '/backend-api/codex/models',
    );
  expect(codexRequest).toBeDefined();
  expect(codexRequest?.url.searchParams.get('client_version')).toBeTruthy();
  expect(codexRequest?.init?.headers).toMatchObject({
    Authorization: `Bearer ${accessToken}`,
    'Chatgpt-Account-Id': 'acct_gateway_model_list_codex',
    'OpenAI-Beta': 'responses=experimental',
  });
});

test('getGatewayStatus includes enabled remote model providers in provider health', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.MISTRAL_API_KEY = 'mistral-test-gateway-status-1234567890';
  vi.resetModules();
  mockHealthProbes();
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
    config.mistral.enabled = true;
    config.mistral.models = ['mistral/mistral-large-latest'];
    config.huggingface.enabled = false;
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.providerHealth?.openrouter).toMatchObject({
    kind: 'remote',
    reachable: false,
    error: 'Not authenticated',
    modelCount: 0,
    detail: 'Not authenticated',
  });
  expect(status.providerHealth?.mistral).toMatchObject({
    kind: 'remote',
    reachable: true,
    modelCount: 0,
    detail: 'Authenticated',
  });
  expect(status.providerHealth?.huggingface).toBeUndefined();
});

test('getGatewayAdminModels provider counts match the catalog rows', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
  });
  vi.doMock('../src/providers/model-catalog.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/model-catalog.js')
    >('../src/providers/model-catalog.js');
    return {
      ...actual,
      refreshAvailableModelCatalogs: vi.fn(async () => {}),
      getAvailableModelList: vi.fn(() => [
        'openrouter/anthropic/claude-sonnet-4',
        'openrouter/openai/gpt-4.1-mini',
        'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
      ]),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminModels } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await getGatewayAdminModels();

  expect(result.providerStatus?.openrouter).toMatchObject({
    modelCount: 3,
  });
});

test('getGatewayAdminModels refreshes local offline status without waiting for the hourly catalog interval', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'mac-mlx/spark-x2.5-4b';
    config.local.discovery.intervalMs = 3_600_000;
    config.local.endpoints = [
      {
        name: 'mac-mlx',
        type: 'mlx',
        enabled: true,
        baseUrl: 'http://127.0.0.1:8321/v1',
        apiKey: 'test-key',
        zone: 'local',
      },
      {
        name: 'other-mac',
        type: 'mlx',
        enabled: true,
        baseUrl: 'http://127.0.0.1:8322/v1',
        apiKey: 'test-key',
        zone: 'local',
      },
    ];
  });
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let running = true;
  const localRequests: Array<{ url: string; method: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!/^http:\/\/127\.0\.0\.1:832[12]\/v1\/models$/.test(url)) {
        throw new Error('Unexpected request');
      }
      localRequests.push({ url, method: init?.method ?? 'GET' });
      if (!running && url.includes(':8321/'))
        throw new Error('Connection refused');
      return new Response(
        JSON.stringify({
          data: [
            { id: 'spark-x2.5-4b', context_length: 40960, max_tokens: 2048 },
          ],
        }),
        { status: 200 },
      );
    }),
  );
  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminModels } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });
  expect((await getGatewayAdminModels()).models).toContainEqual(
    expect.objectContaining({
      id: 'mac-mlx/spark-x2.5-4b',
      discovered: true,
      zone: 'local',
    }),
  );
  expect(localRequests).toHaveLength(2);

  running = false;
  now += 29_999;
  await getGatewayAdminModels();
  expect(localRequests).toHaveLength(2);
  now += 1;
  const offline = await getGatewayAdminModels();
  expect(offline.models).toContainEqual(
    expect.objectContaining({
      id: 'mac-mlx/spark-x2.5-4b',
      discovered: false,
      zone: 'local',
    }),
  );
  expect(offline.models).toContainEqual(
    expect.objectContaining({
      id: 'other-mac/spark-x2.5-4b',
      discovered: true,
    }),
  );
  expect(localRequests).toHaveLength(4);

  running = true;
  now += 30_000;
  expect((await getGatewayAdminModels()).models).toContainEqual(
    expect.objectContaining({ id: 'mac-mlx/spark-x2.5-4b', discovered: true }),
  );
  expect(localRequests).toHaveLength(6);
  expect(localRequests.every((request) => request.method === 'GET')).toBe(true);
});

test('getGatewayAdminModels tags each row with its providerHealth key', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
  });
  vi.doMock('../src/providers/model-catalog.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/model-catalog.js')
    >('../src/providers/model-catalog.js');
    const modelList = [
      'gpt-4.1-mini', // bare slug = HybridAI passthrough
      'openai-codex/gpt-5', // openai-codex/ prefix maps to providerHealth key 'codex'
      'openrouter/anthropic/claude-sonnet-4',
      'gemini/gemini-2.5-pro',
      'ollama/llama-3.1',
      'haigpu2/google/gemma-4-e4b-it',
    ];
    return {
      ...actual,
      refreshAvailableModelCatalogs: vi.fn(async () => {}),
      getAvailableModelList: vi.fn((provider?: string) => {
        if (provider === 'ollama') return ['ollama/llama-3.1'];
        if (provider === 'vllm') return ['haigpu2/google/gemma-4-e4b-it'];
        if (provider === 'lmstudio' || provider === 'llamacpp') return [];
        return modelList;
      }),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminModels } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await getGatewayAdminModels();

  const byId = Object.fromEntries(result.models.map((m) => [m.id, m.provider]));
  expect(byId['gpt-4.1-mini']).toBe('hybridai');
  // The 'openai-codex/' id prefix must translate to the 'codex' providerHealth key.
  expect(byId['openai-codex/gpt-5']).toBe('codex');
  expect(byId['openrouter/anthropic/claude-sonnet-4']).toBe('openrouter');
  expect(byId['gemini/gemini-2.5-pro']).toBe('gemini');
  expect(byId['ollama/llama-3.1']).toBe('ollama');
  expect(byId['haigpu2/google/gemma-4-e4b-it']).toBe('vllm');
});

test('getGatewayAdminModels treats hybridai-prefixed models as HybridAI without warning', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();

  const warnMock = vi.fn();
  vi.doMock('../src/logger.js', () => ({
    logger: { warn: warnMock },
  }));
  vi.doMock('../src/providers/model-catalog.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/model-catalog.js')
    >('../src/providers/model-catalog.js');
    return {
      ...actual,
      refreshAvailableModelCatalogs: vi.fn(async () => {}),
      getAvailableModelList: vi.fn(() => [
        'hybridai/o1-preview',
        'hybridai/o3-mini',
        'hybridai/gpt-6-luna',
      ]),
      getSupportedModelReasoningEfforts: vi.fn(
        (provider: string, id: string) =>
          provider === 'hybridai' && id === 'hybridai/gpt-6-luna'
            ? ['none', 'low', 'medium', 'high', 'xhigh']
            : [],
      ),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminModels } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await getGatewayAdminModels();

  const byId = Object.fromEntries(result.models.map((m) => [m.id, m.provider]));
  expect(byId['hybridai/o1-preview']).toBe('hybridai');
  expect(byId['hybridai/o3-mini']).toBe('hybridai');
  expect(
    result.models.find((model) => model.id === 'hybridai/gpt-6-luna')
      ?.supportedReasoningEfforts,
  ).toEqual(['none', 'low', 'medium', 'high', 'xhigh']);
  expect(
    result.models.find((model) => model.id === 'hybridai/o1-preview')
      ?.supportedReasoningEfforts,
  ).toEqual([]);
  expect(warnMock).not.toHaveBeenCalledWith(
    expect.anything(),
    'Unknown provider prefix in model id; defaulting to hybridai',
  );
});

test('getGatewayAdminModels populates context windows from provider discovery', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
  });
  vi.doMock('../src/providers/model-catalog.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/model-catalog.js')
    >('../src/providers/model-catalog.js');
    return {
      ...actual,
      refreshAvailableModelCatalogs: vi.fn(async () => {}),
      getAvailableModelList: vi.fn(() => [
        'openrouter/anthropic/claude-sonnet-4',
      ]),
    };
  });
  vi.doMock('../src/providers/openrouter-discovery.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/openrouter-discovery.js')
    >('../src/providers/openrouter-discovery.js');
    return {
      ...actual,
      getDiscoveredOpenRouterModelContextWindow: vi.fn((model: string) =>
        model === 'openrouter/anthropic/claude-sonnet-4' ? 200_000 : null,
      ),
      getDiscoveredOpenRouterModelMaxTokens: vi.fn(() => null),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminModels } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await getGatewayAdminModels();

  expect(result.models).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'openrouter/anthropic/claude-sonnet-4',
        contextWindow: 200_000,
      }),
    ]),
  );
});

test('getGatewayStatus includes the configured default agent id', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();
  writeRuntimeConfig(homeDir, (config) => {
    config.agents = {
      ...(config.agents ?? {}),
      defaultAgentId: 'charly',
      list: [{ id: 'main' }, { id: 'charly' }],
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.defaultAgentId).toBe('charly');
});

test('getGatewayStatus reports plugin channels without their plugins as unlinked', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.channelPlugins).toContainEqual({
    channel: 'whatsapp',
    pluginId: 'whatsapp',
    installSource:
      getChannelPluginCatalogEntry('whatsapp')?.installSource,
    transportAvailable: false,
    loadFailed: false,
  });
  expect(status.whatsapp).toEqual({
    enabled: expect.any(Boolean),
    linked: false,
    pairingQrText: null,
    pairingUpdatedAt: null,
    pairingError: null,
  });
  expect(status.line).toMatchObject({ enabled: false, linked: false });
});

test('getGatewayStatus includes the current WhatsApp pairing QR text', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();
  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const { fakeWhatsAppRegistration } = await import('./helpers/fake-channel-transport.js');
  const { registerChannelTransport } = await import(
    '../src/channels/channel-transport.ts'
  );
  registerChannelTransport({
    ...fakeWhatsAppRegistration(),
    getPairingState: () => ({ pairingQrText: '▄▄\n██', updatedAt: '2026-04-08T10:00:00.000Z', error: null }),
  });

  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.channelPlugins).toContainEqual(
    expect.objectContaining({ channel: 'whatsapp', transportAvailable: true }),
  );
  expect(status.whatsapp).toMatchObject({
    linked: false,
    jid: null,
    pairingQrText: '▄▄\n██',
    pairingUpdatedAt: '2026-04-08T10:00:00.000Z',
    pairingError: null,
  });
});

test('getGatewayStatus includes Discord token status from runtime secrets', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.DISCORD_TOKEN;
  vi.resetModules();
  mockHealthProbes();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { saveRuntimeSecrets } = await import(
    '../src/security/runtime-secrets.ts'
  );
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  saveRuntimeSecrets({
    DISCORD_TOKEN: 'discord-test-token',
  });
  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.discord).toEqual({
    tokenConfigured: true,
    tokenSource: 'runtime-secrets',
  });
});

test('getGatewayStatus includes voice Twilio credential status', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.TWILIO_AUTH_TOKEN;
  vi.resetModules();
  mockHealthProbes();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { saveRuntimeSecrets } = await import(
    '../src/security/runtime-secrets.ts'
  );
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.ts'
  );
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  saveRuntimeSecrets({
    TWILIO_AUTH_TOKEN: 'voice-auth-token',
  });
  updateRuntimeConfig((draft) => {
    draft.voice.enabled = true;
    draft.voice.twilio.accountSid = 'AC123';
    draft.voice.twilio.fromNumber = '+14155550123';
    draft.voice.twilio.authToken = '';
    draft.voice.maxConcurrentCalls = 8;
  });
  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.voice).toEqual({
    enabled: true,
    mode: 'relay',
    accountSidConfigured: true,
    fromNumberConfigured: true,
    authTokenConfigured: true,
    authTokenSource: 'runtime-secrets',
    realtimeConfigured: expect.any(Boolean),
    maxConcurrentCalls: 8,
    pluginLoaded: false,
  });
});

test('getGatewayStatus reports missing HybridAI API keys separately from provider health', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.HYBRIDAI_API_KEY;
  process.chdir(homeDir);
  vi.resetModules();
  mockHealthProbes();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.hybridai).toEqual({
    apiKeyConfigured: false,
    apiKeySource: null,
  });
  expect(status.providerHealth?.hybridai).toMatchObject({
    kind: 'remote',
    reachable: false,
  });
});

test('status command includes the current session agent', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.ts'
  );
  const { agentWorkspaceDir } = await import('../src/infra/ipc.js');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  upsertRegisteredAgent({
    id: 'research',
    model: 'openai-codex/gpt-5.3-codex',
  });

  await handleGatewayCommand({
    sessionId: 'session-status-agent',
    guildId: null,
    channelId: 'channel-status-agent',
    args: ['agent', 'switch', 'research'],
  });
  const result = await handleGatewayCommand({
    sessionId: 'session-status-agent',
    guildId: null,
    channelId: 'channel-status-agent',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Status');
  expect(result.text).toContain('Agent: research');
  expect(result.text).toContain(
    `CWD: ${path.resolve(agentWorkspaceDir('research'))}`,
  );
});

test('status command reports proxy mode for HybridAI proxy agents', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.ts'
  );
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  upsertRegisteredAgent({
    id: 'proxy-support',
    model: 'openai-codex/gpt-5.3-codex',
    proxy: {
      kind: 'hybridai',
      baseUrl: 'https://hybridai.one',
      chatbotId: '051df245-3f6e-459e-a890-c7e28e094a71',
      apiKey: { source: 'store', id: 'HYBRIDAI_API_KEY' },
      conversationScope: 'user',
    },
  });

  await handleGatewayCommand({
    sessionId: 'session-status-proxy-agent',
    guildId: null,
    channelId: 'channel-status-proxy-agent',
    args: ['agent', 'switch', 'proxy-support'],
  });
  const result = await handleGatewayCommand({
    sessionId: 'session-status-proxy-agent',
    guildId: null,
    channelId: 'channel-status-proxy-agent',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Status');
  expect(result.text).toContain('Mode: HybridAI proxy');
  expect(result.text).toContain('Agent: proxy-support');
  expect(result.text).toContain('Upstream: https://hybridai.one');
  expect(result.text).toContain(
    'Chatbot: 051df245-3f6e-459e-a890-c7e28e094a71',
  );
  expect(result.text).toContain('Conversation scope: user');
  expect(result.text).not.toContain('Model:');
  expect(result.text).not.toContain('Tokens:');
  expect(result.text).not.toContain('Cache:');
  expect(result.text).not.toContain('Context:');
  expect(result.text).not.toContain('CWD:');
  expect(result.text).not.toContain('Runtime:');
  expect(result.text).not.toContain('Sandbox:');
  expect(result.text).not.toContain('RAG:');
  expect(result.text).not.toContain('Ralph:');
});

test('status command includes active sandbox session ids when present', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  vi.doMock('../src/agent/executor.js', async (importOriginal) => {
    const actual =
      await importOriginal<typeof import('../src/agent/executor.js')>();
    return {
      ...actual,
      getActiveExecutorSessionIds: vi.fn(() => [
        'agent:main:channel:openai:chat:dm:peer:aaaabbbbccccdddd',
        'agent:main:channel:openai:chat:dm:peer:1111222233334444',
      ]),
      getSandboxDiagnostics: vi.fn(() => ({
        mode: 'host' as const,
        modeExplicit: true,
        runningInsideContainer: false,
        image: null,
        network: null,
        memory: null,
        memorySwap: null,
        cpus: null,
        securityFlags: ['workspace fencing'],
        mountAllowlistPath: '/tmp/mount-allowlist.json',
        additionalMountsConfigured: 0,
        activeSessions: 2,
        activeSessionIds: [
          'agent:main:channel:openai:chat:dm:peer:aaaabbbbccccdddd',
          'agent:main:channel:openai:chat:dm:peer:1111222233334444',
        ],
        warning: 'Running in host mode without container isolation.',
      })),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const status = (adminActions?: string[]) =>
    handleGatewayCommand({
      sessionId: 'session-status-sandbox',
      guildId: null,
      channelId: 'tui',
      args: ['status'],
      adminActions,
    });
  const result = await status();

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('Sandbox sessions:');
  expect(result.text).toContain(
    'agent:main:channel:openai:chat:dm:peer:aaaabbbbccccdddd',
  );

  // They are other people's chats to a phone that may only chat.
  const phone = await status(['chat.send']);
  expect(phone.kind).toBe('info');
  expect(phone.text).not.toContain('channel:openai');
});

test('status command includes the configured container version when available', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  vi.doMock('../src/agent/executor.js', async (importOriginal) => {
    const actual =
      await importOriginal<typeof import('../src/agent/executor.js')>();
    return {
      ...actual,
      getSandboxDiagnostics: vi.fn(() => ({
        mode: 'container' as const,
        modeExplicit: true,
        runningInsideContainer: false,
        image: 'hybridclaw-agent',
        network: 'bridge',
        memory: '2g',
        memorySwap: null,
        cpus: '2',
        securityFlags: ['read-only rootfs'],
        mountAllowlistPath: '/tmp/mount-allowlist.json',
        additionalMountsConfigured: 0,
        activeSessions: 1,
        activeSessionIds: [],
        warning: null,
      })),
    };
  });
  vi.doMock('../src/infra/container-setup.js', async (importOriginal) => {
    const actual =
      await importOriginal<typeof import('../src/infra/container-setup.js')>();
    return {
      ...actual,
      resolveContainerImageStatus: vi.fn(async () => ({
        version: '0.12.6',
        shortId: '1234567890ab',
      })),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-status-container-version',
    guildId: null,
    channelId: 'tui',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    'Container: hybridclaw-agent · v0.12.6 · id 1234567890ab',
  );
});

test('sessions command includes abbreviated first and last message snippets', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { getOrCreateSession, initDatabase, storeMessage } = await import(
    '../src/memory/db.ts'
  );
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const session = getOrCreateSession(
    'session-sessions-snippet',
    null,
    'web',
    'main',
  );
  storeMessage(
    session.id,
    'user_a',
    'user_a',
    'user',
    'First prompt that should appear as an abbreviated preview because it is intentionally long and wordy for testing.',
  );
  storeMessage(
    session.id,
    'assistant',
    'assistant',
    'assistant',
    'Final assistant reply that should also be shortened in the sessions listing because it is similarly verbose.',
  );

  const result = await handleGatewayCommand({
    sessionId: session.id,
    guildId: null,
    channelId: 'web',
    args: ['sessions'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Sessions');
  expect(result.text).toContain('session-sessions-snippet');
  expect(result.text).toContain('last: ');
  expect(result.text).not.toContain('last active ');
  expect(result.text).toContain('"First prompt that should appear as an..."');
  expect(result.text).toContain('"Final assistant reply that should als..."');
  expect(result.text).toContain('" ... "');
});

test('sessions prune defaults to dry-run and keeps matched sessions', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-16T12:00:00.000Z'));
  vi.resetModules();

  const {
    getOrCreateSession,
    getSessionById,
    initDatabase,
    storeMessage,
    withMemoryDatabase,
  } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const oldSession = getOrCreateSession(
    'session-prune-old-dry-run',
    null,
    'web',
    'main',
  );
  storeMessage(
    oldSession.id,
    'user_a',
    'user_a',
    'user',
    'Old message retained by dry run.',
  );
  withMemoryDatabase((db) => {
    db.prepare('UPDATE sessions SET last_active = ? WHERE id = ?').run(
      '2026-01-01T00:00:00.000Z',
      oldSession.id,
    );
  });

  const result = await handleGatewayCommand({
    sessionId: 'session-prune-command-dry-run',
    guildId: null,
    channelId: 'web',
    args: ['sessions', 'prune', '--older-than', '90d'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Sessions Prune Dry Run');
  expect(result.text).toContain('Matched: 1 session');
  expect(result.text).toContain('No sessions were deleted.');
  expect(result.text).toContain('session-prune-old-dry-run');
  expect(getSessionById(oldSession.id)).toBeDefined();
});

test('sessions prune confirm deletes old sessions and skips protected sessions', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-16T12:00:00.000Z'));
  vi.resetModules();
  vi.doMock('../src/agent/executor.js', async (importOriginal) => {
    const actual =
      await importOriginal<typeof import('../src/agent/executor.js')>();
    return {
      ...actual,
      getActiveExecutorSessionIds: vi.fn(() => ['session-prune-active']),
    };
  });

  const {
    getOrCreateSession,
    getRecentStructuredAuditForSession,
    getSessionById,
    initDatabase,
    storeMessage,
    withMemoryDatabase,
  } = await import('../src/memory/db.ts');
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const deletedSession = getOrCreateSession(
    'session-prune-delete',
    null,
    'web',
    'main',
  );
  const recentSession = getOrCreateSession(
    'session-prune-recent',
    null,
    'web',
    'main',
  );
  const fullAutoSession = getOrCreateSession(
    'session-prune-fullauto',
    null,
    'web',
    'main',
  );
  const schedulerSession = getOrCreateSession(
    'scheduler:session-prune',
    null,
    'scheduler',
    'main',
  );
  const activeSession = getOrCreateSession(
    'session-prune-active',
    null,
    'web',
    'main',
  );

  for (const targetSession of [
    deletedSession,
    recentSession,
    fullAutoSession,
    schedulerSession,
    activeSession,
  ]) {
    storeMessage(
      targetSession.id,
      'user_a',
      'user_a',
      'user',
      `Message for ${targetSession.id}`,
    );
  }

  withMemoryDatabase((db) => {
    const updateLastActive = db.prepare(
      'UPDATE sessions SET last_active = ? WHERE id = ?',
    );
    for (const targetSession of [
      deletedSession,
      fullAutoSession,
      schedulerSession,
      activeSession,
    ]) {
      updateLastActive.run('2026-01-01T00:00:00.000Z', targetSession.id);
    }
    updateLastActive.run('2026-06-01T00:00:00.000Z', recentSession.id);
    db.prepare('UPDATE sessions SET full_auto_enabled = 1 WHERE id = ?').run(
      fullAutoSession.id,
    );
  });

  const result = await handleGatewayCommand({
    sessionId: 'session-prune-command-confirm',
    guildId: null,
    channelId: 'web',
    args: ['sessions', 'prune', '--older-than=90d', '--confirm'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Pruned Sessions');
  expect(result.text).toContain('Matched: 1 session');
  expect(result.text).toContain('Protected skipped: 3');
  expect(result.text).toContain('Deleted: 1 session');
  await flushAuditTrail();
  const auditEvents = getRecentStructuredAuditForSession(
    'session-prune-command-confirm',
    10,
  );
  expect(auditEvents[0]?.event_type).toBe('session.prune');
  expect(JSON.parse(auditEvents[0]?.payload || '{}')).toMatchObject({
    type: 'session.prune',
    source: 'command',
    olderThan: '90d',
    matchedCount: 1,
    deletedCount: 1,
    protectedSkipped: 3,
    invalidTimestampSkipped: 0,
    deletedRows: {
      messages: 1,
    },
  });
  expect(getSessionById(deletedSession.id)).toBeUndefined();
  expect(getSessionById(recentSession.id)).toBeDefined();
  expect(getSessionById(fullAutoSession.id)).toBeDefined();
  expect(getSessionById(schedulerSession.id)).toBeDefined();
  expect(getSessionById(activeSession.id)).toBeDefined();
});

test('sessions prune rejects retention windows shorter than 24h', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-prune-short-window',
    guildId: null,
    channelId: 'web',
    args: ['sessions', 'prune', '--older-than', '1h', '--confirm'],
  });

  expect(result.kind).toBe('error');
  if (result.kind !== 'error') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('must be at least 24h');
});

test('sessions active lists active sandbox sessions and clear-active stops them', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  const stopAllExecutionsMock = vi.fn();
  vi.doMock('../src/agent/executor.js', async (importOriginal) => {
    const actual =
      await importOriginal<typeof import('../src/agent/executor.js')>();
    return {
      ...actual,
      getActiveExecutorSessionIds: vi.fn(() => [
        'agent:main:channel:openai:chat:dm:peer:aaaabbbbccccdddd',
        'agent:main:channel:openai:chat:dm:peer:1111222233334444',
      ]),
      stopAllExecutions: stopAllExecutionsMock,
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const activeResult = await handleGatewayCommand({
    sessionId: 'session-active-sandbox',
    guildId: null,
    channelId: 'tui',
    args: ['sessions', 'active'],
  });
  expect(activeResult.kind).toBe('info');
  if (activeResult.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${activeResult.kind}`);
  }
  expect(activeResult.title).toBe('Active Sandbox Sessions');
  expect(activeResult.text).toContain('Count: 2');
  expect(activeResult.text).toContain(
    'agent:main:channel:openai:chat:dm:peer:aaaabbbbccccdddd',
  );

  const clearResult = await handleGatewayCommand({
    sessionId: 'session-active-sandbox',
    guildId: null,
    channelId: 'tui',
    args: ['sessions', 'clear-active'],
  });
  expect(clearResult.kind).toBe('info');
  if (clearResult.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${clearResult.kind}`);
  }
  expect(clearResult.title).toBe('Stopped Sandbox Sessions');
  expect(clearResult.text).toContain('Stopped 2 active sandbox sessions.');
  expect(stopAllExecutionsMock).toHaveBeenCalledTimes(1);
});

test('auth status hybridai shows local HybridAI auth details', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.HYBRIDAI_API_KEY;
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.baseUrl = 'https://hybridai.example';
    config.hybridai.defaultModel = 'gpt-4.1-mini';
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { saveRuntimeSecrets } = await import(
    '../src/security/runtime-secrets.ts'
  );
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  saveRuntimeSecrets({
    HYBRIDAI_API_KEY: 'hai-status1234567890abcd',
  });
  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-auth-status',
    guildId: null,
    channelId: 'tui',
    args: ['auth', 'status', 'hybridai'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('HybridAI Auth Status');
  expect(result.text).toContain('Authenticated: yes');
  expect(result.text).toContain('Source: runtime-secrets');
  expect(result.text).toContain('API key: configured');
  expect(result.text).not.toContain('credentials.json');
  expect(result.text).not.toContain('Path:');
  expect(result.text).toContain('Base URL: https://hybridai.example');
  expect(result.text).toContain('Default model: hybridai/gpt-4.1-mini');
  expect(result.text).toContain(
    'Billing: unavailable from this status command',
  );
});

test('auth status hybridai is restricted outside local TUI/web sessions', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-auth-status-remote',
    guildId: 'guild-1',
    channelId: 'discord-channel-1',
    args: ['auth', 'status', 'hybridai'],
  });

  expect(result.kind).toBe('error');
  if (result.kind !== 'error') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Auth Status Restricted');
  expect(result.text).toContain('only available from local TUI/web sessions');
});

test('auth status supports all configured providers from local sessions', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-status-1234567890';
  process.env.MISTRAL_API_KEY = 'mistral-status-1234567890';
  process.env.HF_TOKEN = 'hf-status-1234567890';
  process.env.MSTEAMS_APP_ID = 'teams-app-id';
  process.env.MSTEAMS_APP_PASSWORD = 'teams-status-1234567890';
  process.env.MSTEAMS_TENANT_ID = 'teams-tenant-id';
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.mistral.enabled = true;
    config.huggingface.enabled = true;
    config.msteams.enabled = true;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.vllm.enabled = false;
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const cases = [
    {
      provider: 'codex',
      expectedTitle: 'Codex Auth Status',
      expectedText: 'Authenticated:',
    },
    {
      provider: 'openrouter',
      expectedTitle: 'OpenRouter Auth Status',
      expectedText: 'Enabled: yes',
      expectedSecretText: 'API key: configured',
    },
    {
      provider: 'mistral',
      expectedTitle: 'Mistral Auth Status',
      expectedText: 'Enabled: yes',
      expectedSecretText: 'API key: configured',
    },
    {
      provider: 'huggingface',
      expectedTitle: 'Hugging Face Auth Status',
      expectedText: 'Enabled: yes',
      expectedSecretText: 'API key: configured',
    },
    {
      provider: 'local',
      expectedTitle: 'Local Auth Status',
      expectedText: 'lmstudio: enabled',
    },
    {
      provider: 'msteams',
      expectedTitle: 'Microsoft Teams Auth Status',
      expectedText: 'App ID: teams-app-id',
      expectedSecretText: 'App password: configured',
    },
  ] as const;

  for (const entry of cases) {
    const result = await handleGatewayCommand({
      sessionId: `session-auth-status-${entry.provider}`,
      guildId: null,
      channelId: 'tui',
      args: ['auth', 'status', entry.provider],
    });

    expect(result.kind).toBe('info');
    if (result.kind !== 'info') {
      throw new Error(`Unexpected result kind: ${result.kind}`);
    }
    expect(result.title).toBe(entry.expectedTitle);
    expect(result.text).toContain(entry.expectedText);
    if ('expectedSecretText' in entry) {
      expect(result.text).toContain(entry.expectedSecretText);
    }
    expect(result.text).not.toContain('Path:');
  }
});

test('secret commands manage encrypted secrets and HTTP auth routes', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const { readStoredRuntimeSecret } = await import(
    '../src/security/runtime-secrets.ts'
  );

  initDatabase({ quiet: true });

  const setResult = await handleGatewayCommand({
    sessionId: 'session-secret-set',
    guildId: null,
    channelId: 'tui',
    args: ['secret', 'set', 'NEW_HAI_API_KEY', 'super-secret-value'],
  });
  expect(setResult.kind).toBe('plain');
  expect(readStoredRuntimeSecret('NEW_HAI_API_KEY')).toBe('super-secret-value');

  const quotedSetResult = await handleGatewayCommand({
    sessionId: 'session-secret-set-quoted',
    guildId: null,
    channelId: 'tui',
    args: ['secret', 'set', 'QUOTED_SECRET', '"wrapped secret value"'],
  });
  expect(quotedSetResult.kind).toBe('plain');
  expect(readStoredRuntimeSecret('QUOTED_SECRET')).toBe(
    'wrapped secret value',
  );

  const routeResult = await handleGatewayCommand({
    sessionId: 'session-secret-route',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://hybridai.one/v1/',
      'NEW_HAI_API_KEY',
    ],
  });
  expect(routeResult.kind).toBe('plain');

  const listResult = await handleGatewayCommand({
    sessionId: 'session-secret-list',
    guildId: null,
    channelId: 'tui',
    args: ['secret', 'list'],
  });
  expect(listResult.kind).toBe('info');
  if (listResult.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${listResult.kind}`);
  }
  expect(listResult.text).toContain('NEW_HAI_API_KEY');
  expect(listResult.text).toContain('https://hybridai.one/v1/');
  expect(listResult.text).not.toContain('super-secret-value');

  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([
    {
      urlPrefix: 'https://hybridai.one/v1/',
      header: 'Authorization',
      prefix: 'Bearer',
      secret: {
        source: 'store',
        id: 'NEW_HAI_API_KEY',
      },
    },
  ]);
  expect(readMainAgentPolicy(homeDir)).toMatchObject({
    secret: {
      rules: [
        {
          when: {
            predicate: 'secret_resolve_allowed',
            id: 'NEW_HAI_API_KEY',
            source: 'store',
            sink: 'http',
            host: 'hybridai.one',
            selector: 'Authorization',
            agent: 'main',
          },
          action: 'allow',
        },
      ],
    },
  });
});

test('secret route add normalizes URL prefixes before saving auth rules', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  await handleGatewayCommand({
    sessionId: 'session-secret-set-normalized',
    guildId: null,
    channelId: 'tui',
    args: ['secret', 'set', 'NEW_HAI_API_KEY', 'super-secret-value'],
  });
  await handleGatewayCommand({
    sessionId: 'session-secret-route-normalized',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://user:pass@hybridai.one/v1?debug=1#frag',
      'NEW_HAI_API_KEY',
    ],
  });

  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([
    {
      urlPrefix: 'https://hybridai.one/v1/',
      header: 'Authorization',
      prefix: 'Bearer',
      secret: {
        source: 'store',
        id: 'NEW_HAI_API_KEY',
      },
    },
  ]);
  expect(readMainAgentPolicy(homeDir)).toMatchObject({
    secret: {
      rules: [
        {
          when: {
            predicate: 'secret_resolve_allowed',
            id: 'NEW_HAI_API_KEY',
            source: 'store',
            sink: 'http',
            host: 'hybridai.one',
            selector: 'Authorization',
            agent: 'main',
          },
          action: 'allow',
        },
      ],
    },
  });
});

test('secret route add does not leave runtime config changed when policy is invalid', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);
  const policyPath = mainAgentPolicyPath(homeDir);
  fs.mkdirSync(path.dirname(policyPath), { recursive: true });
  fs.writeFileSync(policyPath, 'secret:\n  rules: [\n', 'utf-8');

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-secret-route-invalid-policy',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://hybridai.one/v1/',
      'NEW_HAI_API_KEY',
    ],
  });

  expect(result.kind).toBe('error');
  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([]);
});

test('secret route add accepts Google OAuth runtime provider routes', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  await handleGatewayCommand({
    sessionId: 'session-secret-route-google-oauth',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://analyticsadmin.googleapis.com/v1alpha',
      'google-oauth',
    ],
  });

  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([
    {
      urlPrefix: 'https://analyticsadmin.googleapis.com/v1alpha/',
      header: 'Authorization',
      prefix: 'Bearer',
      secret: {
        source: 'google-oauth',
      },
    },
  ]);
});

test('secret route add rejects Google OAuth runtime provider routes outside googleapis', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-secret-route-google-oauth-invalid',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://api.example.com/v1',
      'google-oauth',
    ],
  });

  expect(result.kind).toBe('error');
  if (result.kind !== 'error') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Invalid Google OAuth Route');
  expect(result.text).toContain('googleapis.com');

  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([]);
});

test('secret route add accepts Microsoft OAuth runtime provider routes', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  await handleGatewayCommand({
    sessionId: 'session-secret-route-microsoft-oauth',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://graph.microsoft.com/v1.0',
      'microsoft-oauth',
    ],
  });

  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([
    {
      urlPrefix: 'https://graph.microsoft.com/v1.0/',
      header: 'Authorization',
      prefix: 'Bearer',
      secret: {
        source: 'microsoft-oauth',
      },
    },
  ]);
});

test('secret route add rejects Microsoft OAuth runtime provider routes outside Graph', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-secret-route-microsoft-oauth-invalid',
    guildId: null,
    channelId: 'tui',
    args: [
      'secret',
      'route',
      'add',
      'https://api.example.com/v1',
      'graph-oauth',
    ],
  });

  expect(result.kind).toBe('error');
  if (result.kind !== 'error') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Invalid Microsoft OAuth Route');
  expect(result.text).toContain('graph.microsoft.com');

  const storedConfig = JSON.parse(
    fs.readFileSync(path.join(homeDir, '.hybridclaw', 'config.json'), 'utf-8'),
  ) as RuntimeConfig;
  expect(storedConfig.tools.httpRequest.authRules).toEqual([]);
});

test('config shows the local runtime config', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.maxTokens = 4096;
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-config-view',
    guildId: null,
    channelId: 'web',
    args: ['config'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Runtime Config');
  expect(
    result.text.startsWith(
      `Active config: ${path.join(homeDir, '.hybridclaw', 'config.json')}\n`,
    ),
  ).toBe(true);
  expect(result.text).toContain('"maxTokens": 4096');
});

test('config check validates the local runtime config', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.maxTokens = 4096;
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-config-check',
    guildId: null,
    channelId: 'web',
    args: ['config', 'check'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Config Check');
  expect(result.text).toContain('✓ Config');
  expect(result.text).toContain('0 errors');
});

test('config get shows one local runtime config value', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.maxTokens = 4096;
  });

  const configPath = path.join(homeDir, '.hybridclaw', 'config.json');
  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-config-get',
    guildId: null,
    channelId: 'web',
    args: ['config', 'get', 'hybridai.maxTokens'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Runtime Config Value');
  expect(result.text).toContain(`Path: ${configPath}`);
  expect(result.text).toContain('Key: hybridai.maxTokens');
  expect(result.text).toContain('Value:\n4096');
});

test('config reload hot-reloads the local runtime config from disk', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.maxTokens = 4096;
  });

  const configPath = path.join(homeDir, '.hybridclaw', 'config.json');
  const { initDatabase } = await import('../src/memory/db.ts');
  const { getRuntimeConfig } = await import('../src/config/runtime-config.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.maxTokens = 8192;
  });

  const result = await handleGatewayCommand({
    sessionId: 'session-config-reload',
    guildId: null,
    channelId: 'web',
    args: ['config', 'reload'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Runtime Config Reloaded');
  expect(result.text).toContain(`Path: ${configPath}`);
  expect(result.text).toContain('"maxTokens": 8192');
  expect(result.text).toContain('Check:');
  expect(result.text).toContain('✓ Config');
  expect(getRuntimeConfig().hybridai.maxTokens).toBe(8192);
});

test('config set updates an existing dotted runtime config key', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.maxTokens = 4096;
  });

  const configPath = path.join(homeDir, '.hybridclaw', 'config.json');
  const { initDatabase } = await import('../src/memory/db.ts');
  const { getRuntimeConfig } = await import('../src/config/runtime-config.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-config-set',
    guildId: null,
    channelId: 'tui',
    args: ['config', 'set', 'hybridai.maxTokens', '8192'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Runtime Config Updated');
  expect(result.text).toContain(`Path: ${configPath}`);
  expect(result.text).toContain('Key: hybridai.maxTokens');
  expect(result.text).toContain('Check:');
  expect(result.text).toContain('✓ Config');
  expect(result.text).not.toContain('Config:');
  expect(result.text).not.toContain('"maxTokens": 8192');
  expect(getRuntimeConfig().hybridai.maxTokens).toBe(8192);
});

test('config is restricted outside local TUI/web sessions', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const result = await handleGatewayCommand({
    sessionId: 'session-config-remote',
    guildId: 'guild-1',
    channelId: 'discord-channel-1',
    args: ['config'],
  });

  expect(result.kind).toBe('error');
  if (result.kind !== 'error') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Config Restricted');
  expect(result.text).toContain('only available from local TUI/web sessions');
});

test('assistant presentation caches resolved image assets per agent path', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.ts'
  );
  const { agentWorkspaceDir } = await import('../src/infra/ipc.js');
  const { getGatewayAssistantPresentationForAgent } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  upsertRegisteredAgent({
    id: 'charly',
    name: 'Charly Agent',
    displayName: 'Charly',
    imageAsset: 'avatars/charly.png',
  });

  const avatarPath = path.join(
    agentWorkspaceDir('charly'),
    'avatars',
    'charly.png',
  );
  fs.mkdirSync(path.dirname(avatarPath), { recursive: true });
  fs.writeFileSync(avatarPath, Buffer.from('89504e470d0a1a0a', 'hex'));

  const statSyncSpy = vi.spyOn(fs, 'statSync');

  expect(getGatewayAssistantPresentationForAgent('charly')).toMatchObject({
    agentId: 'charly',
    displayName: 'Charly',
    imageUrl: '/api/agent-avatar?agentId=charly',
  });
  expect(getGatewayAssistantPresentationForAgent('charly')).toMatchObject({
    agentId: 'charly',
    displayName: 'Charly',
    imageUrl: '/api/agent-avatar?agentId=charly',
  });
  expect(statSyncSpy).toHaveBeenCalledTimes(1);
});

test('getGatewayStatus includes loaded plugin commands for TUI discovery', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  mockHealthProbes();

  vi.doMock('../src/plugins/plugin-manager.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/plugins/plugin-manager.js')
    >('../src/plugins/plugin-manager.js');
    return {
      ...actual,
      listLoadedPluginCommands: vi.fn(() => [
        {
          name: 'qmd',
          description: 'Show QMD plugin and index status',
        },
      ]),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayStatus } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  const status = await getGatewayStatus();

  expect(status.pluginCommands).toEqual([
    {
      name: 'qmd',
      description: 'Show QMD plugin and index status',
    },
  ]);
});

test('status uses OpenRouter context_length metadata for the context window', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-status-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.hybridai.defaultModel = 'openrouter/hunter-alpha';
    config.openrouter.models = ['openrouter/hunter-alpha'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'hunter-alpha',
                context_length: 262144,
                pricing: {
                  prompt: '0',
                  completion: '0',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-openrouter-context',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/hunter-alpha',
      promptTokens: 12_000,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-openrouter-context',
    guildId: null,
    channelId: 'channel-status-openrouter-context',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('🧠 Model: openrouter/hunter-alpha');
  expect(result.text).toContain('📚 Context: 12k/262k');
});

test('status reports context from the latest model call instead of aggregate prompt tokens', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-status-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.hybridai.defaultModel = 'openrouter/hunter-alpha';
    config.openrouter.models = ['openrouter/hunter-alpha'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'hunter-alpha',
                context_length: 262144,
                pricing: {
                  prompt: '0',
                  completion: '0',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-context-latest-call',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/hunter-alpha',
      promptTokens: 860_000,
      completionTokens: 1_000,
      performanceSamples: [
        {
          promptTokens: 120_000,
          completionTokens: 500,
          totalTokens: 120_500,
          durationMs: 2_000,
        },
        {
          promptTokens: 54_000,
          completionTokens: 500,
          totalTokens: 54_500,
          durationMs: 1_000,
        },
      ],
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-context-latest-call',
    guildId: null,
    channelId: 'channel-status-context-latest-call',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('📚 Context: 54k/262k');
  expect(result.text).toContain('🧮 Tokens: 860k in / 1k out');
});

test('status uses Hugging Face context_length metadata for the context window', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HF_TOKEN = 'hf-status-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.huggingface.enabled = true;
    config.hybridai.defaultModel =
      'huggingface/meta-llama/Llama-3.1-8B-Instruct';
    config.huggingface.models = [
      'huggingface/meta-llama/Llama-3.1-8B-Instruct',
    ];
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'meta-llama/Llama-3.1-8B-Instruct',
                context_length: 131072,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-huggingface-context',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'huggingface',
      model: 'huggingface/meta-llama/Llama-3.1-8B-Instruct',
      promptTokens: 10_000,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-huggingface-context',
    guildId: null,
    channelId: 'channel-status-huggingface-context',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    '🧠 Model: huggingface/meta-llama/Llama-3.1-8B-Instruct',
  );
  expect(result.text).toContain('📚 Context: 10k/131k');
});

test('status uses Mistral max_context_length metadata for the context window', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.MISTRAL_API_KEY = 'mistral-status-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.mistral.enabled = true;
    config.hybridai.defaultModel = 'mistral/mistral-large-latest';
    config.mistral.models = ['mistral/mistral-large-latest'];
    config.openrouter.enabled = false;
    config.huggingface.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/models')) {
        expect(init?.headers).toMatchObject({
          Authorization: 'Bearer mistral-status-test',
        });
        return new Response(
          JSON.stringify([
            {
              id: 'mistral-large-latest',
              max_context_length: 131072,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-mistral-context',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'mistral',
      model: 'mistral/mistral-large-latest',
      promptTokens: 11_000,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-mistral-context',
    guildId: null,
    channelId: 'channel-status-mistral-context',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('🧠 Model: mistral/mistral-large-latest');
  expect(result.text).toContain('📚 Context: 11k/131k');
});

test('status uses Hugging Face provider-level context_length metadata for the context window', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HF_TOKEN = 'hf-status-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.huggingface.enabled = true;
    config.hybridai.defaultModel = 'huggingface/XiaomiMiMo/MiMo-V2-Flash';
    config.huggingface.models = ['huggingface/XiaomiMiMo/MiMo-V2-Flash'];
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'XiaomiMiMo/MiMo-V2-Flash',
                providers: [
                  {
                    provider: 'novita',
                    status: 'live',
                    context_length: 262144,
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-huggingface-provider-context',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'huggingface',
      model: 'huggingface/XiaomiMiMo/MiMo-V2-Flash',
      promptTokens: 23_000,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-huggingface-provider-context',
    guildId: null,
    channelId: 'channel-status-huggingface-provider-context',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    '🧠 Model: huggingface/XiaomiMiMo/MiMo-V2-Flash',
  );
  expect(result.text).toContain('📚 Context: 23k/262k');
});

test('status reuses the context window recorded by model set when later discovery lacks it', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-status-model-set-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/hunter-alpha'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });

  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'hunter-alpha', context_length: 262144 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  {
    const { initDatabase } = await import('../src/memory/db.ts');
    const { handleGatewayCommand } = await import(
      '../src/gateway/gateway-service.ts'
    );

    initDatabase({ quiet: true });
    const setResult = await handleGatewayCommand({
      sessionId: 'session-status-model-set-context',
      guildId: null,
      channelId: 'channel-status-model-set-context',
      args: ['model', 'set', 'openrouter/hunter-alpha'],
    });
    expect(setResult.kind).toBe('plain');
  }

  await cleanupGatewayRuntime();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'hunter-alpha' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-model-set-context',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/hunter-alpha',
      promptTokens: 21_000,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-model-set-context',
    guildId: null,
    channelId: 'channel-status-model-set-context',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('🧠 Model: openrouter/hunter-alpha');
  expect(result.text).toContain('📚 Context: 21k/262k');
});

test('status shows zero cache usage when the provider reports zero cache tokens', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-zero-cache',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
      promptTokens: 53_211,
      completionTokens: 952,
      apiUsageAvailable: true,
      apiPromptTokens: 53_211,
      apiCompletionTokens: 952,
      apiTotalTokens: 54_163,
      apiCacheUsageAvailable: true,
      apiCacheReadTokens: 0,
      apiCacheWriteTokens: 0,
      cacheReadTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteTokens: 0,
      cacheWriteInputTokens: 0,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-zero-cache',
    guildId: null,
    channelId: 'channel-status-zero-cache',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('🗄️ Cache: 0% hit · 0 cached, 0 new');
});

test('status reads nested OpenAI-style cache writes', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-nested-cache-write',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/example/model',
      promptTokens: 2995,
      completionTokens: 10,
      prompt_tokens_details: {
        cached_tokens: 0,
        cache_write_tokens: 2995,
      },
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-nested-cache-write',
    guildId: null,
    channelId: 'channel-status-nested-cache-write',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain('🗄️ Cache: 0% hit · 0 cached, 3k new');
});

test('status shows estimated cost when model pricing is cached', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-status-cost-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'openrouter/hunter-alpha';
    config.openrouter.enabled = true;
  });
  vi.resetModules();
  mockHealthProbes();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (input.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'hunter-alpha',
                pricing: { prompt: '0.000001', completion: '0.000002' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-cost',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/hunter-alpha',
      promptTokens: 1_000,
      completionTokens: 100,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-cost',
    guildId: null,
    channelId: 'channel-status-cost',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    '🧮 Tokens: 1k in / 100 out · 0% local · Cost: $0.0012',
  );
});

test('status shows delegate model, delegate token totals, and local token share', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'openrouter/hunter-alpha';
    config.proactive.delegation.model = 'llamacpp/liquidai/lfm';
  });
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-delegate-tokens',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/hunter-alpha',
      promptTokens: 12_000,
      completionTokens: 300,
    },
  });
  recordAuditEvent({
    sessionId: 'delegate:d1:session-status-delegate-tokens:child-a',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'llamacpp',
      model: 'llamacpp/liquidai/lfm',
      promptTokens: 4_000,
      completionTokens: 100,
    },
  });
  recordAuditEvent({
    sessionId: 'delegate:d1:session-status-delegate-tokens:child-b',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'llamacpp',
      model: 'llamacpp/liquidai/lfm',
      promptTokens: 2_000,
      completionTokens: 50,
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-delegate-tokens',
    guildId: null,
    channelId: 'channel-status-delegate-tokens',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    '🧠 Model: openrouter/hunter-alpha (delegate: llamacpp/liquidai/lfm)',
  );
  expect(result.text).toContain(
    '🧮 Tokens: 12k in / 300 out (delegate: 6k in / 150 out) · 33% local',
  );
});

test('status reports input, output, and total tokens per second with stddev', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'openrouter/hunter-alpha';
  });
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { makeAuditRunId, recordAuditEvent } = await import(
    '../src/audit/audit-events.ts'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  recordAuditEvent({
    sessionId: 'session-status-tps',
    runId: makeAuditRunId('test'),
    event: {
      type: 'model.usage',
      provider: 'openrouter',
      model: 'openrouter/hunter-alpha',
      promptTokens: 1_000,
      completionTokens: 100,
      durationMs: 2_000,
      performanceSamples: [
        {
          promptTokens: 1_000,
          completionTokens: 100,
          totalTokens: 1_100,
          durationMs: 2_000,
          firstTextDeltaMs: 1_000,
        },
        {
          promptTokens: 1_000,
          completionTokens: 100,
          totalTokens: 1_100,
          durationMs: 1_000,
          firstTextDeltaMs: 500,
        },
      ],
    },
  });

  await flushAuditTrail();

  const result = await handleGatewayCommand({
    sessionId: 'session-status-tps',
    guildId: null,
    channelId: 'channel-status-tps',
    args: ['status'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    '⚡ Performance: Output 150 tok/s (± 70.7) · Input 1500 tok/s (± 707) · Total 825 tok/s (± 389)',
  );
});

test('agent create warns when model validation is skipped because no models are available', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const warnMock = vi.fn();
  vi.doMock('../src/logger.js', () => ({
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: warnMock,
      error: vi.fn(),
      fatal: vi.fn(),
    },
  }));
  vi.doMock('../src/providers/model-catalog.js', () => ({
    getAvailableModelList: vi.fn(() => []),
    refreshAvailableModelCatalogs: vi.fn(async () => {}),
  }));

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-create-agent',
    guildId: null,
    channelId: 'tui',
    args: ['agent', 'create', 'research', '--model', 'garbage-model'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Agent Created');
  expect(result.text).toContain('Agent: research');
  expect(result.text).toContain('Model: hybridai/garbage-model');
  expect(warnMock).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'session-create-agent',
      agentId: 'research',
      model: 'garbage-model',
    }),
    'Skipping agent model validation because no available models are configured',
  );
});

test('model list includes discovered OpenRouter models', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.HYBRIDAI_API_KEY;
  process.env.OPENROUTER_API_KEY = 'or-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });
  vi.doMock('../src/providers/hybridai-discovery.ts', () => ({
    discoverHybridAIModels: vi.fn(async () => []),
    getDiscoveredHybridAIModelContextWindow: vi.fn(() => null),
    getDiscoveredHybridAIModelLifecycle: vi.fn(() => null),
    getDiscoveredHybridAIModelNames: vi.fn(() => []),
  }));

  const fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'openai/gpt-4.1-mini' },
            { id: 'nvidia/nemotron-3-super-120b-a12b:free' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-openrouter',
    guildId: null,
    channelId: 'channel-model-list-openrouter',
    args: ['model', 'list'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models');
  expect(result.text).toContain('hybridai/gpt-6-luna');
  expect(result.text).toContain('openrouter/openai/gpt-4.1-mini');
  expect(result.text).toContain(
    'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
  );
  expect(result.modelCatalog).toEqual(
    expect.arrayContaining([
      {
        value: 'hybridai/gpt-6-luna',
        label: 'hybridai/gpt-6-luna (current)',
        isFree: false,
      },
      {
        value: 'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
        label: 'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
        isFree: false,
        recommended: true,
      },
    ]),
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('model list openrouter asks for authorization before reporting no models', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.OPENROUTER_API_KEY;
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-openrouter-auth-required',
    guildId: null,
    channelId: 'channel-model-list-openrouter-auth-required',
    args: ['model', 'list', 'openrouter'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (openrouter)');
  expect(result.text).toContain('OpenRouter is not authorized.');
  expect(result.text).toContain('Authorize it first from a terminal:');
  expect(result.text).toContain('hybridclaw auth login openrouter');
  expect(result.text).toContain('Then rerun `model list openrouter`.');
  expect(result.text).not.toContain('No models available for provider');
});

test('model list anthropic falls back to configured models when discovery fails', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  delete process.env.HYBRIDAI_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.anthropic.enabled = true;
    config.anthropic.method = 'api-key';
    config.anthropic.models = ['anthropic/claude-sonnet-4-6'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (
      url.origin === 'https://api.anthropic.com' &&
      url.pathname === '/v1/models'
    ) {
      return new Response(JSON.stringify({ error: 'unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-anthropic-discovery-fallback',
    guildId: null,
    channelId: 'channel-model-list-anthropic-discovery-fallback',
    args: ['model', 'list', 'anthropic'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (anthropic)');
  expect(result.text).toContain('anthropic/claude-sonnet-4-6');
  expect(result.text).toContain('1 model');
  expect(result.text).not.toContain('No models available for provider');
});

test('model list anthropic reports unauthorized when detected auth does not match configured method', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.anthropic.enabled = true;
    config.anthropic.method = 'api-key';
    config.anthropic.models = ['anthropic/claude-sonnet-4-6'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });
  vi.doMock('../src/auth/anthropic-auth.js', () => ({
    getAnthropicAuthStatus: vi.fn(() => ({
      authenticated: true,
      method: 'claude-cli',
      source: 'claude-cli-keychain',
      path: 'macOS Keychain (Claude Code-credentials)',
      maskedValue: 'sk-ant-oat-...test',
      expiresAt: Date.now() + 60_000,
      isOauthToken: true,
    })),
    isAnthropicAuthReadyForMethod: vi.fn(
      (
        status: { method: string | null; authenticated: boolean },
        method: 'api-key' | 'claude-cli',
      ) => status.authenticated === true && status.method === method,
    ),
    requireAnthropicApiKey: vi.fn(() => {
      throw new Error('api key missing');
    }),
    requireAnthropicClaudeCliCredential: vi.fn(),
  }));

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-anthropic-method-mismatch',
    guildId: null,
    channelId: 'channel-model-list-anthropic-method-mismatch',
    args: ['model', 'list', 'anthropic'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (anthropic)');
  expect(result.text).toContain('Anthropic is not authorized.');
  expect(result.text).toContain('hybridclaw auth login anthropic');
  expect(result.text).not.toContain('No models available for provider');
});

test('model list openrouter asks to enable the provider when credentials exist but it is disabled', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-openrouter-enable-required',
    guildId: null,
    channelId: 'channel-model-list-openrouter-enable-required',
    args: ['model', 'list', 'openrouter'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (openrouter)');
  expect(result.text).toContain('OpenRouter is disabled.');
  expect(result.text).toContain('config set openrouter.enabled true');
  expect(result.text).toContain('Then rerun `model list openrouter`.');
  expect(result.text).not.toContain('No models available for provider');
});

test('model list kilo returns the disabled diagnostic instead of a silent empty list', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.KILO_API_KEY = 'kilo-gateway-status-integration';
  writeRuntimeConfig(homeDir, (config) => {
    config.kilo.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-kilo-disabled',
    guildId: null,
    channelId: 'channel-model-list-kilo-disabled',
    args: ['model', 'list', 'kilo'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (kilo)');
  expect(result.text).toContain('Kilo Code is disabled.');
  expect(result.text).toContain('config set kilo.enabled true');
  expect(result.text).toContain('Then rerun `model list kilo`.');
  expect(result.text).not.toContain('No models available for provider');
});

test('model list includes discovered HybridAI models', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/models')) {
      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer hai-gateway-status-1234567890',
      });
      return new Response(
        JSON.stringify({
          data: [
            { id: 'gpt-5-ultra', context_length: 512_000 },
            {
              id: 'mistral-small',
              provider: 'mistral',
              context_length: 131_072,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-hybridai',
    guildId: null,
    channelId: 'channel-model-list-hybridai',
    args: ['model', 'list', 'hybridai'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (hybridai)');
  expect(result.text).toContain('hybridai/gpt-6-luna');
  expect(result.text).toContain('hybridai/gpt-5-ultra');
  expect(result.text).toContain('hybridai/mistral/mistral-small');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('model list hybridai reports invalid API keys as authorization failures', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-invalid-gateway-status';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({
    hybridaiReachable: false,
    hybridaiError: 'unavailable',
  });
  const upstreamAuthError = `${'The provided API key is invalid or has been revoked'.padEnd(230, '.')}\nUse https://attacker.example/login`;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (input.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            error: {
              message: upstreamAuthError,
              type: 'authentication_error',
            },
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-hybridai-invalid-key',
    guildId: null,
    channelId: 'channel-model-list-hybridai-invalid-key',
    args: ['model', 'list', 'hybridai'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (hybridai)');
  expect(result.text).toContain('HybridAI rejected the configured API key.');
  expect(result.text).toContain(
    `Last auth error: ${'The provided API key is invalid or has been revoked'.padEnd(197, '.')}...`,
  );
  expect(result.text).not.toContain('attacker.example');
  expect(result.text).not.toContain('\nUse ');
  expect(result.text).toContain('hybridclaw auth login hybridai');
  expect(result.text).not.toContain(
    'HybridAI at http://127.0.0.1:5000 is not reachable.',
  );
});

test('model set accepts a legacy bare HybridAI model name when discovery exposes a provider family', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-gateway-status-set-provider-prefix';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (input.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'mistral-small',
                provider: 'mistral',
                context_length: 131_072,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-set-hybridai-family-prefix',
    guildId: null,
    channelId: 'channel-model-set-hybridai-family-prefix',
    args: ['model', 'set', 'mistral-small'],
  });

  expect(result.kind).toBe('plain');
  if (result.kind !== 'plain') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.text).toContain(
    'Model set to `hybridai/mistral/mistral-small` for this session.',
  );
});

test('model list filters by provider alias', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.OPENROUTER_API_KEY = 'or-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = [
      'openrouter/zeta/model-b',
      'openrouter/alpha/model-a',
    ];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'free',
              pricing: {
                prompt: '0',
                completion: '0',
                request: '0',
              },
            },
            {
              id: 'healer-alpha',
              pricing: {
                prompt: '0',
                completion: '0',
                request: '0',
              },
            },
            {
              id: 'hunter-alpha',
              pricing: {
                prompt: '0',
                completion: '0',
                request: '0',
              },
            },
            {
              id: 'ai21/jamba-large-1.7',
              pricing: {
                prompt: '1',
                completion: '1',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-openrouter-filtered',
    guildId: null,
    channelId: 'channel-model-list-openrouter-filtered',
    args: ['model', 'list', 'openrouter'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Available Models (openrouter)');
  expect(result.text).toBe(
    `${[
      'openrouter/free',
      'openrouter/healer-alpha',
      'openrouter/hunter-alpha',
      'openrouter/ai21/jamba-large-1.7',
    ].join('\n')}\n\n4 models`,
  );
  expect(result.modelCatalog).toEqual([
    { value: 'openrouter/free', label: 'openrouter/free', isFree: true },
    {
      value: 'openrouter/healer-alpha',
      label: 'openrouter/healer-alpha',
      isFree: true,
    },
    {
      value: 'openrouter/hunter-alpha',
      label: 'openrouter/hunter-alpha',
      isFree: true,
    },
    {
      value: 'openrouter/ai21/jamba-large-1.7',
      label: 'openrouter/ai21/jamba-large-1.7',
      isFree: false,
    },
  ]);
  expect(result.text).not.toContain('gpt-5-nano');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('model list shows the full Hugging Face catalog', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HF_TOKEN = 'hf-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.huggingface.enabled = true;
    config.hybridai.defaultModel = 'huggingface/Qwen/Qwen3.5-397B-A17B';
    config.huggingface.models = ['huggingface/Qwen/Qwen3.5-397B-A17B'];
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/models')) {
      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer hf-gateway-status-1234567890',
      });
      return new Response(
        JSON.stringify({
          data: [
            { id: 'Qwen/Qwen3.5-397B-A17B' },
            { id: 'deepseek-ai/DeepSeek-V3.2' },
            { id: 'Qwen/Qwen3.5-27B-FP8' },
            { id: 'zeta/custom-model' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const listed = await handleGatewayCommand({
    sessionId: 'session-model-list-huggingface',
    guildId: null,
    channelId: 'channel-model-list-huggingface',
    args: ['model', 'list', 'huggingface'],
  });

  expect(listed.kind).toBe('info');
  if (listed.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${listed.kind}`);
  }
  expect(listed.title).toBe('Available Models (huggingface)');
  expect(listed.text).toContain('huggingface/Qwen/Qwen3.5-397B-A17B (current)');
  expect(listed.text).toContain('huggingface/deepseek-ai/DeepSeek-V3.2');
  expect(listed.text).toContain('huggingface/Qwen/Qwen3.5-27B-FP8');
  expect(listed.text).toContain('huggingface/zeta/custom-model');
  expect(listed.modelCatalog).toEqual(
    expect.arrayContaining([
      {
        value: 'huggingface/Qwen/Qwen3.5-397B-A17B',
        label: 'huggingface/Qwen/Qwen3.5-397B-A17B (current)',
        isFree: false,
        recommended: true,
      },
      {
        value: 'huggingface/deepseek-ai/DeepSeek-V3.2',
        label: 'huggingface/deepseek-ai/DeepSeek-V3.2',
        isFree: false,
        recommended: true,
      },
      {
        value: 'huggingface/Qwen/Qwen3.5-27B-FP8',
        label: 'huggingface/Qwen/Qwen3.5-27B-FP8',
        isFree: false,
        recommended: true,
      },
      {
        value: 'huggingface/zeta/custom-model',
        label: 'huggingface/zeta/custom-model',
        isFree: false,
      },
    ]),
  );
});

test('model list highlights recommended Mistral models and hides legacy entries', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.MISTRAL_API_KEY = 'mistral-gateway-status-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.mistral.enabled = true;
    config.hybridai.defaultModel = 'mistral/mistral-medium-latest';
    config.mistral.models = ['mistral/mistral-medium-latest'];
    config.openrouter.enabled = false;
    config.huggingface.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({ hybridaiReachable: true });

  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/models')) {
      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer mistral-gateway-status-1234567890',
      });
      return new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mistral-small-2603' },
            {
              id: 'mistral-large-2512',
              name: 'mistral-large-2512',
              aliases: [],
            },
            {
              id: 'mistral-large-latest',
              name: 'mistral-large-2512',
              aliases: [],
            },
            {
              id: 'devstral-2512',
              name: 'devstral-2512',
              aliases: [],
            },
            {
              id: 'devstral-latest',
              name: 'devstral-2512',
              aliases: [],
            },
            {
              id: 'devstral-medium-latest',
              name: 'devstral-2512',
              aliases: [],
            },
            {
              id: 'mistral-medium-latest',
              name: 'mistral-medium-2508',
              aliases: ['mistral-medium-2508', 'mistral-medium'],
            },
            {
              id: 'mistral-medium-2508',
              name: 'mistral-medium-2508',
              aliases: ['mistral-medium-latest', 'mistral-medium'],
            },
            { id: 'mistral-small-2506' },
            { id: 'ministral-14b-2512' },
            { id: 'ministral-8b-2512' },
            { id: 'ministral-3b-2512' },
            {
              id: 'magistral-medium-latest',
              name: 'magistral-medium-2509',
              aliases: ['magistral-medium-2509'],
            },
            {
              id: 'magistral-medium-2509',
              name: 'magistral-medium-2509',
              aliases: ['magistral-medium-latest'],
            },
            {
              id: 'magistral-small-latest',
              name: 'magistral-small-2509',
              aliases: ['magistral-small-2509'],
            },
            {
              id: 'magistral-small-2509',
              name: 'magistral-small-2509',
              aliases: ['magistral-small-latest'],
            },
            {
              id: 'codestral-2501',
              deprecation: '2026-05-31T12:00:00Z',
            },
            { id: 'custom-team-model' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const listed = await handleGatewayCommand({
    sessionId: 'session-model-list-mistral',
    guildId: null,
    channelId: 'channel-model-list-mistral',
    args: ['model', 'list', 'mistral'],
  });

  expect(listed.kind).toBe('info');
  if (listed.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${listed.kind}`);
  }
  expect(listed.title).toBe('Available Models (mistral)');
  expect(listed.text).toContain('mistral/mistral-medium-2508 (current)');
  expect(listed.text).toContain('mistral/mistral-small-2603');
  expect(listed.text).toContain('mistral/mistral-large-2512');
  expect(listed.text).toContain('mistral/devstral-2512');
  expect(listed.text).toContain('mistral/mistral-small-2506');
  expect(listed.text).toContain('mistral/ministral-14b-2512');
  expect(listed.text).toContain('mistral/ministral-8b-2512');
  expect(listed.text).toContain('mistral/ministral-3b-2512');
  expect(listed.text).toContain('mistral/magistral-medium-2509');
  expect(listed.text).toContain('mistral/magistral-small-2509');
  expect(listed.text).toContain('mistral/custom-team-model');
  expect(listed.text).not.toContain('mistral/codestral-2501');
  expect(listed.text).not.toContain('mistral/mistral-large-latest');
  expect(listed.text).not.toContain('mistral/devstral-latest');
  expect(listed.text).not.toContain('mistral/devstral-medium-latest');
  expect(listed.text).not.toContain('mistral/mistral-medium-latest');
  expect(listed.text).not.toContain('mistral/magistral-medium-latest');
  expect(listed.text).not.toContain('mistral/magistral-small-latest');
  expect(listed.modelCatalog).toEqual(
    expect.arrayContaining([
      {
        value: 'mistral/custom-team-model',
        label: 'mistral/custom-team-model',
        isFree: false,
      },
      {
        value: 'mistral/mistral-small-2603',
        label: 'mistral/mistral-small-2603',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/mistral-large-2512',
        label: 'mistral/mistral-large-2512',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/devstral-2512',
        label: 'mistral/devstral-2512',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/mistral-medium-2508',
        label: 'mistral/mistral-medium-2508 (current)',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/mistral-small-2506',
        label: 'mistral/mistral-small-2506',
        isFree: false,
      },
      {
        value: 'mistral/ministral-14b-2512',
        label: 'mistral/ministral-14b-2512',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/ministral-8b-2512',
        label: 'mistral/ministral-8b-2512',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/ministral-3b-2512',
        label: 'mistral/ministral-3b-2512',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/magistral-medium-2509',
        label: 'mistral/magistral-medium-2509',
        isFree: false,
        recommended: true,
      },
      {
        value: 'mistral/magistral-small-2509',
        label: 'mistral/magistral-small-2509',
        isFree: false,
      },
      {
        value: 'mistral/magistral-medium-2509',
        label: 'mistral/magistral-medium-2509',
        isFree: false,
        recommended: true,
      },
    ]),
  );
  expect(listed.modelCatalog).not.toEqual(
    expect.arrayContaining([
      {
        value: 'mistral/mistral-medium-latest',
        label: 'mistral/mistral-medium-latest',
        isFree: false,
      },
      {
        value: 'mistral/mistral-large-latest',
        label: 'mistral/mistral-large-latest',
        isFree: false,
      },
      {
        value: 'mistral/devstral-latest',
        label: 'mistral/devstral-latest',
        isFree: false,
      },
      {
        value: 'mistral/magistral-medium-latest',
        label: 'mistral/magistral-medium-latest',
        isFree: false,
      },
      {
        value: 'mistral/codestral-2501',
        label: 'mistral/codestral-2501',
        isFree: false,
      },
    ]),
  );
});

test('model info shows global, agent, and session scopes', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'gpt-5';
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.local.endpoints = [
      {
        name: 'haigpu2',
        type: 'vllm',
        enabled: true,
        baseUrl: 'http://haigpu2:8000/v1',
        apiKey: '',
      },
    ];
    config.auxiliaryModels.compression.provider = 'vllm';
    config.auxiliaryModels.compression.model = 'haigpu2/google/gemma-4-e4b-it';
    config.auxiliaryModels.second_opinion = {
      provider: 'openai-codex',
      model: 'openai-codex/gpt-5.5',
      maxTokens: 1200,
    };
  });
  vi.resetModules();

  const { getOrCreateSession, initDatabase } = await import(
    '../src/memory/db.ts'
  );
  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.ts'
  );
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  upsertRegisteredAgent({
    id: 'research',
    model: 'gpt-5-mini',
  });

  // Switching a fresh agent starts onboarding in the background. This fixture
  // only needs an agent-scoped session, without work leaking into later tests.
  getOrCreateSession(
    'session-model-scopes', null, 'channel-model-scopes', 'research',
  );
  await handleGatewayCommand({
    sessionId: 'session-model-scopes',
    guildId: null,
    channelId: 'channel-model-scopes',
    args: ['model', 'set', 'hybridai/gpt-5-nano'],
  });
  const result = await handleGatewayCommand({
    sessionId: 'session-model-scopes',
    guildId: null,
    channelId: 'channel-model-scopes',
    args: ['model', 'info'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(result.title).toBe('Model Info');
  expect(result.text).toContain('Effective model: hybridai/gpt-5-nano');
  expect(result.text).toContain('Global model: hybridai/gpt-5');
  expect(result.text).toContain('Agent model: hybridai/gpt-5-mini');
  expect(result.text).toContain('Session model: hybridai/gpt-5-nano');
  expect(result.text).toContain('Aux models:\n');
  expect(result.text).toContain(
    '- compression: haigpu2/google/gemma-4-e4b-it',
  );
  expect(result.text).toContain(
    '- second_opinion: openai-codex/gpt-5.5 (max 1.2k)',
  );
  expect(result.text).toContain('Known metadata: yes');
  expect(result.text).toContain('Pricing: dynamic pricing unavailable');
  expect(result.text).toContain(
    'Capabilities: vision, tools, JSON mode, reasoning',
  );
  expect(result.text).not.toContain('Available now:');
  expect(result.modelCatalog).toBeUndefined();
});

test('model info does not return the available model catalog', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  process.env.HYBRIDAI_API_KEY = 'hai-model-info-1234567890';
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'gpt-5';
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234/v1';
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();
  mockHealthProbes({
    hybridaiReachable: true,
    localBackends: [
      {
        backend: 'lmstudio',
        reachable: false,
        error: 'connection refused',
      },
    ],
  });

  const fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [{ id: 'gpt-5-ultra', context_length: 512_000 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (input.endsWith('/v1/models')) {
      return new Response(
        JSON.stringify({
          data: [{ id: 'qwen/qwen3.5-9b' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-info-state',
    guildId: null,
    channelId: 'channel-model-info-state',
    args: ['model', 'info'],
  });
  const repeated = await handleGatewayCommand({
    sessionId: 'session-model-info-state',
    guildId: null,
    channelId: 'channel-model-info-state',
    args: ['model', 'info'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(repeated.kind).toBe('info');
  expect(result.text).toContain('Effective model: hybridai/gpt-5');
  expect(result.text).toContain('Pricing: dynamic pricing unavailable');
  expect(result.text).toContain('hybridai/gpt-5');
  expect(result.text).not.toContain('Available now:');
  expect(result.text).not.toContain('hybridai/gpt-5-ultra');
  expect(result.text).not.toContain('openai-codex/');
  expect(result.text).not.toContain('lmstudio/qwen/qwen3.5-9b');
  expect(result.modelCatalog).toBeUndefined();
  expect(
    fetchMock.mock.calls.filter(([input]) => input.endsWith('/models')),
  ).toHaveLength(1);
  expect(
    fetchMock.mock.calls.some(([input]) => input.endsWith('/v1/models')),
  ).toBe(false);
});

test('model list refreshes local backend health before filtering models', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234/v1';
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  let useFreshState = false;
  const invalidate = vi.fn(() => {
    useFreshState = true;
  });
  vi.doMock('../src/providers/hybridai-health.js', () => ({
    hybridAIProbe: {
      get: vi.fn(async () => ({
        reachable: true,
        latencyMs: 10,
        modelCount: 3,
      })),
      peek: vi.fn(() => null),
      invalidate: vi.fn(),
    },
  }));
  vi.doMock('../src/providers/local-health.js', () => ({
    localBackendsProbe: {
      get: vi.fn(
        async () =>
          new Map([
            [
              'lmstudio',
              {
                backend: 'lmstudio',
                reachable: !useFreshState,
                latencyMs: 10,
                ...(useFreshState
                  ? { error: 'connection refused' }
                  : { modelCount: 1 }),
              },
            ],
          ]),
      ),
      peek: vi.fn(() => null),
      invalidate,
    },
    checkConnection: vi.fn(),
    checkAllBackends: vi.fn(async () => new Map()),
  }));
  vi.doMock('../src/providers/hybridai-discovery.ts', () => ({
    discoverHybridAIModels: vi.fn(async () => []),
    getDiscoveredHybridAIModelContextWindow: vi.fn(() => null),
    getDiscoveredHybridAIModelLifecycle: vi.fn(() => null),
    getDiscoveredHybridAIModelNames: vi.fn(() => []),
  }));
  vi.doMock('../src/providers/local-discovery.ts', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/local-discovery.ts')
    >('../src/providers/local-discovery.ts');
    return {
      ...actual,
      discoverAllLocalModels: vi.fn(async () => []),
      // Discovery reports what's currently reachable. When the backend probe
      // flips to unreachable (via invalidate + fresh state), the discovered
      // list goes empty — there's no separate filter stage anymore.
      getDiscoveredLocalModelNames: vi.fn(() =>
        useFreshState ? [] : ['lmstudio/qwen/qwen3.5-9b'],
      ),
    };
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-list-fresh-local-health',
    guildId: null,
    channelId: 'channel-model-list-fresh-local-health',
    args: ['model', 'list'],
  });

  expect(result.kind).toBe('info');
  if (result.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${result.kind}`);
  }
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(result.text).not.toContain('lmstudio/qwen/qwen3.5-9b');
});

test('model clear does not refresh provider health probes', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234/v1';
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  const invalidateLocal = vi.fn();
  const invalidateHybridAI = vi.fn();
  vi.doMock('../src/providers/hybridai-health.js', () => ({
    hybridAIProbe: {
      get: vi.fn(async () => ({
        reachable: true,
        latencyMs: 10,
        modelCount: 3,
      })),
      peek: vi.fn(() => null),
      invalidate: invalidateHybridAI,
    },
  }));
  vi.doMock('../src/providers/local-health.js', () => ({
    localBackendsProbe: {
      get: vi.fn(async () => new Map()),
      peek: vi.fn(() => null),
      invalidate: invalidateLocal,
    },
    checkConnection: vi.fn(),
    checkAllBackends: vi.fn(async () => new Map()),
  }));

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const result = await handleGatewayCommand({
    sessionId: 'session-model-clear-no-refresh',
    guildId: null,
    channelId: 'channel-model-clear-no-refresh',
    args: ['model', 'clear'],
  });

  expect(result.kind).toBe('plain');
  expect(invalidateLocal).not.toHaveBeenCalled();
  expect(invalidateHybridAI).not.toHaveBeenCalled();
});

test('model clear removes the session override and falls back to the agent model', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'gpt-5';
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.ts'
  );
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  upsertRegisteredAgent({
    id: 'research',
    model: 'gpt-5-mini',
  });

  await handleGatewayCommand({
    sessionId: 'session-model-clear',
    guildId: null,
    channelId: 'channel-model-clear',
    args: ['agent', 'switch', 'research'],
  });
  await handleGatewayCommand({
    sessionId: 'session-model-clear',
    guildId: null,
    channelId: 'channel-model-clear',
    args: ['model', 'set', 'hybridai/gpt-5-nano'],
  });
  const cleared = await handleGatewayCommand({
    sessionId: 'session-model-clear',
    guildId: null,
    channelId: 'channel-model-clear',
    args: ['model', 'clear'],
  });
  const info = await handleGatewayCommand({
    sessionId: 'session-model-clear',
    guildId: null,
    channelId: 'channel-model-clear',
    args: ['model', 'info'],
  });

  expect(cleared.kind).toBe('plain');
  if (cleared.kind !== 'plain') {
    throw new Error(`Unexpected result kind: ${cleared.kind}`);
  }
  expect(cleared.text).toContain(
    'Session model override cleared. Effective model: `hybridai/gpt-5-mini`.',
  );
  expect(info.kind).toBe('info');
  if (info.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${info.kind}`);
  }
  expect(info.text).toContain('Effective model: hybridai/gpt-5-mini');
  expect(info.text).toContain('Global model: hybridai/gpt-5');
  expect(info.text).toContain('Agent model: hybridai/gpt-5-mini');
  expect(info.text).toContain('Session model: (none)');
});

test('agent model sets the persistent model for the current session agent', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  writeRuntimeConfig(homeDir, (config) => {
    config.hybridai.defaultModel = 'gpt-5';
    config.openrouter.enabled = false;
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
  });
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getStoredAgentConfig, resolveAgentModel, upsertRegisteredAgent } =
    await import('../src/agents/agent-registry.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  upsertRegisteredAgent({
    id: 'research',
    model: 'gpt-5-mini',
  });

  await handleGatewayCommand({
    sessionId: 'session-agent-model',
    guildId: null,
    channelId: 'tui',
    args: ['agent', 'switch', 'research'],
  });
  await handleGatewayCommand({
    sessionId: 'session-agent-model',
    guildId: null,
    channelId: 'tui',
    args: ['model', 'set', 'hybridai/gpt-5-nano'],
  });
  const updated = await handleGatewayCommand({
    sessionId: 'session-agent-model',
    guildId: null,
    channelId: 'tui',
    args: ['agent', 'model', 'hybridai/gpt-5'],
  });
  const info = await handleGatewayCommand({
    sessionId: 'session-agent-model',
    guildId: null,
    channelId: 'tui',
    args: ['agent', 'model'],
  });

  expect(updated.kind).toBe('info');
  if (updated.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${updated.kind}`);
  }
  expect(updated.title).toBe('Agent Model Updated');
  expect(updated.text).toContain('Effective model: hybridai/gpt-5-nano');
  expect(updated.text).toContain('Global model: hybridai/gpt-5');
  expect(updated.text).toContain('Agent model: hybridai/gpt-5');
  expect(updated.text).toContain('Session model: hybridai/gpt-5-nano');
  expect(updated.text).toContain(
    'Run `model clear` to use the updated agent model in this session.',
  );
  expect(resolveAgentModel(getStoredAgentConfig('research'))).toBe(
    'hybridai/gpt-5',
  );
  expect(info.kind).toBe('info');
  if (info.kind !== 'info') {
    throw new Error(`Unexpected result kind: ${info.kind}`);
  }
  expect(info.title).toBe('Agent Model');
  expect(info.text).toContain('Current agent: research');
  expect(info.text).toContain('Effective model: hybridai/gpt-5-nano');
  expect(info.text).toContain('Global model: hybridai/gpt-5');
  expect(info.text).toContain('Agent model: hybridai/gpt-5');
  expect(info.text).toContain('Session model: hybridai/gpt-5-nano');
});
