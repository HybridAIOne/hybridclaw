import { expect, test } from 'vitest';

import {
  isMcpToolVisibleTo,
  parseMcpAppArtifact,
  parseMcpAppViewContexts,
  readMcpToolUi,
} from '../packages/shared/src/mcp-apps.js';

test.each([
  [{ ui: { resourceUri: 'ui://a/b' } }, { resourceUri: 'ui://a/b' }],
  [{ 'ui/resourceUri': 'ui://a/b' }, { resourceUri: 'ui://a/b' }],
  [{ ui: { visibility: ['app'] } }, { visibility: ['app'] }],
  [
    { ui: { resourceUri: 'ui://a/b', visibility: ['model', 'app'] } },
    { resourceUri: 'ui://a/b', visibility: ['model', 'app'] },
  ],
  [{ ui: { resourceUri: 'https://evil.example/x' } }, undefined],
  [{ ui: { visibility: ['everyone'] } }, undefined],
  [{ ui: { visibility: 'app' } }, undefined],
  [{ other: true }, undefined],
  [undefined, undefined],
])('reads what a tool declares for views from %j', (meta, ui) => {
  expect(readMcpToolUi(meta)).toEqual(ui);
});

test('a tool that names no audience is for the model and for views', () => {
  expect(isMcpToolVisibleTo(undefined, 'model')).toBe(true);
  expect(isMcpToolVisibleTo({ resourceUri: 'ui://a/b' }, 'app')).toBe(true);
  expect(isMcpToolVisibleTo({ visibility: ['app'] }, 'model')).toBe(false);
  expect(isMcpToolVisibleTo({ visibility: ['model'] }, 'app')).toBe(false);
  expect(isMcpToolVisibleTo({ visibility: [] }, 'app')).toBe(false);
});

const artifact = {
  server: 'weather',
  tool: 'show_forecast',
  resourceUri: 'ui://weather/forecast.html',
  arguments: { city: 'Berlin' },
  result: {
    content: [{ type: 'text', text: '12 °C' }],
    structuredContent: { celsius: 12 },
    _meta: { viewState: 'day' },
  },
};

test('reads an app artifact, filling what is optional', () => {
  expect(parseMcpAppArtifact(artifact)).toEqual(artifact);
  expect(
    parseMcpAppArtifact({
      server: 'weather',
      tool: 'show_forecast',
      resourceUri: 'ui://weather/forecast.html',
      result: {},
    }),
  ).toEqual({
    server: 'weather',
    tool: 'show_forecast',
    resourceUri: 'ui://weather/forecast.html',
    arguments: {},
    result: { content: [] },
  });
});

test.each([
  ['no result', { ...artifact, result: undefined }],
  ['no server', { ...artifact, server: '' }],
  ['no tool', { ...artifact, tool: 7 }],
  [
    'a view that is not a ui:// resource',
    { ...artifact, resourceUri: 'https://evil.example' },
  ],
  ['something that is not an object', 'artifact'],
])('an app artifact with %s is not one', (_label, value) => {
  expect(parseMcpAppArtifact(value)).toBeNull();
});

const VIEW = { server: 'shop', tool: 'show', resourceUri: 'ui://shop/a.html' };

test('reads the contexts a turn came with, leaving out what is empty', () => {
  expect(parseMcpAppViewContexts(undefined)).toEqual([]);
  expect(parseMcpAppViewContexts([])).toEqual([]);
  expect(
    parseMcpAppViewContexts([
      { ...VIEW, text: 'Selected: kettle', structuredContent: {}, more: 1 },
      { ...VIEW, structuredContent: { selected: 42 } },
    ]),
  ).toEqual([
    { ...VIEW, text: 'Selected: kettle', structuredContent: {} },
    { ...VIEW, structuredContent: { selected: 42 } },
  ]);
});

test.each([
  ['not a list', { ...VIEW, text: 'a' }],
  ['more than four views', Array(5).fill({ ...VIEW, text: 'a' })],
  ['no server', [{ ...VIEW, server: '', text: 'a' }]],
  ['a server name too long', [{ ...VIEW, server: 'a'.repeat(201), text: 'a' }]],
  ['a tool that is not text', [{ ...VIEW, tool: 7, text: 'a' }]],
  [
    'a view that is not ui://',
    [{ ...VIEW, resourceUri: 'https://x', text: 'a' }],
  ],
  ['text that is not text', [{ ...VIEW, text: ['a'] }]],
  ['structured content that is a list', [{ ...VIEW, structuredContent: [1] }]],
  ['neither text nor structured content', [VIEW]],
  ['only an empty text', [{ ...VIEW, text: '' }]],
  [
    'too large',
    [
      {
        ...VIEW,
        text: 'a'.repeat(7990),
        structuredContent: { k: 'b'.repeat(4) },
      },
    ],
  ],
  ['one bad entry among good ones', [{ ...VIEW, text: 'a' }, null]],
])('refuses a context field with %s', (_name, value) => {
  expect(parseMcpAppViewContexts(value)).toBeNull();
});

test('takes a context of exactly the largest size', () => {
  const text = 'a'.repeat(8000 - '{"k":1}'.length);
  expect(
    parseMcpAppViewContexts([{ ...VIEW, text, structuredContent: { k: 1 } }]),
  ).toHaveLength(1);
});
