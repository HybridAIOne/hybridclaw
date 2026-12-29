import fs from 'node:fs';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';
import { AGENT_TASK_MODEL_KEYS as WORKER_TASK_MODEL_KEYS } from '../container/src/types.js';
import type { RuntimeConfig } from '../src/config/runtime-config.js';
import { TASK_MODEL_KEYS } from '../src/types/models.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

useCleanMocks({ unstubAllEnvs: true });

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_DISABLE_CONFIG_WATCHER =
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;
const ORIGINAL_AUXILIARY_COMPRESSION_PROVIDER =
  process.env.AUXILIARY_COMPRESSION_PROVIDER;
const ORIGINAL_AUXILIARY_COMPRESSION_MODEL =
  process.env.AUXILIARY_COMPRESSION_MODEL;
const ORIGINAL_ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const ORIGINAL_OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

const makeTempHome = useTempDir('hybridclaw-task-routing-');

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
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

async function importFreshTaskRouting(homeDir: string) {
  process.env.HOME = homeDir;
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';
  vi.resetModules();
  return import('../src/providers/task-routing.ts');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock('../src/auth/anthropic-auth.js');
  vi.doUnmock('../src/logger.js');
  vi.doUnmock('../src/providers/factory.js');
  restoreEnvVar('HOME', ORIGINAL_HOME);
  restoreEnvVar(
    'HYBRIDCLAW_DISABLE_CONFIG_WATCHER',
    ORIGINAL_DISABLE_CONFIG_WATCHER,
  );
  restoreEnvVar(
    'AUXILIARY_COMPRESSION_PROVIDER',
    ORIGINAL_AUXILIARY_COMPRESSION_PROVIDER,
  );
  restoreEnvVar(
    'AUXILIARY_COMPRESSION_MODEL',
    ORIGINAL_AUXILIARY_COMPRESSION_MODEL,
  );
  restoreEnvVar('ANTHROPIC_API_KEY', ORIGINAL_ANTHROPIC_API_KEY);
  restoreEnvVar('OPENROUTER_API_KEY', ORIGINAL_OPENROUTER_API_KEY);
});

test('resolves configured vision task model policy on the host', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234';
    config.auxiliaryModels.vision.model = 'lmstudio/qwen/qwen2.5-vl';
    config.auxiliaryModels.vision.maxTokens = 321;
    config.auxiliaryModels.compression.model = 'lmstudio/qwen/qwen2.5-instruct';
    config.auxiliaryModels.compression.maxTokens = 222;
    config.auxiliaryModels.web_extract.provider = 'lmstudio';
    config.auxiliaryModels.web_extract.model = 'qwen/qwen2.5-instruct';
    config.auxiliaryModels.web_extract.maxTokens = 210;
    config.auxiliaryModels.session_search.provider = 'lmstudio';
    config.auxiliaryModels.session_search.model = 'qwen/qwen2.5-instruct';
    config.auxiliaryModels.session_search.maxTokens = 211;
  });
  const taskRouting = await importFreshTaskRouting(homeDir);

  const taskModels = await taskRouting.resolveTaskModelPolicies({
    agentId: 'main',
    chatbotId: 'bot_123',
  });

  expect(taskModels).toMatchObject({
    vision: {
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234',
      apiKey: '',
      model: 'lmstudio/qwen/qwen2.5-vl',
      chatbotId: '',
      requestHeaders: {},
      isLocal: true,
    },
    compression: {
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234',
      apiKey: '',
      model: 'lmstudio/qwen/qwen2.5-instruct',
      chatbotId: '',
      requestHeaders: {},
      isLocal: true,
    },
    web_extract: {
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234',
      apiKey: '',
      model: 'lmstudio/qwen/qwen2.5-instruct',
      chatbotId: '',
      requestHeaders: {},
      isLocal: true,
    },
    session_search: {
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234',
      apiKey: '',
      model: 'lmstudio/qwen/qwen2.5-instruct',
      chatbotId: '',
      requestHeaders: {},
      isLocal: true,
    },
  });
  expect(taskModels?.vision?.maxTokens).toBe(321);
  expect(taskModels?.compression?.maxTokens).toBe(222);
  expect(taskModels?.web_extract?.maxTokens).toBe(210);
  expect(taskModels?.session_search?.maxTokens).toBe(211);
});

test('routes default auxiliary tasks to the bottom configured rung', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.local.backends.lmstudio.enabled = true;
    config.routing = {
      ...config.routing,
      enabled: true,
      defaultStart: 'general',
      tiers: [
        {
          name: 'economy',
          models: ['lmstudio/qwen/qwen2.5-vl'],
        },
        { name: 'general', models: ['gpt-4.1-mini'] },
      ],
    };
  });
  const taskRouting = await importFreshTaskRouting(homeDir);

  for (const task of [...TASK_MODEL_KEYS, 'cv_narration'] as const) {
    await expect(
      taskRouting.resolveTaskModelPolicy(task, { agentId: 'main' }),
    ).resolves.toMatchObject({
      provider: 'lmstudio',
      model: 'lmstudio/qwen/qwen2.5-vl',
    });
  }
  const { getRuntimeConfig } = await import('../src/config/runtime-config.ts');
  expect(getRuntimeConfig().plugins.list).toContainEqual(
    expect.objectContaining({ id: 'tier-router', enabled: true }),
  );
});

test('fails closed when routing enables an explicitly disabled tier router', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.routing = {
      ...config.routing,
      enabled: true,
      defaultStart: 'economy',
      tiers: [{ name: 'economy', models: ['gpt-4.1-mini'] }],
    };
    config.plugins.list = [{ id: 'tier-router', enabled: false, config: {} }];
  });

  await importFreshTaskRouting(homeDir);
  const { getRuntimeConfig } = await import('../src/config/runtime-config.ts');
  expect(getRuntimeConfig().routing.enabled).toBe(false);
  expect(getRuntimeConfig().plugins.list).not.toContainEqual(
    expect.objectContaining({ id: 'tier-router', enabled: true }),
  );
});

test('resolves configured auxiliary task through named local endpoint', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.local.backends.ollama.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.local.endpoints = [
      {
        name: 'haigpu2',
        type: 'vllm',
        enabled: true,
        baseUrl: 'http://haigpu2:8000/v1',
        apiKey: 'gemma-secret-key',
      },
    ];
    config.auxiliaryModels.compression.provider = 'vllm';
    config.auxiliaryModels.compression.model = 'haigpu2/google/gemma-3-27b-it';
    config.auxiliaryModels.compression.maxTokens = 222;
  });
  const taskRouting = await importFreshTaskRouting(homeDir);

  const policy = await taskRouting.resolveTaskModelPolicy('compression', {
    agentId: 'main',
  });

  expect(policy).toMatchObject({
    provider: 'vllm',
    baseUrl: 'http://haigpu2:8000/v1',
    apiKey: 'gemma-secret-key',
    model: 'vllm/google/gemma-3-27b-it',
    isLocal: true,
  });
});

test('prefers auxiliary env overrides for provider and model selection', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234';
    config.auxiliaryModels.compression.model = '';
    config.auxiliaryModels.compression.maxTokens = 222;
  });
  process.env.AUXILIARY_COMPRESSION_PROVIDER = 'lmstudio';
  process.env.AUXILIARY_COMPRESSION_MODEL = 'qwen/qwen2.5-instruct';

  const taskRouting = await importFreshTaskRouting(homeDir);
  const policy = await taskRouting.resolveTaskModelPolicy('compression', {
    agentId: 'main',
    chatbotId: 'bot_123',
  });

  expect(policy).toMatchObject({
    provider: 'lmstudio',
    baseUrl: 'http://127.0.0.1:1234',
    apiKey: '',
    model: 'lmstudio/qwen/qwen2.5-instruct',
    chatbotId: '',
    requestHeaders: {},
    isLocal: true,
  });
  expect(policy?.maxTokens).toBe(222);
});

test('preserves an explicit disabled auxiliary task policy', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.auxiliaryModels.session_title.provider = 'disabled';
  });

  const taskRouting = await importFreshTaskRouting(homeDir);

  expect(taskRouting.isAuxiliaryTaskDisabled('session_title')).toBe(true);
  await expect(
    taskRouting.resolveTaskModelPolicy('session_title'),
  ).resolves.toMatchObject({
    model: '',
    error: expect.stringMatching(/disabled/i),
  });
});

test.each(WORKER_TASK_MODEL_KEYS)(
  'a disabled %s policy survives IPC and blocks the worker fallback',
  async (task) => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      for (const key of TASK_MODEL_KEYS) {
        config.auxiliaryModels[key].provider = 'disabled';
      }
    });
    const routing = await importFreshTaskRouting(homeDir);
    expect(routing.isAuxiliaryTaskDisabled(task)).toBe(true);
    const policies = await routing.resolveTaskModelPolicies({
      sessionModel: 'openrouter/example-model',
    });
    const { cloneTaskModelPolicies } = await import(
      '../container/src/model-context.js'
    );
    const transferred = cloneTaskModelPolicies(
      JSON.parse(JSON.stringify(policies ?? null)) ?? undefined,
    );
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: { role: 'assistant', content: 'Fallback was called.' },
                finish_reason: 'stop',
              },
            ],
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetch);
    const { callAuxiliaryModel } = await import(
      '../container/src/providers/auxiliary.js'
    );
    const context = {
      provider: 'openrouter' as const,
      baseUrl: 'https://example.com/v1',
      apiKey: 'test-key',
      model: 'openrouter/example-model',
      chatbotId: '',
    };
    const call =
      task === 'vision'
        ? callAuxiliaryModel({
            task,
            taskModels: transferred,
            fallbackContext: context,
            question: 'Describe the fixture.',
            imageDataUrl: 'data:image/png;base64,aGVsbG8=',
          })
        : callAuxiliaryModel({
            task,
            taskModels: transferred,
            fallbackContext: context,
            messages: [{ role: 'user', content: 'Inspect the fixture.' }],
          });
    await expect(call).rejects.toThrow(/disabled/i);
    expect(fetch).not.toHaveBeenCalled();
  },
);

test('captures env overrides at module load', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.local.backends.lmstudio.enabled = true;
    config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234';
    config.local.backends.ollama.enabled = true;
    config.local.backends.ollama.baseUrl = 'http://127.0.0.1:11434';
    config.auxiliaryModels.compression.model = '';
    config.auxiliaryModels.compression.maxTokens = 222;
  });
  process.env.AUXILIARY_COMPRESSION_PROVIDER = 'lmstudio';
  process.env.AUXILIARY_COMPRESSION_MODEL = 'qwen/qwen2.5-instruct';

  const taskRouting = await importFreshTaskRouting(homeDir);

  process.env.AUXILIARY_COMPRESSION_PROVIDER = 'ollama';
  process.env.AUXILIARY_COMPRESSION_MODEL = 'qwen2.5:latest';

  const policy = await taskRouting.resolveTaskModelPolicy('compression', {
    agentId: 'main',
    chatbotId: 'bot_123',
  });

  expect(policy).toMatchObject({
    provider: 'lmstudio',
    baseUrl: 'http://127.0.0.1:1234',
    model: 'lmstudio/qwen/qwen2.5-instruct',
  });
  expect(policy?.maxTokens).toBe(222);
});

test('resolves configured Anthropic task models on the host', async () => {
  const homeDir = makeTempHome();
  process.env.ANTHROPIC_API_KEY = 'anthropic-task-routing-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.anthropic.enabled = true;
    config.anthropic.baseUrl = 'https://api.anthropic.com/v1/';
    config.auxiliaryModels.vision.model = 'anthropic/claude-3-7-sonnet';
    config.auxiliaryModels.vision.maxTokens = 512;
    config.auxiliaryModels.compression.model = 'anthropic/claude-3-7-sonnet';
    config.auxiliaryModels.compression.maxTokens = 256;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'claude-3-7-sonnet', max_tokens: 32_000 }],
            has_more: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  );
  const taskRouting = await importFreshTaskRouting(homeDir);

  const taskModels = await taskRouting.resolveTaskModelPolicies({
    agentId: 'main',
    chatbotId: 'bot_123',
  });

  expect(taskModels).toMatchObject({
    vision: {
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'anthropic-task-routing-test',
      model: 'anthropic/claude-3-7-sonnet',
      chatbotId: '',
      requestHeaders: {
        'anthropic-version': '2023-06-01',
      },
      maxTokens: 512,
    },
    compression: {
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'anthropic-task-routing-test',
      model: 'anthropic/claude-3-7-sonnet',
      chatbotId: '',
      requestHeaders: {
        'anthropic-version': '2023-06-01',
      },
      maxTokens: 256,
    },
  });
});

test('vision routing recovers after session credentials encounter a cold discovery timeout', async () => {
  const homeDir = makeTempHome();
  vi.stubEnv('OPENROUTER_API_KEY', 'test-key');
  vi.stubEnv('HYBRIDAI_API_KEY', '');
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/example/text-model'];
    config.auxiliaryModels.vision.provider = 'auto';
    config.auxiliaryModels.vision.model = '';
    config.routing.enabled = false;
  });
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'example/text-model',
              architecture: { modality: 'text->text' },
            },
            {
              id: 'example/vision-model',
              architecture: { modality: 'text+image->text' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
  vi.stubGlobal('fetch', fetchMock);
  const taskRouting = await importFreshTaskRouting(homeDir);
  const { resolveModelRuntimeCredentials } = await import(
    '../src/providers/factory.js'
  );
  await expect(
    resolveModelRuntimeCredentials({
      model: 'openrouter/example/text-model',
      enableRag: false,
    }),
  ).resolves.toMatchObject({ provider: 'openrouter' });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  const policy = await taskRouting.resolveTaskModelPolicy('vision', {
    sessionModel: 'openrouter/example/text-model',
  });
  expect(policy).toMatchObject({
    provider: 'openrouter',
    model: 'openrouter/example/vision-model',
    apiKey: 'test-key',
  });
  expect(policy?.error).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('uses Anthropic discovery vision capability when routing vision fallbacks', async () => {
  const homeDir = makeTempHome();
  process.env.ANTHROPIC_API_KEY = 'anthropic-task-routing-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.anthropic.enabled = true;
    config.anthropic.models = [];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.auxiliaryModels.vision.provider = 'auto';
    config.auxiliaryModels.vision.model = '';
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (
        url.origin === 'https://api.anthropic.com' &&
        url.pathname === '/v1/models'
      ) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'claude-text-only-from-discovery-test',
                capabilities: { vision: false },
                max_input_tokens: 200_000,
                max_tokens: 16_000,
              },
              {
                id: 'claude-vision-from-discovery-test',
                max_input_tokens: 200_000,
                max_tokens: 32_000,
                capabilities: { vision: true },
              },
            ],
            has_more: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }),
  );

  const taskRouting = await importFreshTaskRouting(homeDir);
  const catalog = await import('../src/providers/model-catalog.ts');
  await catalog.refreshAvailableModelCatalogs();

  expect(
    catalog.isModelVisionCapable('anthropic/claude-vision-from-discovery-test'),
  ).toBe(true);
  expect(
    catalog.isModelVisionCapable(
      'anthropic/claude-text-only-from-discovery-test',
    ),
  ).toBe(false);

  const policy = await taskRouting.resolveTaskModelPolicy('vision', {
    agentId: 'main',
    sessionModel: 'anthropic/claude-text-only-from-discovery-test',
  });

  expect(policy).toMatchObject({
    provider: 'anthropic',
    apiKey: 'anthropic-task-routing-test',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'anthropic/claude-vision-from-discovery-test',
    isLocal: false,
    contextWindow: 200_000,
    maxTokens: 8_192,
  });
});

test('warns when task model policy resolution fails and returns a deferred error', async () => {
  const homeDir = makeTempHome();
  vi.doMock('../src/auth/anthropic-auth.js', () => ({
    requireAnthropicApiKey: vi.fn(() => {
      throw new Error(
        [
          'ANTHROPIC_API_KEY is missing from your shell and /tmp/.hybridclaw/credentials.json.',
          'Run `hybridclaw auth login anthropic --method api-key --set-default` to configure the direct Anthropic API provider.',
        ].join('\n'),
      );
    }),
  }));
  writeRuntimeConfig(homeDir, (config) => {
    config.anthropic.enabled = true;
    config.auxiliaryModels.vision.model = 'anthropic/claude-3-7-sonnet';
    config.auxiliaryModels.vision.maxTokens = 512;
  });
  const warn = vi.fn();
  vi.doMock('../src/logger.js', () => ({
    logger: {
      warn,
    },
  }));

  const taskRouting = await importFreshTaskRouting(homeDir);
  const policy = await taskRouting.resolveTaskModelPolicy('vision', {
    agentId: 'main',
    chatbotId: 'bot_123',
  });

  expect(policy).toMatchObject({
    model: 'anthropic/claude-3-7-sonnet',
    maxTokens: 512,
    error: expect.stringContaining(
      'ANTHROPIC_API_KEY is missing from your shell',
    ),
  });
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({
      task: 'vision',
      provider: 'auto',
      model: 'anthropic/claude-3-7-sonnet',
      err: expect.any(Error),
    }),
    'Failed to resolve auxiliary task model policy',
  );
});

test('discovers OpenRouter vision models before choosing a fallback on cold start', async () => {
  const homeDir = makeTempHome();
  process.env.OPENROUTER_API_KEY = 'or-task-routing-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = [];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.auxiliaryModels.vision.model = '';
    config.auxiliaryModels.vision.provider = 'auto';
    config.auxiliaryModels.vision.maxTokens = 654;
  });

  const fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'acme/text-only',
              architecture: { modality: 'text->text' },
            },
            {
              id: 'zeus/vision-chat',
              architecture: { modality: 'text+image->text' },
              context_length: 262_144,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const taskRouting = await importFreshTaskRouting(homeDir);
  const policy = await taskRouting.resolveTaskModelPolicy('vision', {
    agentId: 'main',
    sessionModel: 'openrouter/acme/text-only',
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(policy).toMatchObject({
    provider: 'openrouter',
    apiKey: 'or-task-routing-test',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/zeus/vision-chat',
    chatbotId: '',
    requestHeaders: {
      'HTTP-Referer': 'https://github.com/hybridaione/hybridclaw',
      'X-OpenRouter-Title': 'HybridClaw',
      'X-OpenRouter-Categories': 'cli-agent,general-chat',
      'X-Title': 'HybridClaw',
    },
    isLocal: false,
    contextWindow: 262_144,
    maxTokens: 654,
  });
});

test('preserves configured task budget instead of discovered Anthropic output capacity', async () => {
  const homeDir = makeTempHome();
  process.env.OPENROUTER_API_KEY = 'or-task-routing-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/anthropic/claude-sonnet-4'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.auxiliaryModels.compression.provider = 'openrouter';
    config.auxiliaryModels.compression.model =
      'openrouter/anthropic/claude-sonnet-4';
    config.auxiliaryModels.compression.maxTokens = 222;
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (input.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'anthropic/claude-sonnet-4',
                context_length: 262_144,
                top_provider: {
                  max_completion_tokens: 64_000,
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }),
  );

  const taskRouting = await importFreshTaskRouting(homeDir);
  const policy = await taskRouting.resolveTaskModelPolicy('compression', {
    agentId: 'main',
  });

  expect(policy).toMatchObject({
    provider: 'openrouter',
    model: 'openrouter/anthropic/claude-sonnet-4',
    contextWindow: 262_144,
    maxTokens: 222,
  });
});

test('preserves configured output budgets for non-Anthropic HybridAI task models', async () => {
  const homeDir = makeTempHome();
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';
  writeRuntimeConfig(homeDir, (config) => {
    config.auxiliaryModels.compression.provider = 'hybridai';
    config.auxiliaryModels.compression.model = 'gpt-5-nano';
    config.auxiliaryModels.compression.maxTokens = 222;
  });

  vi.doMock('../src/providers/factory.js', () => ({
    resolveModelRuntimeCredentials: vi.fn(async () => ({
      provider: 'hybridai' as const,
      apiKey: 'test-key',
      baseUrl: 'https://api.hybridai.example',
      chatbotId: 'bot_123',
      enableRag: false,
      requestHeaders: {},
      agentId: 'main',
      maxTokens: 999,
    })),
  }));

  const taskRouting = await importFreshTaskRouting(homeDir);
  const policy = await taskRouting.resolveTaskModelPolicy('compression', {
    agentId: 'main',
    chatbotId: 'bot_123',
  });

  expect(policy).toMatchObject({
    provider: 'hybridai',
    model: 'gpt-5-nano',
  });
  expect(policy?.maxTokens).toBe(222);
});

test('warns when no vision fallback is available after OpenRouter discovery refresh', async () => {
  const homeDir = makeTempHome();
  process.env.OPENROUTER_API_KEY = 'or-task-routing-test';
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = true;
    config.openrouter.models = ['openrouter/acme/text-only'];
    config.hybridai.defaultModel = 'text-only-test-model';
    config.hybridai.models = ['text-only-test-model'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.auxiliaryModels.vision.model = '';
    config.auxiliaryModels.vision.provider = 'auto';
  });

  const warn = vi.fn();
  vi.doMock('../src/logger.js', () => ({
    logger: {
      warn,
      info: vi.fn(),
    },
  }));

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (input.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'acme/text-only',
                architecture: { modality: 'text->text' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }),
  );

  const taskRouting = await importFreshTaskRouting(homeDir);
  const policy = await taskRouting.resolveTaskModelPolicy('vision', {
    agentId: 'main',
    sessionModel: 'openrouter/acme/text-only',
  });

  expect(policy).toMatchObject({
    provider: 'openrouter',
    model: 'openrouter/acme/text-only',
    error:
      'Session model "openrouter/acme/text-only" does not support vision/image inputs, and no vision-capable fallback model is available.',
  });
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({
      task: 'vision',
      sessionModel: 'openrouter/acme/text-only',
      openrouterDiscoveredModels: 1,
    }),
    'Session model lacks vision support and no capable fallback model is available',
  );
});

test('returns a deferred policy error when no discovered vision fallback is available', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.openrouter.enabled = false;
    config.hybridai.defaultModel = 'text-only-test-model';
    config.hybridai.models = ['text-only-test-model'];
    config.local.backends.ollama.enabled = false;
    config.local.backends.lmstudio.enabled = false;
    config.local.backends.vllm.enabled = false;
    config.auxiliaryModels.vision.model = '';
    config.auxiliaryModels.vision.provider = 'auto';
  });

  const warn = vi.fn();
  vi.doMock('../src/logger.js', () => ({
    logger: {
      warn,
      info: vi.fn(),
    },
  }));

  const taskRouting = await importFreshTaskRouting(homeDir);
  const discovery = await import('../src/providers/hybridai-discovery.js');
  vi.spyOn(
    discovery,
    'getDiscoveredHybridAIModelVisionCapability',
  ).mockReturnValue(false);
  const policy = await taskRouting.resolveTaskModelPolicy('vision', {
    agentId: 'main',
    sessionModel: 'text-only-test-model',
  });

  expect(policy).toMatchObject({
    provider: undefined,
    model: 'text-only-test-model',
    error:
      'Session model "text-only-test-model" does not support vision/image inputs, and no vision-capable fallback model is available.',
  });
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({
      task: 'vision',
      sessionModel: 'text-only-test-model',
      openrouterDiscoveredModels: 0,
    }),
    'Session model lacks vision support and no capable fallback model is available',
  );
});

test('normalizes max token values consistently', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir);
  const taskRouting = await importFreshTaskRouting(homeDir);

  expect(taskRouting.normalizeMaxTokens(42)).toBe(42);
  expect(taskRouting.normalizeMaxTokens('42')).toBe(42);
  expect(taskRouting.normalizeMaxTokens(42.9)).toBeUndefined();
  expect(taskRouting.normalizeMaxTokens(0)).toBeUndefined();
  expect(taskRouting.normalizeMaxTokens(undefined)).toBeUndefined();
});

test('routing classification is independent of the disabled Skills Hub task', async () => {
  const homeDir = makeTempHome();
  writeRuntimeConfig(homeDir, (config) => {
    config.auxiliaryModels.skills_hub.provider = 'disabled';
  });
  const { isAuxiliaryTaskDisabled } = await importFreshTaskRouting(homeDir);
  expect(isAuxiliaryTaskDisabled('skills_hub')).toBe(true);
  expect(isAuxiliaryTaskDisabled('routing_classifier')).toBe(false);
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test.each([
  { task: 'vision' as const, limit: 0, expected: 8_192 },
  { task: 'vision' as const, limit: 1_024, expected: 1_024 },
  { task: 'vision' as const, limit: 200_000, expected: 128_000 },
  { task: 'compression' as const, limit: 777, expected: 777 },
  { task: 'compression' as const, limit: 0, expected: 8_192 },
  { task: 'compression' as const, limit: 0, capacity: 512, expected: 512 },
])(
  'preserves the $task budget when using the current session model',
  async ({ task, limit, expected, capacity = 128_000 }) => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.routing.enabled = false;
      config.auxiliaryModels[task].provider = 'auto';
      config.auxiliaryModels[task].model = '';
      config.auxiliaryModels[task].maxTokens = limit;
    });
    vi.doMock('../src/providers/factory.js', () => ({
      resolveModelRuntimeCredentials: vi.fn(async () => ({
        provider: 'hybridai',
        model: 'gpt-5-nano',
        apiKey: 'test-key',
        baseUrl: 'https://example.com',
        chatbotId: '',
        requestHeaders: {},
        maxTokens: capacity,
      })),
    }));
    const taskRouting = await importFreshTaskRouting(homeDir);
    const policy = await taskRouting.resolveTaskModelPolicy(task, {
      sessionModel: 'gpt-5-nano',
    });
    expect(policy).toMatchObject({
      provider: 'hybridai',
      model: 'gpt-5-nano',
      maxTokens: expected,
    });
  },
);
