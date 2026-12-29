import { buildMcpServerNamespaces } from '@hybridclaw/shared/mcp-tool-namespaces';
import { afterEach, expect, test, vi } from 'vitest';
import {
  parseMcpAppRequest,
  runMcpAppRequest,
} from '../src/mcp/app-requests.js';
import type { McpServerConfig } from '../src/types/models.js';
import {
  FORECAST_VIEW_HTML,
  FORECAST_VIEW_URI,
  MCP_APP_TOOLS,
  type McpAppServerOptions,
  startMcpAppServer,
} from './helpers/mcp-app-server.js';

const disabledTools = vi.hoisted(() => ({ names: [] as string[] }));

vi.mock('../src/config/runtime-config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config/runtime-config.js')>()),
  getRuntimeDisabledToolNames: () => new Set(disabledTools.names),
}));

const signIn = vi.hoisted(() => ({ hangs: false }));

vi.mock('../src/mcp/mcp-oauth.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../src/mcp/mcp-oauth.js')>();
  return {
    ...original,
    resolveMcpServersForRuntime: (
      ...given: Parameters<typeof original.resolveMcpServersForRuntime>
    ) =>
      signIn.hangs
        ? new Promise<never>(() => undefined)
        : original.resolveMcpServersForRuntime(...given),
  };
});

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  disabledTools.names = [];
  signIn.hangs = false;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function servers(
  name = 'weather',
  extra: Partial<McpServerConfig> = {},
  options: McpAppServerOptions = {},
) {
  const server = await startMcpAppServer(options);
  cleanups.push(server.close);
  return {
    server,
    servers: {
      [name]: { transport: 'http' as const, url: server.url, ...extra },
      local: { transport: 'stdio' as const, command: 'node' },
      off: { transport: 'http' as const, url: server.url, enabled: false },
    },
  };
}

function call(name: string, server = 'weather') {
  return {
    server,
    resourceUri: FORECAST_VIEW_URI,
    method: 'tools/call' as const,
    params: { name, arguments: { city: 'Berlin' } },
  };
}

test("reads a view's document from its server", async () => {
  const { servers: configured } = await servers();

  const result = await runMcpAppRequest(
    {
      server: 'weather',
      resourceUri: FORECAST_VIEW_URI,
      method: 'resources/read',
      params: { uri: FORECAST_VIEW_URI },
    },
    configured,
  );

  expect(result).toMatchObject({
    contents: [
      {
        uri: FORECAST_VIEW_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: FORECAST_VIEW_HTML,
        _meta: {
          ui: { csp: { connectDomains: ['https://api.weather.example'] } },
        },
      },
    ],
  });
});

test('a view calls a read-only tool, including one hidden from the model', async () => {
  const { servers: configured, server } = await servers();

  const result = await runMcpAppRequest(call('refresh_forecast'), configured);

  expect(result).toMatchObject({
    structuredContent: { city: 'Berlin', celsius: 12 },
  });
  expect(server.seen.at(-1)).toEqual({
    method: 'tools/call',
    params: { name: 'refresh_forecast', arguments: { city: 'Berlin' } },
  });
  // The connection was for this request alone: its session is ended with it.
  await vi.waitFor(() => expect(server.ended).toEqual(['session-1']));
  // Only the HybridAI server is told that a view asks.
  expect(server.headers.some((sent) => 'x-hybridai-views' in sent)).toBe(false);
});

// Answered as a failed call: 403 would read as a refused caller.
const REFUSED = {
  content: [
    {
      type: 'text',
      text: 'A view may only call read-only tools of its own server.',
    },
  ],
  isError: true,
};

test.each([
  ['a tool that writes', 'book_trip'],
  ['a tool that says it reads and destroys', 'clear_forecast'],
  ['a tool only the agent may call', 'agent_only_lookup'],
  ['a tool the server does not have', 'missing'],
])('a view may not call %s', async (_label, name) => {
  const { servers: configured, server } = await servers();

  await expect(runMcpAppRequest(call(name), configured)).resolves.toEqual(
    REFUSED,
  );
  expect(server.seen.some((request) => request.method === 'tools/call')).toBe(
    false,
  );
});

test("the operator's declaration decides what counts as read-only", async () => {
  const { servers: configured } = await servers('weather', {
    toolBehavior: {
      overrides: { book_trip: 'read-only', show_forecast: 'mutation' },
    },
  });

  await expect(
    runMcpAppRequest(call('book_trip'), configured),
  ).resolves.toMatchObject({ structuredContent: { city: 'Berlin' } });
  await expect(
    runMcpAppRequest(call('show_forecast'), configured),
  ).resolves.toEqual(REFUSED);
});

test.each(['local', 'off', 'unknown', 'constructor'])(
  'the %s server is not one a view can reach',
  async (name) => {
    const { servers: configured } = await servers();

    await expect(
      runMcpAppRequest(call('show_forecast', name), configured),
    ).rejects.toMatchObject({ statusCode: 404 });
  },
);

test('the operator can take a tool away from views as from the agent', async () => {
  const { servers: configured, server } = await servers();
  disabledTools.names = ['weather__refresh_*'];

  await expect(
    runMcpAppRequest(call('refresh_forecast'), configured),
  ).resolves.toEqual(REFUSED);
  await expect(
    runMcpAppRequest(call('show_forecast'), configured),
  ).resolves.toMatchObject({ structuredContent: { city: 'Berlin' } });
  expect(
    server.seen.filter((request) => request.method === 'tools/call'),
  ).toHaveLength(1);
});

// The worker names a server by every configured one, the disabled included.
test('a disabled tool is recognized by the name the agent knows it under', async () => {
  const { servers: configured } = await servers('my_app');
  const twins = {
    ...configured,
    'my app': { ...configured.my_app, enabled: false },
  };
  const namespace = buildMcpServerNamespaces(Object.keys(twins)).get('my_app');
  expect(namespace).not.toBe('my_app');
  disabledTools.names = [`${namespace}__refresh_forecast`];

  await expect(
    runMcpAppRequest(call('refresh_forecast', 'my_app'), twins),
  ).resolves.toEqual(REFUSED);
});

// That server lists every connector's tools and views under the connector's id.
test('the HybridAI server is told which view asks, in the names it lists', async () => {
  const view = 'ui://acme/weather/forecast.html';
  const { servers: configured, server } = await servers(
    'hybridai',
    {},
    {
      listTools: () => ({
        tools: MCP_APP_TOOLS.map((tool) => ({
          ...tool,
          name: `acme__${tool.name}`,
        })),
      }),
    },
  );
  const ask = (
    method: 'resources/read' | 'tools/call',
    params: Record<string, unknown>,
  ) =>
    runMcpAppRequest(
      { server: 'hybridai', resourceUri: view, method, params },
      configured,
    );

  await ask('tools/call', { name: 'refresh_forecast', arguments: {} });
  await ask('resources/read', {
    uri: view,
    // What a view writes here never stands in for the view it is.
    _meta: { 'hybridai/viewResource': 'ui://other/board.html' },
  });
  await ask('resources/read', { uri: 'ui://weather/details.html' });

  // Its connections say they are a view's, which that server counts apart.
  expect(server.headers.map((sent) => sent['x-hybridai-views'])).toEqual(
    server.headers.map(() => 'view'),
  );
  const mark = { 'hybridai/viewResource': view };
  expect(
    server.seen
      .filter((request) =>
        ['tools/call', 'resources/read'].includes(request.method),
      )
      .map((request) => request.params),
  ).toEqual([
    { name: 'acme__refresh_forecast', arguments: {}, _meta: mark },
    { uri: view, _meta: mark },
    { uri: 'ui://acme/weather/details.html', _meta: mark },
  ]);
});

test('finds a tool on a later page, and stops at a server that pages without end', async () => {
  const [first, ...rest] = MCP_APP_TOOLS;
  const paged = await servers(
    'weather',
    {},
    {
      listTools: (cursor) =>
        cursor ? { tools: rest } : { tools: [first], nextCursor: 'more' },
    },
  );
  const endless = await servers(
    'weather',
    {},
    {
      listTools: (cursor) => ({
        tools: [],
        nextCursor: String(Number(cursor ?? 0) + 1),
      }),
    },
  );
  const looping = await servers(
    'weather',
    {},
    { listTools: () => ({ tools: [], nextCursor: 'again' }) },
  );
  const listings = (server: typeof paged.server) =>
    server.seen.filter((request) => request.method === 'tools/list').length;

  await expect(
    runMcpAppRequest(call('refresh_forecast'), paged.servers),
  ).resolves.toMatchObject({ structuredContent: { city: 'Berlin' } });
  await expect(
    runMcpAppRequest(call('refresh_forecast'), endless.servers),
  ).resolves.toEqual(REFUSED);
  await expect(
    runMcpAppRequest(call('refresh_forecast'), looping.servers),
  ).resolves.toEqual(REFUSED);

  expect(listings(endless.server)).toBe(50);
  expect(listings(looping.server)).toBe(2);
});

test('an answer larger than 16 MiB is a failed request', async () => {
  const { servers: configured } = await servers(
    'weather',
    {},
    { viewHtml: 'x'.repeat(16 * 1024 * 1024 + 1) },
  );

  await expect(
    runMcpAppRequest(
      {
        server: 'weather',
        resourceUri: FORECAST_VIEW_URI,
        method: 'resources/read',
        params: { uri: FORECAST_VIEW_URI },
      },
      configured,
    ),
  ).rejects.toMatchObject({ statusCode: 502 });
});

test('a request the server cannot be asked is refused before it is reached', async () => {
  const { servers: configured, server } = await servers();
  const ask = (
    method: 'resources/read' | 'tools/call',
    params: Record<string, unknown>,
  ) =>
    runMcpAppRequest(
      { server: 'weather', resourceUri: FORECAST_VIEW_URI, method, params },
      configured,
    );

  for (const refused of [
    ask('resources/read', {}),
    ask('tools/call', { arguments: {} }),
    ask('tools/call', { name: 'show_forecast', arguments: 'Berlin' }),
  ]) {
    await expect(refused).rejects.toMatchObject({ statusCode: 400 });
  }
  expect(server.seen).toEqual([]);
});

test('a request whose caller is gone is given up', async () => {
  const { servers: configured, server } = await servers();

  await expect(
    runMcpAppRequest(call('show_forecast'), configured, AbortSignal.abort()),
  ).rejects.toMatchObject({ statusCode: 502 });
  expect(server.seen.some((request) => request.method === 'tools/call')).toBe(
    false,
  );
});

test("a caller that leaves while the server's sign-in is refreshed is not kept waiting", async () => {
  const { servers: configured, server } = await servers();
  signIn.hangs = true;
  const gone = new AbortController();

  const failed = expect(
    runMcpAppRequest(call('show_forecast'), configured, gone.signal),
  ).rejects.toMatchObject({ statusCode: 502 });
  gone.abort();

  await failed;
  expect(server.seen).toEqual([]);
});

test("a caller that leaves mid-request ends the request and the server's session", async () => {
  const { servers: configured, server } = await servers(
    'weather',
    {},
    { silent: 'tools/list' },
  );
  const gone = new AbortController();

  const asked = runMcpAppRequest(
    call('show_forecast'),
    configured,
    gone.signal,
  );
  const failed = expect(asked).rejects.toMatchObject({ statusCode: 502 });
  await vi.waitFor(() =>
    expect(server.seen.map((request) => request.method)).toContain(
      'tools/list',
    ),
  );
  gone.abort();

  await failed;
  await vi.waitFor(() => expect(server.ended).toEqual(['session-1']));
});

test('a server that never says the session ended is not waited for', async () => {
  const { servers: configured, server } = await servers(
    'weather',
    {},
    { silent: 'DELETE' },
  );

  const asked = performance.now();
  await expect(
    runMcpAppRequest(call('refresh_forecast'), configured),
  ).resolves.toMatchObject({ structuredContent: { city: 'Berlin' } });
  expect(performance.now() - asked).toBeLessThan(1_000);

  // Ending the session has 2 s of its own, then the runtime lets go.
  await vi.waitFor(() => expect(server.givenUp()).toBe(1), { timeout: 4_000 });
});

test('a session the server opened before connecting failed is ended too', async () => {
  const { servers: configured, server } = await servers(
    'weather',
    {},
    { protocolVersion: '1999-01-01' },
  );

  await expect(
    runMcpAppRequest(call('refresh_forecast'), configured),
  ).rejects.toMatchObject({ statusCode: 502 });

  await vi.waitFor(() => expect(server.ended).toEqual(['session-1']));
  expect(server.seen.map((request) => request.method)).toEqual(['initialize']);
});

test('a server that cannot be reached is a failed request, not a crash', async () => {
  await expect(
    runMcpAppRequest(call('show_forecast'), {
      weather: { transport: 'http', url: 'http://127.0.0.1:9/mcp' },
    }),
  ).rejects.toMatchObject({ statusCode: 502 });
});

test.each([
  ['no body', null],
  [
    'no server',
    { resourceUri: FORECAST_VIEW_URI, method: 'tools/call', params: {} },
  ],
  [
    'a view that is not a ui:// resource',
    { ...call('x'), resourceUri: 'https://evil.example' },
  ],
  ['another method', { ...call('x'), method: 'tools/list' }],
  ['params that are not an object', { ...call('x'), params: [] }],
])('rejects a request with %s', (_label, body) => {
  expect(() => parseMcpAppRequest(body)).toThrow(
    expect.objectContaining({ statusCode: 400 }),
  );
});
