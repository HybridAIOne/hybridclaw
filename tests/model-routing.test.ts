import { describe, expect, test } from 'vitest';
import {
  type ModelRoutingConfig,
  normalizeModelRoutingZone,
  resolveLadder,
} from '../src/providers/model-routing.js';

const config: ModelRoutingConfig = {
  enabled: true,
  tiers: [
    { name: 'economy', models: ['edge/small'] },
    {
      name: 'general',
      models: ['hai/medium', 'regional/medium'],
    },
    { name: 'advanced', models: ['cloud/frontier'] },
  ],
  defaultStart: 'general',
  escalationStickyTurns: 3,
};

const modelZones = {
  'edge/small': 'local',
  'hai/medium': 'hai',
  'regional/medium': 'region',
  'cloud/frontier': 'cloud',
} as const;

describe('resolveLadder', () => {
  test('returns no active ladder when routing is disabled', () => {
    expect(resolveLadder({ ...config, enabled: false })).toEqual({
      enabled: false,
      tiers: [],
      startTier: null,
      startIndex: -1,
      referenceModel: null,
      reason: 'disabled',
      exhausted: false,
    });
  });

  test('uses the configured default and highest allowed primary as reference', () => {
    const resolved = resolveLadder(config, { modelZones });

    expect(resolved.startTier).toBe('general');
    expect(resolved.startIndex).toBe(1);
    expect(resolved.referenceModel).toBe('cloud/frontier');
    expect(resolved.reason).toBe('default-start');
    expect(resolved.exhausted).toBe(false);
  });

  test('applies start, capability floor, and sticky floors in ladder order', () => {
    expect(
      resolveLadder(config, { startTier: 'economy', modelZones }).startTier,
    ).toBe('economy');
    expect(
      resolveLadder(config, {
        startTier: 'economy',
        minimumTier: 'general',
        modelZones,
      }),
    ).toMatchObject({ startTier: 'general', reason: 'minimum-tier' });
    expect(
      resolveLadder(config, {
        startTier: 'economy',
        stickyTier: 'advanced',
        modelZones,
      }),
    ).toMatchObject({ startTier: 'advanced', reason: 'sticky-tier' });
  });

  test('filters by sovereignty, skips empty rungs, and fails closed', () => {
    const sovereign = resolveLadder(config, {
      startTier: 'economy',
      maximumZone: 'hai',
      modelZones,
    });
    expect(sovereign.tiers.map((tier) => tier.name)).toEqual([
      'economy',
      'general',
    ]);
    expect(sovereign.tiers[1]?.models).toEqual(['hai/medium']);
    expect(sovereign.referenceModel).toBe('hai/medium');

    expect(
      resolveLadder(config, {
        startTier: 'advanced',
        maximumZone: 'hai',
        modelZones,
      }),
    ).toMatchObject({
      startTier: null,
      reason: 'no-eligible-models',
      exhausted: true,
    });
  });

  test('does not violate a floor when the maximum tier is lower', () => {
    expect(
      resolveLadder(config, {
        minimumTier: 'advanced',
        maximumTier: 'general',
        modelZones,
      }),
    ).toMatchObject({
      startTier: null,
      reason: 'no-eligible-models',
      exhausted: true,
    });
  });

  test('throws for context tier names outside the configured ladder', () => {
    expect(() =>
      resolveLadder(config, { startTier: 'hardcoded-name', modelZones }),
    ).toThrow('unknown routing tier');
  });
});

test('unknown zones default to cloud', () => {
  expect(normalizeModelRoutingZone(undefined)).toBe('cloud');
  expect(normalizeModelRoutingZone('unclassified')).toBe('cloud');
  expect(normalizeModelRoutingZone('HAI')).toBe('hai');
});

test('provider privacy classification distinguishes direct and HybridAI transport', async () => {
  const { configuredRemoteRoutingZone } = await import(
    '../src/providers/model-routing.js'
  );
  for (const model of [
    'hybridai/gpt-5.6-luna',
    'hybridai/openai/gpt-5.6-sol',
    'hybridai/anthropic/claude-sonnet-5',
    'hybridai/claude-opus-5',
  ]) {
    expect(configuredRemoteRoutingZone(model)).toBe('region');
  }
  for (const model of [
    'openai/gpt-5.6-sol',
    'openai-codex/gpt-5.6-sol',
    'anthropic/claude-sonnet-5',
    'openrouter/anthropic/claude-sonnet-5',
    'xai/grok',
  ]) {
    expect(configuredRemoteRoutingZone(model)).toBe('cloud');
  }
  expect(configuredRemoteRoutingZone('hybridai/unknown-model')).toBe('region');
  expect(
    configuredRemoteRoutingZone('haigpu1/Qwen/Qwen3.6-27B-FP8'),
  ).toBeNull();
});

test('Mistral direct and HybridAI are EU provider, but OpenRouter remains World', async () => {
  const { configuredRemoteRoutingZone } = await import(
    '../src/providers/model-routing.js'
  );
  expect(configuredRemoteRoutingZone('mistral/mistral-large-latest')).toBe(
    'eu-provider',
  );
  expect(
    configuredRemoteRoutingZone('hybridai/mistral/mistral-large-latest'),
  ).toBe('eu-provider');
  expect(
    configuredRemoteRoutingZone('openrouter/mistralai/mistral-large'),
  ).toBe('cloud');
});

test('HybridAI hosted Qwen and Gemma never fall back to World', async () => {
  const { configuredRemoteRoutingZone } = await import(
    '../src/providers/model-routing.js'
  );
  for (const id of [
    'hybridai/Qwen/Qwen3.6-27B-FP8',
    'hybridai/google/gemma-4-e4b-it',
    'hybridai/franconia/qwen-3.6-27b',
    'hybridai/franconia/gemma-4-26b',
  ])
    expect(configuredRemoteRoutingZone(id)).toBe('hai');
  expect(configuredRemoteRoutingZone('openrouter/qwen/qwen3.6-27b')).toBe(
    'cloud',
  );
});

test('a custom Mistral endpoint does not inherit the EU location', async () => {
  const { configuredRemoteRoutingZone } = await import(
    '../src/providers/model-routing.js'
  );
  expect(
    configuredRemoteRoutingZone(
      'mistral/mistral-5-nano',
      'https://example.com/v1',
    ),
  ).toBe('cloud');
  expect(configuredRemoteRoutingZone('hybridai/melious/glm-5.3-flash')).toBe(
    'eu-provider',
  );
});

test('only the persisted stock EU pair migrates to Mistral 5', async () => {
  const { normalizeFlavourConfig, FLAVOUR_MODELS, EU_BACKUP } = await import(
    '../src/routing/flavour-config.js'
  );
  const eu = {
    small: EU_BACKUP.nano,
    large: EU_BACKUP.flash,
    classifier: 'small',
  };
  expect(normalizeFlavourConfig({ eu }, 44).eu).toEqual(FLAVOUR_MODELS.eu);
  expect(normalizeFlavourConfig({ eu }, 45).eu).toEqual(eu);
  const custom = { ...eu, small: 'hybridai/melious/gemma-4-31b' };
  expect(normalizeFlavourConfig({ eu: custom }, 44).eu).toEqual(custom);
});
