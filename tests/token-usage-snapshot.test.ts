import {
  createTokenUsageStats,
  primaryTokenUsage,
  validateTokenUsage,
} from '@hybridclaw/shared/token-usage';
import { expect, test } from 'vitest';
import {
  accumulateApiUsage,
  recordPerformanceSample,
} from '../container/src/token-usage.js';
import { isContainerOutput } from '../src/infra/ipc-output-validation.js';

const sample = {
  promptTokens: 20,
  completionTokens: 2,
  totalTokens: 22,
  durationMs: 10,
};
const output = { status: 'error', result: null, toolsUsed: [] };

test('retains per-call cache evidence through IPC and recovery', () => {
  const stats = createTokenUsageStats();
  recordPerformanceSample(stats, sample, {
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 20 },
  });
  recordPerformanceSample(stats, sample, { cache_read_input_tokens: 18 });
  recordPerformanceSample(stats, sample, undefined);
  const normalized = validateTokenUsage(stats);
  expect(normalized.performanceSamples).toEqual([
    { ...sample, cacheReadTokens: 0, cacheWriteTokens: 20 },
    { ...sample, cacheReadTokens: 18 },
    sample,
  ]);
  expect(isContainerOutput({ ...output, tokenUsage: normalized })).toBe(true);
});

test('normalizes available totals and copies cache and performance evidence', () => {
  const stats = {
    ...createTokenUsageStats(),
    apiUsageAvailable: true,
    apiPromptTokens: 20,
    apiCompletionTokens: 2,
    apiCacheUsageAvailable: true,
    apiCacheReadTokens: 4,
    estimatedPromptTokens: 30,
    estimatedCompletionTokens: 3,
    performanceSamples: [{ ...sample, firstTextDeltaMs: 1 }],
  };
  const normalized = validateTokenUsage(stats);
  expect(normalized).toMatchObject({
    apiTotalTokens: 22,
    estimatedTotalTokens: 33,
    apiCacheReadTokens: 4,
  });
  stats.performanceSamples[0].durationMs = 999;
  expect(normalized.performanceSamples?.[0].durationMs).toBe(10);
  expect(isContainerOutput({ ...output, tokenUsage: normalized })).toBe(true);
});

test('accepts snapshots without optional timing samples without inventing reported API usage', () => {
  const stats = createTokenUsageStats();
  delete stats.performanceSamples;
  expect(isContainerOutput({ ...output, tokenUsage: stats })).toBe(true);
  expect(validateTokenUsage(stats)).toMatchObject({
    apiUsageAvailable: false,
    apiCacheUsageAvailable: false,
  });
  expect(validateTokenUsage(stats)).not.toHaveProperty('apiReasoningTokens');
});

test('preserves reported reasoning tokens in worker snapshots and primary call totals', () => {
  const stats = createTokenUsageStats();
  stats.modelUsage = [7, 0, 3].map((reasoningTokens, index) => {
    const usage = {
      prompt_tokens: 20,
      completion_tokens: 10,
      total_tokens: 30,
      completion_tokens_details: { reasoning_tokens: reasoningTokens },
    };
    const callStats = { ...createTokenUsageStats(), modelCalls: 1 };
    accumulateApiUsage(callStats, { usage });
    accumulateApiUsage(stats, { usage });
    stats.modelCalls++;
    return {
      model: 'test-model',
      ...(index === 2 ? { task: 'auxiliary' } : {}),
      status: 'success',
      durationMs: 1,
      usage: callStats,
    };
  });

  const recovered = validateTokenUsage(stats);
  expect(recovered.apiReasoningTokens).toBe(10);
  expect(recovered.modelUsage?.[1].usage.apiReasoningTokens).toBe(0);
  expect(primaryTokenUsage(recovered)).toMatchObject({
    apiCompletionTokens: 20,
    apiReasoningTokens: 7,
    apiTotalTokens: 60,
  });
  expect(isContainerOutput({ ...output, tokenUsage: recovered })).toBe(true);
  expect(() =>
    validateTokenUsage({ ...stats, apiReasoningTokens: 9 }),
  ).toThrow();
});

test.each([
  ['missing counter', { modelCalls: undefined }],
  ['nonfinite count', { modelCalls: Number.POSITIVE_INFINITY }],
  ['negative cache', { apiCacheReadTokens: -1 }],
  ['fractional tokens', { apiCompletionTokens: 1.5 }],
  ['invalid reasoning tokens', { apiReasoningTokens: -1 }],
  ['invalid cache availability', { apiCacheUsageAvailable: 'true' }],
  [
    'overflowing estimate',
    {
      estimatedPromptTokens: Number.MAX_SAFE_INTEGER,
      estimatedCompletionTokens: 1,
    },
  ],
  [
    'overflowing API total',
    {
      apiUsageAvailable: true,
      apiPromptTokens: Number.MAX_SAFE_INTEGER,
      apiCompletionTokens: 1,
      apiTotalTokens: 0,
    },
  ],
  [
    'negative read',
    { performanceSamples: [{ ...sample, cacheReadTokens: -1 }] },
  ],
  [
    'invalid write',
    { performanceSamples: [{ ...sample, cacheWriteTokens: 1.5 }] },
  ],
  ['invalid samples', { performanceSamples: {} }],
  ['invalid sample', { performanceSamples: [null] }],
  [
    'fractional timing',
    { performanceSamples: [{ ...sample, durationMs: 0.5 }] },
  ],
  [
    'missing sample counter',
    { performanceSamples: [{ ...sample, promptTokens: undefined }] },
  ],
  [
    'invalid first delta',
    { performanceSamples: [{ ...sample, firstTextDeltaMs: -1 }] },
  ],
])('worker IPC and recovery reject %s', (_label, fields) => {
  const stats = { ...createTokenUsageStats(), ...fields };
  expect(() => validateTokenUsage(stats)).toThrow();
  expect(isContainerOutput({ ...output, tokenUsage: stats })).toBe(false);
});
