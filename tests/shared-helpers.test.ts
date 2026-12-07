import { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
import { errorMessage } from '@hybridclaw/shared/errors';
import { parseJsonObject } from '@hybridclaw/shared/json';
import { sleep } from '@hybridclaw/shared/sleep';
import { truncateInline } from '@hybridclaw/shared/text';
import { describe, expect, it, vi } from 'vitest';

describe('parseJsonObject', () => {
  it.each([
    ['{"a":1}', { a: 1 }],
    [' {"a":1} ', { a: 1 }],
    ['{}', {}],
    ['[1]', null],
    ['1', null],
    ['null', null],
    ['"x"', null],
    ['{bad', null],
    ['', null],
    [undefined, null],
    [{ a: 1 }, null],
  ])('%j → %j', (input, expected) => {
    expect(parseJsonObject(input)).toEqual(expected);
  });
});

describe('errorMessage', () => {
  it.each([
    [new Error(' boom '), 'boom'],
    [new Error(''), 'Error'],
    [new TypeError('   '), 'TypeError'],
    ['plain', 'plain'],
    [undefined, 'undefined'],
    [42, '42'],
  ])('%s → %j', (input, expected) => {
    expect(errorMessage(input)).toBe(expected);
  });
});

describe('normalizeBaseUrl', () => {
  it.each([
    [' https://example.com/// ', 'https://example.com'],
    ['https://example.com/v1/', 'https://example.com/v1'],
    ['https://example.com', 'https://example.com'],
    ['/', ''],
    ['  ', ''],
  ])('%j → %j', (input, expected) => {
    expect(normalizeBaseUrl(input)).toBe(expected);
  });
});

describe('truncateInline', () => {
  it.each([
    ['  a \n\t b  ', 10, 'a b'],
    ['abcdef', 6, 'abcdef'],
    ['abcdefg', 6, 'abcde…'],
    ['abc  def', 5, 'abc…'],
    ['abc', 1, '…'],
    ['abc', 0, ''],
  ])('%j at %i → %j', (input, maxChars, expected) => {
    const result = truncateInline(input, maxChars);
    expect(result).toBe(expected);
    expect(result.length).toBeLessThanOrEqual(Math.max(0, maxChars));
  });
});

describe('sleep', () => {
  it('resolves early, without rejecting, when the signal aborts', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const done = vi.fn();
      const pending = sleep(60_000, controller.signal).then(done);
      controller.abort();
      await pending;
      expect(done).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
