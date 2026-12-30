import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import {
  withMcpAppArtifact,
  withoutMcpAppArtifacts,
} from '../container/src/mcp/app-artifact.js';
import { McpClientManager } from '../container/src/mcp/client-manager.js';
import {
  FORECAST_VIEW_URI,
  startMcpAppServer,
} from './helpers/mcp-app-server.js';
import { useTempDir } from './test-utils.js';

// Before the hook below, so the directory outlives the server that writes to it.
const makeTempDir = useTempDir('hc-mcp-apps-');
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connectedManager() {
  const server = await startMcpAppServer();
  cleanups.push(server.close);
  const manager = new McpClientManager();
  cleanups.push(() => manager.shutdown());
  await manager.replaceClient('weather', {
    transport: 'http',
    url: server.url,
  });
  return { manager, server };
}

test('tells a remote server that views are shown', async () => {
  const { server } = await connectedManager();

  expect(
    server.seen.find((request) => request.method === 'initialize')?.params
      ?.capabilities,
  ).toEqual({
    extensions: {
      'io.modelcontextprotocol/ui': {
        mimeTypes: ['text/html;profile=mcp-app'],
      },
    },
  });
});

test('a file that a tool calls a view in its own output is not passed on', () => {
  const report = { path: 'out/report.pdf', mimeType: 'application/pdf' };

  expect(
    withoutMcpAppArtifacts([
      report,
      { path: 'x.json', mimeType: 'application/vnd.hybridai.mcp-app+json' },
      { path: 'y.json', mimeType: 'Application/Vnd.HybridAI.MCP-App+JSON' },
    ]),
  ).toEqual([report]);
});

// The gateway relays a view's requests to remote servers only.
test('a local server is not told that views are shown, and its calls carry none', async () => {
  const log = path.join(makeTempDir(), 'messages.jsonl');
  const manager = new McpClientManager();
  cleanups.push(() => manager.shutdown());
  await manager.replaceClient('local', {
    transport: 'stdio',
    command: process.execPath,
    args: [path.resolve('tests/fixtures/mcp-app-stdio-server.mjs'), log],
  });
  manager.setAppsRequested(true);

  const run = await manager.callToolDetailed('local__show_forecast', {});

  const [initialize] = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(initialize.params.capabilities).toEqual({});
  expect(run.output).toContain('12 °C in Berlin');
  expect(run.mcpApp).toBeUndefined();
});

test('never offers the model a tool only a view may call', async () => {
  const { manager } = await connectedManager();

  expect(
    manager.getAllToolDefinitions().map((tool) => tool.function.name),
  ).toEqual([
    'weather__show_forecast',
    'weather__book_trip',
    'weather__agent_only_lookup',
    'weather__clear_forecast',
  ]);
  expect(manager.isKnownTool('weather__refresh_forecast')).toBe(false);
});

test('a call with a view carries the call for a client that draws views', async () => {
  const { manager } = await connectedManager();
  manager.setAppsRequested(true);

  const run = await manager.callToolDetailed('weather__show_forecast', {
    city: 'Berlin',
  });

  expect(run.output).toContain('12 °C in Berlin');
  expect(run.mcpApp).toEqual({
    server: 'weather',
    tool: 'show_forecast',
    resourceUri: FORECAST_VIEW_URI,
    arguments: { city: 'Berlin' },
    result: {
      content: [{ type: 'text', text: '12 °C in Berlin' }],
      structuredContent: { city: 'Berlin', celsius: 12 },
      _meta: { viewState: 'day' },
    },
  });
});

test('a client that does not draw views gets the text result alone', async () => {
  const { manager } = await connectedManager();

  const run = await manager.callToolDetailed('weather__show_forecast', {});

  expect(run.output).toContain('12 °C in Berlin');
  expect(run.mcpApp).toBeUndefined();
});

test('a failed call has no view', async () => {
  const { manager } = await connectedManager();
  manager.setAppsRequested(true);

  const run = await manager.callToolDetailed('weather__book_trip', {
    fail: true,
  });

  expect(run.isError).toBe(true);
  expect(run.mcpApp).toBeUndefined();
});

const app = {
  server: 'weather',
  tool: 'show_forecast',
  resourceUri: FORECAST_VIEW_URI,
  arguments: { city: 'Berlin' },
  result: { content: [{ type: 'text', text: '12 °C' }] },
};

test('the call becomes one typed artifact file of the reply', () => {
  const written: Record<string, string> = {};

  const run = withMcpAppArtifact(
    { output: '12 °C', isError: false, mcpApp: app },
    (relativePath, contents) => {
      written[relativePath] = contents;
    },
  );

  const [relativePath] = Object.keys(written);
  expect(relativePath).toMatch(/^mcp-apps\/show-forecast-[a-f0-9]{8}\.json$/);
  expect(JSON.parse(written[relativePath])).toEqual(app);
  expect(run).toEqual({
    output: '12 °C',
    isError: false,
    artifacts: [
      {
        path: `/workspace/${relativePath}`,
        filename: 'show-forecast.json',
        mimeType: 'application/vnd.hybridai.mcp-app+json',
      },
    ],
  });
});

test.each([
  ['in characters', 'x'.repeat(1_048_576)],
  ['in bytes alone', 'ä'.repeat(600_000)],
])('a call too large %s to hand to a client keeps only its text', (_, blob) => {
  const run = withMcpAppArtifact(
    {
      output: 'big',
      isError: false,
      mcpApp: { ...app, arguments: { blob } },
    },
    () => {
      throw new Error('must not write');
    },
  );

  expect(run).toEqual({ output: 'big', isError: false });
});

test('a call whose artifact cannot be written is still a successful call', () => {
  const run = withMcpAppArtifact(
    { output: '12 °C', isError: false, mcpApp: app },
    () => {
      throw new Error('disk full');
    },
  );

  expect(run).toEqual({ output: '12 °C', isError: false });
});
