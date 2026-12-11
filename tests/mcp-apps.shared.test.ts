import { expect, test } from 'vitest';

import {
  isMcpToolVisibleTo,
  parseMcpAppArtifact,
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
  ['a view that is not a ui:// resource', { ...artifact, resourceUri: 'https://evil.example' }],
  ['something that is not an object', 'artifact'],
])('an app artifact with %s is not one', (_label, value) => {
  expect(parseMcpAppArtifact(value)).toBeNull();
});
