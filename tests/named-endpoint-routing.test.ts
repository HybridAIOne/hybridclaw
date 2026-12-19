import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { RuntimeConfig } from '../src/config/runtime-config.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const temp = useTempDir('named-local-routing-');
useCleanMocks({
  resetModules: true,
  unstubAllEnvs: true,
  unstubAllGlobals: true,
});

const studio = {
  name: 'studio',
  type: 'llamacpp',
  enabled: true,
  baseUrl: 'http://127.0.0.1:8123/v1',
  apiKey: 'test-key',
} as const;
const selected = 'studio/example-model';
const wire = {
  provider: 'llamacpp' as const,
  model: 'llamacpp/example-model',
  isLocal: true,
  baseUrl: studio.baseUrl,
  apiKey: studio.apiKey,
};

async function setup(
  options: {
    models?: Record<string, unknown>[];
    generic?: boolean;
    tier?: string[];
    auxiliaryModels?: Partial<RuntimeConfig['auxiliaryModels']>;
    endpoints?: RuntimeConfig['local']['endpoints'];
  } = {},
) {
  const root = temp();
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', root);
  vi.stubEnv('HYBRIDCLAW_DISABLE_CONFIG_WATCHER', '1');
  vi.stubEnv('HYBRIDAI_API_KEY', 'test-remote-key');
  vi.stubEnv('OPENROUTER_API_KEY', '');
  fs.writeFileSync(
    path.join(root, 'config.json'),
    JSON.stringify({
      hybridai: { defaultModel: selected },
      local: {
        backends: {
          llamacpp: {
            enabled: options.generic ?? false,
            baseUrl: 'http://127.0.0.1:8124/v1',
          },
        },
        endpoints: options.endpoints ?? [studio],
      },
      routing: options.tier
        ? {
            enabled: true,
            defaultStart: 'economy',
            tiers: [{ name: 'economy', models: options.tier }],
          }
        : { enabled: false },
      openrouter: { enabled: false },
      auxiliaryModels: options.auxiliaryModels,
    }),
  );
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST')
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      });
    if (url === studio.baseUrl + '/models')
      return Response.json({
        data: options.models ?? [{ id: 'example-model' }],
      });
    return Response.json({
      data: [
        {
          id: 'example-model',
          context_length: 4096,
          capabilities: { vision: false },
        },
      ],
    });
  });
  vi.stubGlobal('fetch', fetch);
  vi.resetModules();
  const routing = await import('../src/providers/task-routing.js');
  const factory = await import('../src/providers/factory.js');
  return { ...routing, ...factory, fetch };
}

test.each(['llamacpp', 'vllm', 'lmstudio', 'ollama'])(
  'disabled %s prefix cannot resolve remote credentials',
  async (backend) => {
    const { resolveModelProvider, resolveModelRuntimeCredentials, fetch } =
      await setup();
    const model = backend + '/example-model';
    expect(resolveModelProvider(model)).toBe(backend);
    await expect(resolveModelRuntimeCredentials({ model })).rejects.toThrow(
      /disabled/i,
    );
    expect(fetch).not.toHaveBeenCalled();
  },
);

test('named selection keeps its own limits and vision support with a duplicate generic model', async () => {
  const { resolveTaskModelPolicies } = await setup({
    generic: true,
    models: [
      {
        id: 'example-model',
        context_length: 32768,
        capabilities: { vision: true },
      },
    ],
  });
  const policies = await resolveTaskModelPolicies({ sessionModel: selected });
  expect(policies?.vision).toMatchObject({ ...wire, contextWindow: 32768 });
  expect(policies?.compression).toMatchObject({
    ...wire,
    contextWindow: 32768,
  });
});

test('text-only endpoint uses a capable sibling for vision and keeps text tasks on the chosen model', async () => {
  const { resolveTaskModelPolicies, fetch } = await setup({
    models: [
      { id: 'example-model', capabilities: { vision: false } },
      { id: 'vendor/visual', input_modalities: ['text', 'image'] },
    ],
  });
  const policies = await resolveTaskModelPolicies({ sessionModel: selected });
  expect(policies?.vision).toMatchObject({
    ...wire,
    model: 'llamacpp/vendor/visual',
  });
  expect(policies?.compression).toMatchObject(wire);
  expect(policies?.btw).toMatchObject(wire);
  expect(policies?.second_opinion).toMatchObject(wire);
  const { callAuxiliaryModel } = await import(
    '../container/src/providers/auxiliary.js'
  );
  const { cloneTaskModelPolicies } = await import(
    '../container/src/model-context.js'
  );
  await callAuxiliaryModel({
    task: 'vision',
    taskModels: cloneTaskModelPolicies(JSON.parse(JSON.stringify(policies))),
    fallbackContext: { ...wire, chatbotId: '' },
    question: 'Describe the sample.',
    imageDataUrl: 'data:image/png;base64,ZmFrZQ==',
  });
  const calls = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(calls).toHaveLength(1);
  const [url, init] = calls[0];
  expect(url).toBe(studio.baseUrl + '/chat/completions');
  expect(JSON.parse(String(init?.body)).model).toBe('vendor/visual');
});

test('unsupported vision without a capable fallback fails only the vision task', async () => {
  const { resolveTaskModelPolicies } = await setup({
    models: [{ id: 'example-model', modalities: { vision: false } }],
  });
  const policies = await resolveTaskModelPolicies({ sessionModel: selected });
  expect(policies?.vision?.error).toMatch(/vision/i);
  expect(policies?.vision?.apiKey).toBeUndefined();
  expect(policies?.compression).toMatchObject(wire);
});

test('explicit task models and disables take precedence over the named session', async () => {
  const { resolveTaskModelPolicies } = await setup({
    generic: true,
    auxiliaryModels: {
      vision: { provider: 'llamacpp', model: selected, maxTokens: 512 },
      compression: {
        provider: 'llamacpp',
        model: 'other-model',
        maxTokens: 256,
      },
      btw: { provider: 'disabled', model: '', maxTokens: 0 },
    },
  });
  const policies = await resolveTaskModelPolicies({ sessionModel: selected });
  expect(policies?.vision).toMatchObject({ ...wire, maxTokens: 512 });
  expect(policies?.compression).toMatchObject({
    model: 'llamacpp/other-model',
    baseUrl: 'http://127.0.0.1:8124/v1',
    maxTokens: 256,
  });
  expect(policies?.btw?.error).toMatch(/disabled/i);
});

test('a pinned text-only vision model cannot forward images to another endpoint', async () => {
  const { resolveTaskModelPolicy } = await setup({
    models: [
      { id: 'example-model', capabilities: { vision: false } },
      { id: 'visual', capabilities: { vision: true } },
    ],
    auxiliaryModels: {
      vision: { provider: 'auto', model: selected, maxTokens: 256 },
    },
  });
  const policy = await resolveTaskModelPolicy('vision', {
    sessionModel: 'studio/visual',
  });
  expect(policy?.error).toMatch(/vision/i);
  expect(policy?.apiKey).toBeUndefined();
});

test.each(['btw', 'second_opinion'] as const)(
  'host %s sends only the upstream ID to the named endpoint',
  async (task) => {
    const { fetch } = await setup();
    const { callAuxiliaryModel } = await import(
      '../src/providers/auxiliary.js'
    );
    const result = await callAuxiliaryModel({
      task,
      messages: [{ role: 'user', content: 'Example' }],
      fallbackModel: selected,
      allowFallback: false,
    });
    expect(result.model).toBe(selected);
    const calls = fetch.mock.calls.filter(
      ([, init]) => init?.method === 'POST',
    );
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe(studio.baseUrl + '/chat/completions');
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer test-key',
    );
    expect(JSON.parse(String(init?.body)).model).toBe('example-model');
  },
);

test('vision chooses an advertised image model within the configured tier', async () => {
  const { resolveTaskModelPolicies } = await setup({
    tier: [selected, 'studio/unknown', 'studio/visual'],
    models: [
      { id: 'example-model', capabilities: { vision: false } },
      { id: 'unknown' },
      { id: 'visual', capabilities: { vision: true } },
    ],
  });
  const policies = await resolveTaskModelPolicies({
    sessionModel: 'studio/unknown',
  });
  expect(policies?.vision).toMatchObject({ ...wire, model: 'llamacpp/visual' });
  expect(policies?.compression).toMatchObject(wire);
});

test('wrong provider or disabled endpoint cannot be folded into a generic model ID', async () => {
  const { resolveTaskModelPolicies, fetch } = await setup({
    generic: true,
    endpoints: [studio, { ...studio, name: 'offline', enabled: false }],
    auxiliaryModels: {
      vision: { provider: 'openrouter', model: selected, maxTokens: 512 },
      compression: {
        provider: 'llamacpp',
        model: 'offline/example-model',
        maxTokens: 256,
      },
    },
  });
  const policies = await resolveTaskModelPolicies();
  expect(policies?.vision?.error).toMatch(/studio/);
  expect(policies?.compression?.error).toMatch(/offline/);
  expect(fetch).not.toHaveBeenCalled();
});

test('a discovered bare ID retains the named endpoint that advertised it', async () => {
  const { resolveModelRuntimeCredentials } = await setup();
  const { discoverAllLocalModels } = await import(
    '../src/providers/local-discovery.js'
  );
  await discoverAllLocalModels();
  await expect(
    resolveModelRuntimeCredentials({ model: 'example-model' }),
  ).resolves.toMatchObject({
    ...wire,
    routingModel: selected,
  });
});

test('named Ollama uses its own native API, credentials and capability metadata', async () => {
  const { resolveModelRuntimeCredentials, fetch } = await setup({
    endpoints: [{ ...studio, type: 'ollama' }],
  });
  fetch
    .mockResolvedValueOnce(
      Response.json({ models: [{ name: 'example-model' }] }),
    )
    .mockResolvedValueOnce(Response.json({ capabilities: ['completion'] }));
  const { canModelAcceptVisualMedia } = await import(
    '../src/providers/model-catalog.js'
  );
  expect(await canModelAcceptVisualMedia(selected)).toBe(false);
  await expect(
    resolveModelRuntimeCredentials({ model: selected }),
  ).resolves.toMatchObject({
    provider: 'ollama',
    model: 'ollama/example-model',
    routingModel: selected,
    baseUrl: 'http://127.0.0.1:8123',
    requestHeaders: { Authorization: 'Bearer test-key' },
  });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'http://127.0.0.1:8123/api/tags',
    'http://127.0.0.1:8123/api/show',
  ]);
  for (const [, init] of fetch.mock.calls) {
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer test-key',
    );
  }
});

test('a disabled explicit provider cannot retry a bare ID remotely', async () => {
  const { fetch } = await setup();
  const { callAuxiliaryModel } = await import('../src/providers/auxiliary.js');
  await expect(
    callAuxiliaryModel({
      task: 'btw',
      provider: 'llamacpp',
      model: 'example-model',
      messages: [{ role: 'user', content: 'Example' }],
    }),
  ).rejects.toThrow(/disabled/i);
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  { model: 'llamacpp/example-model', provider: 'auto' },
  { model: selected, provider: 'vllm' },
] as const)(
  'host rejects invalid local selection $provider / $model before fallback',
  async (override) => {
    const { fetch } = await setup({
      auxiliaryModels: { btw: { ...override, maxTokens: 160 } },
    });
    const { callAuxiliaryModel } = await import(
      '../src/providers/auxiliary.js'
    );
    await expect(
      callAuxiliaryModel({
        task: 'btw',
        messages: [{ role: 'user', content: 'Example' }],
        fallbackModel: selected,
      }),
    ).rejects.toThrow(/disabled|unavailable/);
    expect(fetch).not.toHaveBeenCalled();
  },
);
