import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import type { RuntimeConfig } from '../src/config/runtime-config.js';

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_DISABLE_CONFIG_WATCHER =
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-local-discovery-'));
}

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

async function importFreshDiscovery(homeDir: string) {
  process.env.HOME = homeDir;
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';
  vi.resetModules();
  return import('../src/providers/local-discovery.js');
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_DISABLE_CONFIG_WATCHER === undefined) {
    delete process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;
  } else {
    process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER =
      ORIGINAL_DISABLE_CONFIG_WATCHER;
  }
});

describe('local discovery', () => {
  test('resolveOllamaApiBase strips trailing slash and /v1 suffix', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);
    const discovery = await importFreshDiscovery(homeDir);

    expect(discovery.resolveOllamaApiBase('http://127.0.0.1:11434/v1/')).toBe(
      'http://127.0.0.1:11434',
    );
    expect(discovery.resolveOllamaApiBase()).toBe('http://127.0.0.1:11434');
  });

  test('discoverOllamaModels reads tags and show metadata with concurrency', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = true;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = false;
      config.local.backends.ollama.baseUrl = 'http://127.0.0.1:11434/v1/';
      config.local.discovery.maxModels = 2;
      config.local.discovery.concurrency = 2;
    });
    const discovery = await importFreshDiscovery(homeDir);

    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'llama3.2',
                size: 1234,
                details: {
                  family: 'llama',
                  parameter_size: '8B',
                },
              },
              {
                name: 'deepseek-r1',
                size: 5678,
                details: {
                  family: 'deepseek',
                  parameter_size: '14B',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (input.endsWith('/api/show')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<
          string,
          string
        >;
        return new Response(
          JSON.stringify({
            model_info: {
              ...(body.model === 'deepseek-r1'
                ? {
                    'llama.context_length': 8_192,
                    'llama.rope.ctx_length': '131072',
                  }
                : {
                    'llama.context_length': 8_192,
                  }),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await discovery.discoverAllLocalModels({ force: true });

    expect(models).toEqual([
      expect.objectContaining({
        id: 'llama3.2',
        backend: 'ollama',
        contextWindow: 8_192,
        family: 'llama',
        parameterSize: '8B',
        isReasoning: false,
      }),
      expect.objectContaining({
        id: 'deepseek-r1',
        backend: 'ollama',
        contextWindow: discovery.OLLAMA_DEFAULT_CONTEXT_WINDOW,
        family: 'deepseek',
        parameterSize: '14B',
        isReasoning: true,
      }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test.each<[string, Record<string, unknown>, number | 'default']>([
    ['a large trained window', { 'llama.context_length': 131_072 }, 'default'],
    ['a small trained window', { 'llama.context_length': 8_192 }, 8_192],
    [
      'a Modelfile num_ctx',
      {
        'llama.context_length': 131_072,
        parameters: 'num_ctx                        65536\nstop "<|eot_id|>"',
      },
      65_536,
    ],
    [
      'a Modelfile num_ctx above the trained window',
      { 'llama.context_length': 16_384, parameters: 'num_ctx 65536' },
      16_384,
    ],
    ['no metadata', {}, 'default'],
  ])(
    'an Ollama model with %s runs with the expected num_ctx',
    async (_label, show, expected) => {
      const homeDir = makeTempHome();
      writeRuntimeConfig(homeDir, (config) => {
        config.local.backends.ollama.enabled = true;
        config.local.backends.lmstudio.enabled = false;
        config.local.backends.vllm.enabled = false;
      });
      const discovery = await importFreshDiscovery(homeDir);
      const { parameters, ...modelInfo } = show;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          const body = input.endsWith('/api/tags')
            ? { models: [{ name: 'qwen3', size: 1 }] }
            : {
                model_info: modelInfo,
                ...(parameters ? { parameters } : {}),
              };
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
      );

      const [model] = await discovery.discoverAllLocalModels({ force: true });

      expect(model?.contextWindow).toBe(
        expected === 'default'
          ? discovery.defaultOllamaContextWindow()
          : expected,
      );
      expect(discovery.defaultOllamaContextWindow()).toBe(
        discovery.OLLAMA_DEFAULT_CONTEXT_WINDOW,
      );
    },
  );

  test('discoverLmStudioModels parses LM Studio /api/v1/models output', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = true;
      config.local.backends.vllm.enabled = false;
      config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234/v1';
      config.local.backends.lmstudio.modelBehavior = {
        thinkingFormat: 'qwen',
      };
    });
    const discovery = await importFreshDiscovery(homeDir);

    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith('/api/v1/models')) {
        return new Response(
          JSON.stringify({
            models: [
              {
                key: 'qwen2.5-coder:7b',
                display_name: 'Qwen 2.5 Coder 7B',
                architecture: 'qwen2.5',
                max_context_length: 131_072,
                loaded_instances: [
                  {
                    id: 'qwen2.5-coder:7b',
                    config: {
                      context_length: 32_000,
                    },
                  },
                ],
                size_bytes: 4_294_967_296,
                params_string: '7B',
              },
              {
                key: 'mistral-nemo',
                display_name: 'Mistral Nemo',
                architecture: 'mistral',
                max_context_length: 128_000,
                loaded_instances: [],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await discovery.discoverAllLocalModels({ force: true });

    expect(models.map((model) => [model.backend, model.id])).toEqual([
      ['lmstudio', 'qwen2.5-coder:7b'],
      ['lmstudio', 'mistral-nemo'],
    ]);
    expect(models[0]?.name).toBe('Qwen 2.5 Coder 7B');
    expect(models[0]?.contextWindow).toBe(32_000);
    expect(models[0]?.family).toBe('qwen2.5');
    expect(models[0]?.parameterSize).toBe('7B');
    expect(models[0]?.thinkingFormat).toBe('qwen');
    expect(models[0]?.modelBehavior).toEqual({ thinkingFormat: 'qwen' });
    expect(models[1]?.contextWindow).toBe(128_000);
    expect(models[1]?.thinkingFormat).toBe('qwen');
    expect(models[1]?.modelBehavior).toEqual({ thinkingFormat: 'qwen' });
  });

  test('discoverLmStudioModels falls back to /models when /api/v1/models is unavailable', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = true;
      config.local.backends.vllm.enabled = false;
      config.local.backends.lmstudio.baseUrl = 'http://127.0.0.1:1234/v1';
    });
    const discovery = await importFreshDiscovery(homeDir);

    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith('/api/v1/models')) {
        return new Response('not found', { status: 404 });
      }
      if (input.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'qwen3.5-4b',
                context_length: 32_768,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await discovery.discoverAllLocalModels({ force: true });

    expect(models).toEqual([
      expect.objectContaining({
        backend: 'lmstudio',
        id: 'qwen3.5-4b',
        contextWindow: 32_768,
      }),
    ]);
    expect(models[0]?.thinkingFormat).toBeUndefined();
  });

  test('discoverLlamacppModels reads OpenAI-compatible /models output', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.llamacpp.enabled = true;
      config.local.backends.vllm.enabled = false;
      config.local.backends.llamacpp.baseUrl = 'http://127.0.0.1:8081/v1';
    });
    const discovery = await importFreshDiscovery(homeDir);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.endsWith('/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'Meta-Llama-3-8B-Instruct',
                  context_length: 16_384,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected URL: ${input}`);
      }),
    );

    const models = await discovery.discoverAllLocalModels({ force: true });

    expect(models).toEqual([
      expect.objectContaining({
        backend: 'llamacpp',
        id: 'Meta-Llama-3-8B-Instruct',
        contextWindow: 16_384,
      }),
    ]);
  });

  test('discoverVllmModels sends bearer auth only when configured', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = true;
      config.local.backends.vllm.baseUrl = 'http://127.0.0.1:8000/v1';
      config.local.backends.vllm.apiKey = 'secret';
    });
    const discovery = await importFreshDiscovery(homeDir);

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ id: 'granite-3.2' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await discovery.discoverAllLocalModels({ force: true });

    expect(
      (fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.headers,
    ).toMatchObject({
      Authorization: 'Bearer secret',
    });
  });

  test('discoverAllLocalModels reloads vLLM discovery after the cache expires', async () => {
    const homeDir = makeTempHome();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-13T10:00:00Z'));
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = true;
      config.local.backends.vllm.baseUrl = 'http://127.0.0.1:8000/v1';
      config.local.backends.vllm.apiKey = 'secret';
    });
    const discovery = await importFreshDiscovery(homeDir);

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ id: 'granite-3.2' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = await discovery.discoverAllLocalModels();
    const second = await discovery.discoverAllLocalModels();
    vi.setSystemTime(new Date('2026-03-13T10:59:59Z'));
    const third = await discovery.discoverAllLocalModels();
    vi.setSystemTime(new Date('2026-03-13T11:00:01Z'));
    const fourth = await discovery.discoverAllLocalModels();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first.map((model) => [model.backend, model.id])).toEqual([
      ['vllm', 'granite-3.2'],
    ]);
    expect(second.map((model) => [model.backend, model.id])).toEqual([
      ['vllm', 'granite-3.2'],
    ]);
    expect(third.map((model) => [model.backend, model.id])).toEqual([
      ['vllm', 'granite-3.2'],
    ]);
    expect(fourth.map((model) => [model.backend, model.id])).toEqual([
      ['vllm', 'granite-3.2'],
    ]);
  });

  test('resolveOllamaApiBase with trailing slash strips it', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);
    const discovery = await importFreshDiscovery(homeDir);

    expect(discovery.resolveOllamaApiBase('http://host:11434/')).toBe(
      'http://host:11434',
    );
  });

  test('resolveOllamaApiBase with no argument returns default', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);
    const discovery = await importFreshDiscovery(homeDir);

    const result = discovery.resolveOllamaApiBase();
    expect(result).toBe('http://127.0.0.1:11434');
  });

  test('resolveOllamaApiBase with /v1 suffix strips it', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);
    const discovery = await importFreshDiscovery(homeDir);

    expect(discovery.resolveOllamaApiBase('http://host:11434/v1')).toBe(
      'http://host:11434',
    );
  });

  test('resolveOllamaApiBase with /V1 suffix (case-insensitive) strips it', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);
    const discovery = await importFreshDiscovery(homeDir);

    expect(discovery.resolveOllamaApiBase('http://host:11434/V1')).toBe(
      'http://host:11434',
    );
  });

  test('discoverOllamaModels caps results at maxModels limit', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = true;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = false;
      config.local.discovery.maxModels = 2;
    });
    const discovery = await importFreshDiscovery(homeDir);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.endsWith('/api/tags')) {
          return new Response(
            JSON.stringify({
              models: [
                { name: 'model-a', details: {}, size: 1 },
                { name: 'model-b', details: {}, size: 2 },
                { name: 'model-c', details: {}, size: 3 },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (input.endsWith('/api/show')) {
          return new Response(
            JSON.stringify({ model_info: { 'llama.context_length': 4096 } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected URL: ${input}`);
      }),
    );

    const models = await discovery.discoverAllLocalModels({ force: true });

    expect(models).toHaveLength(2);
    expect(models.map((m) => m.id)).toEqual(['model-a', 'model-b']);
  });

  test('discoverOllamaModels detects reasoning models by id pattern', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = true;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = false;
      config.local.discovery.maxModels = 10;
    });
    const discovery = await importFreshDiscovery(homeDir);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.endsWith('/api/tags')) {
          return new Response(
            JSON.stringify({
              models: [
                { name: 'deepseek-r1', details: {}, size: 1 },
                { name: 'reasoning-model', details: {}, size: 2 },
                { name: 'qwen-think', details: {}, size: 3 },
                { name: 'llama3.2', details: {}, size: 4 },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (input.endsWith('/api/show')) {
          return new Response(
            JSON.stringify({ model_info: { 'llama.context_length': 4096 } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected URL: ${input}`);
      }),
    );

    const models = await discovery.discoverAllLocalModels({ force: true });

    expect(models.find((m) => m.id === 'deepseek-r1')?.isReasoning).toBe(true);
    expect(models.find((m) => m.id === 'reasoning-model')?.isReasoning).toBe(
      true,
    );
    expect(models.find((m) => m.id === 'qwen-think')?.isReasoning).toBe(true);
    expect(models.find((m) => m.id === 'llama3.2')?.isReasoning).toBe(false);
  });

  test('discoverVllmModels omits Authorization header when apiKey is empty', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = true;
      config.local.backends.vllm.baseUrl = 'http://127.0.0.1:8000/v1';
      config.local.backends.vllm.apiKey = '';
    });
    const discovery = await importFreshDiscovery(homeDir);

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ id: 'mistral-7b' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await discovery.discoverAllLocalModels({ force: true });
    expect(
      (fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.headers,
    ).toEqual({});
  });

  test('discoverAllLocalModels caches discovered names for prefixed selection', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = true;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = false;
    });
    const discovery = await importFreshDiscovery(homeDir);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input.endsWith('/api/tags')) {
          return new Response(
            JSON.stringify({
              models: [{ name: 'llama3.2', details: {}, size: 1 }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (input.endsWith('/api/show')) {
          const body = JSON.parse(String(init?.body || '{}')) as Record<
            string,
            string
          >;
          return new Response(
            JSON.stringify({
              model_info: {
                'llama.context_length':
                  body.model === 'llama3.2' ? 16_384 : 8_192,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected URL: ${input}`);
      }),
    );

    await discovery.discoverAllLocalModels();

    expect(discovery.getDiscoveredLocalModelNames()).toEqual([
      'ollama/llama3.2',
    ]);
    expect(discovery.getLocalModelInfo('llama3.2')).toMatchObject({
      backend: 'ollama',
      contextWindow: 16_384,
    });
  });
});

test.each([true, false])(
  'refreshes invalidated discovery immediately when online=%s, ignoring an older in-flight probe',
  async (online) => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.local.backends.ollama.enabled = false;
      config.local.backends.lmstudio.enabled = false;
      config.local.backends.vllm.enabled = false;
      config.local.endpoints = [
        {
          name: 'mac-mlx',
          type: 'mlx',
          enabled: true,
          baseUrl: 'http://127.0.0.1:8321/v1',
          apiKey: 'test-key',
          models: ['spark-x2.5-4b'],
        },
      ];
    });
    const discovery = await importFreshDiscovery(homeDir);
    const response = (ready: boolean) =>
      new Response(
        JSON.stringify({
          data: ready
            ? [{ id: 'spark-x2.5-4b', context_length: 40960, max_tokens: 2048 }]
            : [],
        }),
        { status: 200 },
      );
    let finishOld!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(!online))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValueOnce(response(online));
    vi.stubGlobal('fetch', fetchMock);
    await discovery.discoverAllLocalModels();
    const oldProbe = discovery.discoverAllLocalModels({ force: true });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    discovery.invalidateLocalModelDiscovery();
    const fresh = await discovery.discoverAllLocalModels();
    expect(fresh).toHaveLength(online ? 1 : 0);
    finishOld(response(!online));
    expect(await oldProbe).toEqual(fresh);
    expect(await discovery.discoverAllLocalModels()).toEqual(fresh);
    expect(Boolean(discovery.getLocalModelInfo('mac-mlx/spark-x2.5-4b'))).toBe(
      online,
    );
    expect(discovery.getLocalModelInfo('other-mac/spark-x2.5-4b')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  },
);
