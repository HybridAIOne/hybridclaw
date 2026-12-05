import {
  parseBooleanWithDefault,
  parseOptionalBoolean,
} from '@hybridclaw/shared/boolean-utils';
import { describe, expect, it } from 'vitest';

describe('parseOptionalBoolean', () => {
  it.each([
    [true, true],
    [false, false],
    [1, true],
    [0, false],
    ['true', true],
    [' YES ', true],
    ['on', true],
    ['y', true],
    ['1', true],
    ['false', false],
    ['No', false],
    ['off', false],
    ['0', false],
    ['', undefined],
    ['maybe', undefined],
    [null, undefined],
    [undefined, undefined],
    [2, undefined],
    [-1, undefined],
    [0.5, undefined],
    [Number.NaN, undefined],
    [{}, undefined],
  ])('%j → %j', (input, expected) => {
    expect(parseOptionalBoolean(input)).toBe(expected);
  });
});

describe('parseBooleanWithDefault', () => {
  it.each([
    ['yes', false, true],
    ['off', true, false],
    ['maybe', true, true],
    [undefined, false, false],
  ])('%j with fallback %j → %j', (input, fallback, expected) => {
    expect(parseBooleanWithDefault(input, fallback)).toBe(expected);
  });
});
