import { beforeEach, expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeHome = useTempDir();
useCleanMocks({
  unstubAllEnvs: true,
  unstubAllGlobals: true,
  resetModules: true,
});

beforeEach(() => {
  vi.stubEnv('HOME', makeHome());
  vi.stubEnv('HYBRIDCLAW_DISABLE_CONFIG_WATCHER', '1');
  vi.stubEnv('HYBRIDAI_API_KEY', 'test-key');
});

test('enabling and disabling a local backend keeps explicit requests local across reloads', async () => {
  const { resolveModelProvider, resolveModelRuntimeCredentials } = await import(
    '../src/providers/factory.js'
  );
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.js'
  );
  const model = 'llamacpp/example';
  expect(resolveModelProvider(model)).toBe('llamacpp');
  await expect(resolveModelRuntimeCredentials({ model })).rejects.toThrow(
    /disabled/,
  );

  updateRuntimeConfig(({ local }) => {
    local.backends.llamacpp.enabled = true;
    local.backends.llamacpp.baseUrl = 'http://127.0.0.1:8082/v1';
  });
  await expect(
    resolveModelRuntimeCredentials({ model }),
  ).resolves.toMatchObject({
    provider: 'llamacpp',
    isLocal: true,
    baseUrl: 'http://127.0.0.1:8082/v1',
    apiKey: '',
  });

  updateRuntimeConfig(({ local }) => {
    local.backends.llamacpp.enabled = false;
  });
  expect(resolveModelProvider(model)).toBe('llamacpp');
  await expect(resolveModelRuntimeCredentials({ model })).rejects.toThrow(
    /disabled/,
  );
});

test('named llama.cpp endpoints use the active context and reject disabled names', async () => {
  const { resolveModelRuntimeCredentials } = await import(
    '../src/providers/factory.js'
  );
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.js'
  );
  const baseUrl = 'http://127.0.0.1:8083/v1';
  updateRuntimeConfig(({ local }) => {
    local.backends.llamacpp.enabled = false;
    local.endpoints = [
      { name: 'lab', type: 'llamacpp', enabled: true, baseUrl },
    ];
  });
  const fetchModels = vi.fn(async () =>
    Response.json({
      data: [
        {
          id: 'example',
          meta: { n_ctx: 262144, n_ctx_train: 1048576 },
          max_context_length: 1048576,
        },
        {
          id: 'invalid',
          meta: { n_ctx: -1, n_ctx_train: 1048576 },
          context_length: 8192,
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetchModels);
  const model = 'lab/example';
  await expect(
    resolveModelRuntimeCredentials({ model }),
  ).resolves.toMatchObject({
    provider: 'llamacpp',
    isLocal: true,
    baseUrl,
    contextWindow: 262144,
  });
  await expect(
    resolveModelRuntimeCredentials({ model: 'lab/invalid' }),
  ).resolves.toMatchObject({
    contextWindow: 8192,
  });
  expect(fetchModels).toHaveBeenCalledWith(
    `${baseUrl}/models`,
    expect.anything(),
  );
  await expect(
    resolveModelRuntimeCredentials({ model: 'llamacpp/example' }),
  ).rejects.toThrow(/disabled/);
  updateRuntimeConfig(({ local }) => {
    local.endpoints[0].enabled = false;
  });
  await expect(resolveModelRuntimeCredentials({ model })).rejects.toThrow(
    /Unknown provider prefix/,
  );
  expect(fetchModels).toHaveBeenCalledTimes(1);
});

test('named Ollama models use their own URL and model id with the default backend disabled', async () => {
  const { resolveModelRuntimeCredentials } = await import(
    '../src/providers/factory.js'
  );
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.js'
  );
  updateRuntimeConfig(({ local }) => {
    local.backends.ollama.enabled = false;
    local.endpoints = [
      {
        name: 'lab',
        type: 'ollama',
        enabled: true,
        baseUrl: 'http://127.0.0.1:11435/v1',
      },
    ];
  });
  await expect(
    resolveModelRuntimeCredentials({ model: 'lab/team/example' }),
  ).resolves.toMatchObject({
    provider: 'ollama',
    model: 'ollama/team/example',
    baseUrl: 'http://127.0.0.1:11435',
    isLocal: true,
  });
});

test('model diagnostics distinguish disabled, unprobed and unreachable local providers', async () => {
  const { diagnoseProviderForModels: diagnose } = await import(
    '../src/gateway/gateway-provider-service.js'
  );
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.js'
  );
  updateRuntimeConfig(({ local }) => {
    local.backends.ollama.enabled = true;
    local.backends.lmstudio.enabled = true;
    local.backends.llamacpp.enabled = false;
    local.backends.vllm.enabled = false;
    local.endpoints = [
      {
        name: 'lab',
        type: 'vllm',
        enabled: true,
        baseUrl: 'http://127.0.0.1:8000/v1',
      },
      {
        name: 'other',
        type: 'llamacpp',
        enabled: false,
        baseUrl: 'http://127.0.0.1:8081/v1',
      },
    ];
  });
  expect(diagnose('ollama', undefined)).toBeNull();
  expect(diagnose('lmstudio', undefined)).toBeNull();
  expect(diagnose('mlx', undefined)?.kind).toBe('disabled');
  expect(diagnose('llamacpp', undefined)?.kind).toBe('disabled');
  expect(diagnose('vllm', undefined)).toBeNull();
  updateRuntimeConfig(({ local }) => {
    local.backends.llamacpp.enabled = true;
  });
  expect(
    diagnose('llamacpp', { llamacpp: { kind: 'local', reachable: true } }),
  ).toBeNull();
  expect(
    diagnose('llamacpp', { llamacpp: { kind: 'local', reachable: false } })
      ?.kind,
  ).toBe('unreachable');
});
