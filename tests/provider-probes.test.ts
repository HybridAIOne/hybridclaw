import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

function mockHybridAIAuth() {
  vi.doMock('../src/auth/hybridai-auth.js', () => ({
    getHybridAIAuthStatus: vi.fn(() => ({
      authenticated: true,
      apiKeyConfigured: true,
      apiKeySource: 'env',
    })),
  }));
}

test('probeHybridAI returns unreachable when model discovery fails', async () => {
  mockHybridAIAuth();
  const discoverHybridAIModels = vi.fn(async () => ['hybridai/gpt-6-luna']);
  vi.doMock('../src/providers/hybridai-discovery.js', () => ({
    discoverHybridAIModels,
    getHybridAIModelDiscoveryLastError: () =>
      'connect ECONNREFUSED 127.0.0.1:5000',
  }));

  const { probeHybridAI } = await import('../src/doctor/provider-probes.js');

  await expect(probeHybridAI()).resolves.toEqual({
    reachable: false,
    detail: 'connect ECONNREFUSED 127.0.0.1:5000',
  });
  expect(discoverHybridAIModels).toHaveBeenCalledWith({ force: true });
});

test('probeHybridAI reports the discovered model count', async () => {
  mockHybridAIAuth();
  vi.doMock('../src/providers/hybridai-discovery.js', () => ({
    discoverHybridAIModels: vi.fn(async () => ['a', 'b']),
    getHybridAIModelDiscoveryLastError: () => null,
  }));

  const { probeHybridAI } = await import('../src/doctor/provider-probes.js');

  await expect(probeHybridAI()).resolves.toMatchObject({
    reachable: true,
    modelCount: 2,
  });
});
