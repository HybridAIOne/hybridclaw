import { describe, expect, test, vi } from 'vitest';

// The container package has its own SDK copy; errors must come from the same
// module instance that client-manager.ts checks with instanceof.
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '../container/node_modules/@modelcontextprotocol/sdk/dist/esm/shared/protocol.js';
import {
  ErrorCode,
  McpError,
} from '../container/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js';
import { McpClientManager } from '../container/src/mcp/client-manager.js';
import {
  DEFER_LOADING_META,
  type McpClientHandle,
  type McpServerConfig,
} from '../container/src/mcp/types.js';
import { ToolCatalog } from '../container/src/tool-catalog.js';
import { leadingParallelRun } from '../container/src/tool-parallelism.js';
import type { ToolDefinition } from '../container/src/types.js';

function makeConfig(command: string): McpServerConfig {
  return {
    transport: 'stdio',
    command,
    enabled: true,
  };
}

function makeHandle(serverName: string, toolName: string): McpClientHandle {
  return {
    serverName,
    config: makeConfig('node'),
    client: {} as never,
    transport: {} as never,
    tools: [
      {
        serverName,
        originalName: toolName,
        name: `${serverName}__${toolName}`,
        description: '',
        inputSchema: {},
        kind: 'other',
      },
    ],
    listedAt: Date.now(),
    healthy: true,
  };
}

describe('McpClientManager tool namespacing', () => {
  test('reconnect changes future exposure while keeping the current request stable', () => {
    const manager = new McpClientManager();
    const internals = manager as unknown as ManagerInternals;
    const handle = makeHandle('mail', 'lookup');
    handle.tools[0].annotations = { readOnlyHint: true };
    handle.config.toolBehavior = { trustAnnotations: true };
    internals.configs.set('mail', handle.config);
    internals.clients.set('mail', handle);
    internals.rebuildToolIndex();
    const definitions = manager.getAllToolDefinitions();
    const deferred = new Set(['mail__lookup']);
    const catalog = () =>
      ToolCatalog.deferring(
        definitions,
        deferred,
        (name) => manager.getToolBehavior(name)?.parallelSafe === true,
      )!;
    const current = catalog();
    const offered = JSON.stringify(current.tools);
    expect(current.tools.map((tool) => tool.function.name)).toEqual([
      'mail__lookup',
    ]);
    handle.healthy = false;
    internals.rebuildToolIndex();
    expect(catalog().tools.map((tool) => tool.function.name)).toEqual([
      'tool_catalog',
    ]);
    expect(JSON.stringify(current.tools)).toBe(offered);
    handle.healthy = true;
    internals.rebuildToolIndex();
    expect(catalog().tools).toEqual(current.tools);
  });

  test('rejects malformed IPC declarations before connecting or changing config', async () => {
    const manager = new McpClientManager();
    const internals = manager as unknown as ManagerInternals;
    await expect(
      manager.replaceClient('mail', {
        ...makeConfig('node'),
        toolBehavior: { trustAnnotations: 'true' } as never,
      }),
    ).rejects.toThrow();
    expect(internals.configs.size).toBe(0);
    expect(internals.clients.size).toBe(0);
  });

  test('binds concurrency trust to the live handle and revokes it with discovery', () => {
    const manager = new McpClientManager();
    const internals = manager as unknown as ManagerInternals;
    const handle = makeHandle('mail', 'lookup');
    handle.tools[0].annotations = { readOnlyHint: true };
    internals.configs.set('mail', {
      ...makeConfig('node'),
      toolBehavior: { trustAnnotations: true },
    });
    internals.clients.set('mail', handle);
    internals.rebuildToolIndex();
    // A pending or failed replacement's config must not bless the old handle.
    expect(manager.getToolBehavior('mail__lookup')?.parallelSafe).toBe(false);
    handle.config.toolBehavior = { trustAnnotations: true };
    expect(manager.getToolBehavior('mail__lookup')?.parallelSafe).toBe(true);
    internals.configs.set('mail', makeConfig('node'));
    expect(manager.getToolBehavior('mail__lookup')?.parallelSafe).toBe(false);
    internals.configs.set('mail', {
      ...makeConfig('node'),
      toolBehavior: { trustAnnotations: true },
    });
    const calls = ['a', 'b'].map((id) => ({
      id,
      type: 'function' as const,
      function: { name: 'mail__lookup', arguments: '{}' },
    }));
    expect(
      leadingParallelRun(calls, (name) => manager.getToolBehavior(name)),
    ).toHaveLength(2);
    delete handle.config.toolBehavior;
    expect(
      leadingParallelRun(calls, (name) => manager.getToolBehavior(name)),
    ).toHaveLength(0);
    handle.healthy = false;
    internals.rebuildToolIndex();
    expect(manager.getToolBehavior('mail__lookup')).toBeUndefined();
  });

  test('keeps tool names unique when server names sanitize to the same segment', () => {
    const manager = new McpClientManager() as unknown as {
      configs: Map<string, McpServerConfig>;
      clients: Map<string, McpClientHandle>;
      toolIndex: Map<string, { serverName: string; toolName: string }>;
      rebuildToolIndex(): void;
      getAllToolDefinitions(): Array<{ function: { name: string } }>;
    };

    manager.configs.set('foo/bar', makeConfig('node'));
    manager.configs.set('foo bar', makeConfig('node'));
    manager.clients.set('foo/bar', makeHandle('foo/bar', 'list'));
    manager.clients.set('foo bar', makeHandle('foo bar', 'list'));

    manager.rebuildToolIndex();

    const names = manager
      .getAllToolDefinitions()
      .map((definition) => definition.function.name)
      .sort();

    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    expect(manager.toolIndex.size).toBe(2);
    expect(names.every((name) => name.startsWith('foo_bar_'))).toBe(true);
  });
});

describe('McpClientManager after a failed call', () => {
  test.each([
    ['an unannotated tool', undefined],
    ['a tool with no safety hints', {}],
    ['an untrusted read', { readOnlyHint: true }],
    ['an idempotent write', { readOnlyHint: false, idempotentHint: true }],
    ['a write', { readOnlyHint: false }],
    ['an additive write', { destructiveHint: false }],
    ['a tool with only an idempotency hint', { idempotentHint: true }],
  ] as const)(
    'reconnects without replaying %s',
    async (_label, annotations) => {
      const callTool = vi.fn().mockRejectedValue(new Error('socket hang up'));
      const handle = makeHandle('mail', 'send');
      handle.client = { callTool } as never;
      handle.tools[0].annotations = annotations;
      const manager = managerWith(handle);
      const rebuildClient = vi.fn(async () => {
        const restored = makeHandle('mail', 'send');
        restored.client = handle.client;
        restored.tools[0].annotations = annotations;
        manager.clients.set('mail', restored);
        manager.rebuildToolIndex();
      });
      manager.rebuildClient = rebuildClient;

      await expect(manager.callToolDetailed('mail__send', {})).rejects.toThrow(
        'socket hang up',
      );
      expect(callTool).toHaveBeenCalledOnce();
      // Without the reconnect the server would keep no tools after one failure.
      expect(rebuildClient).toHaveBeenCalledOnce();
    },
  );

  const read = { readOnlyHint: true };
  const write = { readOnlyHint: false };
  test.each([
    ['unchanged read', read, read, 2],
    ['missing tool', read, null, 1],
    ['changed server', read, read, 1],
    ['revoked trust', read, read, 1],
    ['write after reconnect', read, write, 1],
    ['conflicting hints', read, { ...read, destructiveHint: true }, 1],
    ['non-idempotent read', read, { ...read, idempotentHint: false }, 1],
    ['write before reconnect', write, read, 1],
    ['boost answer', read, read, 1],
  ] as const)(
    'checks both connections for %s',
    async (scenario, before, after, sends) => {
      const callTool = vi.fn().mockRejectedValue(new Error('response lost'));
      const first = makeHandle('hybridai', 'lookup');
      const next = makeHandle('hybridai', 'lookup');
      for (const handle of [first, next]) {
        handle.config.toolBehavior = { trustAnnotations: true };
        handle.client = { callTool } as never;
      }
      first.tools[0].annotations = before;
      if (after) next.tools[0].annotations = after;
      else next.tools = [];
      if (scenario === 'changed server') next.config.command = 'other';
      const manager = managerWith(first);
      manager.configs.set('hybridai', first.config);
      const reconnect = vi.fn(async () => {
        manager.configs.set(
          'hybridai',
          scenario === 'revoked trust' ? makeConfig('node') : next.config,
        );
        manager.clients.set('hybridai', next);
        manager.rebuildToolIndex();
      });
      manager.rebuildClient = reconnect;
      const boost =
        scenario === 'boost answer'
          ? { offer: 'example', use: true }
          : undefined;
      await expect(
        manager.callToolDetailed('hybridai__lookup', {}, boost),
      ).rejects.toThrow('response lost');
      expect(callTool).toHaveBeenCalledTimes(sends);
      expect(reconnect).toHaveBeenCalledOnce();
    },
  );
});

type ManagerInternals = {
  configs: Map<string, McpServerConfig>;
  clients: Map<string, McpClientHandle>;
  rebuildToolIndex(): void;
  rebuildClient(name: string, failed: McpClientHandle): Promise<void>;
  connectClient(name: string, config: McpServerConfig): Promise<void>;
  runWithLock(name: string, operation: () => Promise<void>): Promise<void>;
  attachTransportHandlers(
    name: string,
    transport: { onerror?: (error: unknown) => void; onclose?: () => void },
  ): void;
  isKnownTool(name: string): boolean;
  callToolDetailed: McpClientManager['callToolDetailed'];
};

function managerWith(handle: McpClientHandle): ManagerInternals {
  const manager = new McpClientManager() as unknown as ManagerInternals;
  manager.configs.set(handle.serverName, makeConfig('node'));
  manager.clients.set(handle.serverName, handle);
  manager.rebuildToolIndex();
  return manager;
}

describe('McpClientManager tool relisting', () => {
  const sdkTool = (name: string) => ({
    name,
    inputSchema: { type: 'object' as const },
  });

  test('lists a server again once its tools are a minute old', async () => {
    const listTools = vi.fn().mockResolvedValue({
      tools: [sdkTool('lookup'), sdkTool('search_items')],
    });
    const stale = makeHandle('hybridai', 'lookup');
    stale.client = { listTools } as never;
    stale.listedAt = Date.now() - 60_000;
    const fresh = makeHandle('mail', 'send');
    const freshList = vi.fn();
    fresh.client = { listTools: freshList } as never;
    const manager = managerWith(stale);
    manager.configs.set('mail', makeConfig('node'));
    manager.clients.set('mail', fresh);
    manager.rebuildToolIndex();

    await (manager as unknown as McpClientManager).relistStaleTools();

    expect(manager.isKnownTool('hybridai__search_items')).toBe(true);
    expect(stale.listedAt).toBeGreaterThan(Date.now() - 1_000);
    expect(freshList).not.toHaveBeenCalled();
  });

  test('keeps the tools a server had when listing fails, until the next interval', async () => {
    const listTools = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const handle = makeHandle('hybridai', 'lookup');
    handle.client = { listTools } as never;
    handle.listedAt = Date.now() - 60_000;
    const manager = managerWith(handle);
    const relist = () =>
      (manager as unknown as McpClientManager).relistStaleTools();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await relist();
    await relist();

    expect(manager.isKnownTool('hybridai__lookup')).toBe(true);
    expect(listTools).toHaveBeenCalledOnce();
  });
});

describe('McpClientManager call timeout', () => {
  test('passes its tool-call timeout instead of the SDK default', async () => {
    const callTool = vi.fn().mockResolvedValue({ content: [] });
    const handle = makeHandle('mail', 'send');
    handle.client = { callTool } as never;

    await managerWith(handle).callToolDetailed('mail__send', {});

    const options = callTool.mock.calls[0]?.[2] as { timeout?: number };
    expect(options?.timeout).toBeGreaterThan(DEFAULT_REQUEST_TIMEOUT_MSEC);
  });
});

describe('McpClientManager boost handshake', () => {
  const offer = {
    id: 'offer1',
    category: 'image',
    modelName: 'Flux 2 Pro',
    available: 2,
  };
  const offering = () =>
    vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'Waiting for the user.' }],
      _meta: { 'hybridai/boostOffer': offer },
    });

  test('only HybridAI calls say they can ask, beside the model’s arguments', async () => {
    const args = { prompt: 'fox', _meta: { 'hybridai/boost': { use: true } } };
    const hybridai = makeHandle('hybridai', 'image_generate');
    const hybridaiCall = offering();
    hybridai.client = { callTool: hybridaiCall } as never;
    const mail = makeHandle('mail', 'image_generate');
    const mailCall = offering();
    mail.client = { callTool: mailCall } as never;

    const offered = await managerWith(hybridai).callToolDetailed(
      'hybridai__image_generate',
      args,
    );
    const plain = await managerWith(mail).callToolDetailed(
      'mail__image_generate',
      args,
    );

    expect(hybridaiCall.mock.calls[0]?.[0]).toEqual({
      name: 'image_generate',
      arguments: args,
      _meta: { 'hybridai/boostOffers': true },
    });
    expect(offered).toMatchObject({ boostOffer: offer });
    expect(mailCall.mock.calls[0]?.[0]).toEqual({
      name: 'image_generate',
      arguments: args,
    });
    expect(plain).not.toHaveProperty('boostOffer');
  });

  test('an answered call is final, even when it offers again', async () => {
    const handle = makeHandle('hybridai', 'image_generate');
    const callTool = offering();
    handle.client = { callTool } as never;

    const result = await (
      managerWith(handle) as unknown as McpClientManager
    ).callToolDetailed(
      'hybridai__image_generate',
      {},
      {
        offer: 'offer1',
        use: false,
      },
    );

    expect(callTool.mock.calls[0]?.[0]._meta).toEqual({
      'hybridai/boostOffers': true,
      'hybridai/boost': { offer: 'offer1', use: false },
    });
    expect(result).toEqual({ output: 'Waiting for the user.', isError: false });
  });
});

describe('McpClientManager when the server answers with an error', () => {
  test.each([
    [true, 'NOT_FOUND', 'NOT_FOUND'],
    [true, 'not a code', undefined],
    [false, 'NOT_FOUND', undefined],
  ])(
    'a result with isError %s and code %s fails with %s',
    async (isError, code, expected) => {
      const handle = makeHandle('hybridai', 'search');
      handle.client = {
        callTool: vi.fn().mockResolvedValue({
          isError,
          content: [{ type: 'text', text: 'Mailbox not found.' }],
          _meta: { 'hybridai/errorCode': code },
        }),
      } as never;

      const result = await managerWith(handle).callToolDetailed(
        'hybridai__search',
        {},
      );

      expect(result.errorCode).toBe(expected);
    },
  );

  test.each([
    ErrorCode.InvalidParams,
    ErrorCode.InternalError,
    ErrorCode.MethodNotFound,
  ])(
    'keeps the server and does not resend after JSON-RPC error %i',
    async (code) => {
      const callTool = vi
        .fn()
        .mockRejectedValue(new McpError(code, 'rejected by the server'));
      const handle = makeHandle('mail', 'send');
      handle.client = { callTool } as never;
      const manager = managerWith(handle);
      const rebuildClient = vi.fn(async () => {});
      manager.rebuildClient = rebuildClient;

      await expect(manager.callToolDetailed('mail__send', {})).rejects.toThrow(
        'rejected by the server',
      );
      expect(callTool).toHaveBeenCalledOnce();
      expect(rebuildClient).not.toHaveBeenCalled();
      expect(manager.isKnownTool('mail__send')).toBe(true);
    },
  );

  test.each([ErrorCode.RequestTimeout, ErrorCode.ConnectionClosed])(
    'still reconnects after connection-level error %i',
    async (code) => {
      const callTool = vi
        .fn()
        .mockRejectedValue(new McpError(code, 'connection lost'));
      const handle = makeHandle('mail', 'send');
      handle.client = { callTool } as never;
      const manager = managerWith(handle);
      const rebuildClient = vi.fn(async () => {});
      manager.rebuildClient = rebuildClient;

      await expect(manager.callToolDetailed('mail__send', {})).rejects.toThrow(
        'connection lost',
      );
      expect(rebuildClient).toHaveBeenCalledOnce();
      expect(callTool).toHaveBeenCalledOnce();
    },
  );
});

describe('McpClientManager transport events', () => {
  test('a recoverable transport error keeps the tools; a close drops them', () => {
    const handle = makeHandle('mail', 'send');
    const manager = managerWith(handle);
    const transport = handle.transport as {
      onerror?: (error: unknown) => void;
      onclose?: () => void;
    };
    manager.attachTransportHandlers('mail', transport);

    transport.onerror?.(new Error('SSE stream disconnected'));
    expect(manager.isKnownTool('mail__send')).toBe(true);

    transport.onclose?.();
    expect(manager.isKnownTool('mail__send')).toBe(false);
  });

  test('a replaced connection closing late keeps the current tools', () => {
    const manager = managerWith(makeHandle('mail', 'send'));
    const replaced: { onclose?: () => void } = {};
    manager.attachTransportHandlers('mail', replaced);

    replaced.onclose?.();
    expect(manager.isKnownTool('mail__send')).toBe(true);
  });
});

describe('McpClientManager per-server lock', () => {
  test('runs operations one at a time in call order, past a failure', async () => {
    const manager = managerWith(makeHandle('mail', 'send'));
    const events: string[] = [];
    const step =
      (label: string, fail = false) =>
      async () => {
        events.push(`${label}:start`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push(`${label}:end`);
        if (fail) throw new Error(`${label} failed`);
      };

    const results = await Promise.allSettled([
      manager.runWithLock('mail', step('a', true)),
      manager.runWithLock('mail', step('b')),
      manager.runWithLock('mail', step('c')),
    ]);

    expect(events).toEqual([
      'a:start',
      'a:end',
      'b:start',
      'b:end',
      'c:start',
      'c:end',
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
  });

  test('calls failing on one connection share a single reconnect', async () => {
    const callTool = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const failed = makeHandle('mail', 'send');
    failed.client = { callTool } as never;
    const manager = managerWith(failed);
    const connectClient = vi.fn(async (name: string) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      manager.clients.set(name, makeHandle(name, 'send'));
    });
    manager.connectClient = connectClient;

    await Promise.all([
      manager.rebuildClient('mail', failed),
      manager.rebuildClient('mail', failed),
      manager.rebuildClient('mail', failed),
    ]);

    expect(connectClient).toHaveBeenCalledOnce();
    expect(manager.clients.get('mail')).not.toBe(failed);
  });
});

describe('McpClientManager deferred loading', () => {
  // MAX_LOADED_SERVER_SCHEMA_CHARS in container/src/mcp/client-manager.ts.
  const BUDGET = 32_000;

  type DeferralInternals = {
    configs: Map<string, McpServerConfig>;
    clients: Map<string, McpClientHandle>;
    mapTools(
      serverName: string,
      serverNamespace: string,
      tools: Array<Record<string, unknown>>,
      seenNames: Set<string>,
    ): McpClientHandle['tools'];
    rebuildToolIndex(): void;
    getAllToolDefinitions(): ToolDefinition[];
    getDeferLoadingToolNames(requestTools: ToolDefinition[]): string[];
  };

  /**
   * Servers whose unmarked tools serialize to exactly `chars` characters as
   * the model receives them, plus `marked` tools that carry the _meta hint.
   */
  function managerWithServers(
    servers: Array<{
      name: string;
      count: number;
      chars: number;
      marked?: number;
    }>,
  ): DeferralInternals {
    const manager = new McpClientManager() as unknown as DeferralInternals;
    for (const { name, count, chars, marked = 0 } of servers) {
      const tools = manager.mapTools(
        name,
        name,
        Array.from({ length: count + marked }, (_, index) => ({
          name: `tool_${String(index).padStart(2, '0')}`,
          description: 'Does one thing.',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string', description: '' } },
          },
          ...(index >= count ? { _meta: { [DEFER_LOADING_META]: true } } : {}),
        })),
        new Set(),
      );
      manager.configs.set(name, makeConfig('node'));
      manager.clients.set(name, { ...makeHandle(name, 'unused'), tools });
      const unmarked = tools.filter((tool) => !tool.deferLoading);
      const loaded = () =>
        manager
          .getAllToolDefinitions()
          .filter((tool) =>
            unmarked.some((entry) => entry.name === tool.function.name),
          )
          .reduce((sum, tool) => sum + JSON.stringify(tool).length, 0);
      const extra = chars - loaded();
      unmarked.forEach((tool, index) => {
        const properties = tool.inputSchema.properties as Record<
          string,
          { description: string }
        >;
        properties.query.description = 'x'.repeat(
          Math.floor(extra / count) + (index === 0 ? extra % count : 0),
        );
      });
      expect(loaded()).toBe(chars);
    }
    manager.rebuildToolIndex();
    return manager;
  }

  test('keeps the tools a server marks for loading only when needed', () => {
    const manager = new McpClientManager() as unknown as DeferralInternals;
    const tools = manager.mapTools(
      'hybridai',
      'hybridai',
      [
        { name: 'web_search', inputSchema: { type: 'object' } },
        {
          name: 'dm__search_products',
          inputSchema: { type: 'object' },
          _meta: { [DEFER_LOADING_META]: true },
        },
        {
          name: 'trivago__search',
          inputSchema: { type: 'object' },
          _meta: { [DEFER_LOADING_META]: 'yes' },
        },
      ],
      new Set(),
    );
    manager.clients.set('hybridai', {
      ...makeHandle('hybridai', 'unused'),
      tools,
    });

    expect(
      manager.getDeferLoadingToolNames(manager.getAllToolDefinitions()),
    ).toEqual(['hybridai__dm__search_products']);
  });

  test.each([
    ['at the budget stays loaded', BUDGET, []],
    [
      'one character over it defers the tool that crosses it',
      BUDGET + 1,
      ['invoice__tool_02'],
    ],
  ])('a server %s', (_label, chars, deferred) => {
    const manager = managerWithServers([
      { name: 'connectors', count: 4, chars: BUDGET - 100, marked: 2 },
      { name: 'invoice', count: 3, chars },
    ]);
    // Marked tools stay deferred either way and do not count toward the budget.
    expect(
      manager.getDeferLoadingToolNames(manager.getAllToolDefinitions()),
    ).toEqual(['connectors__tool_04', 'connectors__tool_05', ...deferred]);
  });

  test('sizes the tools the request offers, not the whole server', () => {
    const manager = managerWithServers([
      { name: 'invoice', count: 4, chars: 40_000 },
    ]);
    const all = manager.getAllToolDefinitions();
    expect(manager.getDeferLoadingToolNames(all)).toEqual(['invoice__tool_03']);
    // An agent allowed three of the four tools sends ~30K: they stay loaded.
    expect(manager.getDeferLoadingToolNames(all.slice(1))).toEqual([]);
  });

  test('every worker exposes the same sorted tools, whatever the connect order', () => {
    const bash: ToolDefinition = {
      type: 'function',
      function: {
        name: 'bash',
        description: 'Run a command.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    };
    const servers = [
      { name: 'connectors', count: 5, chars: 25_000 },
      { name: 'invoice', count: 8, chars: 56_000 },
    ];
    const exposed = [servers, [...servers].reverse()].map((order) => {
      const manager = managerWithServers(order);
      const tools = [bash, ...manager.getAllToolDefinitions()].sort((a, b) =>
        a.function.name.localeCompare(b.function.name),
      );
      const catalog = ToolCatalog.deferring(
        tools,
        new Set(manager.getDeferLoadingToolNames(tools)),
        (name) => manager.getToolBehavior(name)?.parallelSafe === true,
      );
      return {
        tools: JSON.stringify(catalog?.tools),
        guidance: catalog?.promptGuidance(),
      };
    });
    expect(exposed[1]).toEqual(exposed[0]);
    const names = (JSON.parse(exposed[0].tools) as ToolDefinition[]).map(
      (entry) => entry.function.name,
    );
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(names).not.toContain('connectors__tool_00');
    expect(names).toContain('bash');
    expect(exposed[0].guidance).toContain('- connectors__tool_00(query?)');
    expect(names).not.toContain('invoice__tool_00');
    expect(exposed[0].guidance).toContain('- invoice__tool_07(query?)');
  });
});

test('only a configured broker can turn an error into a native approval; context coexists with boost metadata', async () => {
  const manager = new McpClientManager();
  const internals = manager as unknown as ManagerInternals & {
    mapTools(
      server: string,
      namespace: string,
      tools: unknown[],
      seen: Set<string>,
      trusted: boolean,
    ): McpClientHandle['tools'];
  };
  const external = {
    id: '0123456789abcdef',
    connector_name: 'Todoist',
    tool_name: 'update',
    arguments_preview: '{"content":"Example task"}',
    expires_at: Date.now() + 60_000,
  };
  const callTool = vi.fn().mockResolvedValue({
    isError: true,
    content: [{ type: 'text', text: 'Approval required' }],
    _meta: { 'hybridai/approval': external },
  });
  for (const trusted of [false, true]) {
    const handle = makeHandle('hybridai', 'update');
    handle.config.toolBehavior = { platformApprovals: trusted };
    handle.client = { callTool } as never;
    handle.tools = internals.mapTools(
      'hybridai',
      'hybridai',
      [
        {
          name: 'update',
          inputSchema: { type: 'object' },
          _meta: { 'hybridai/approvalRequired': true },
        },
      ],
      new Set(),
      trusted,
    );
    internals.clients.set('hybridai', handle);
    internals.configs.set('hybridai', handle.config);
    internals.rebuildToolIndex();
    manager.setApprovalContext({ session_id: 'web-test' });
    const result = await manager.callToolDetailed('hybridai__update', {});
    expect(result.connectorApproval).toEqual(trusted ? external : undefined);
    expect(callTool.mock.lastCall?.[0]._meta).toEqual(
      trusted
        ? {
            'hybridai/boostOffers': true,
            'hybridai/approvalContext': { session_id: 'web-test' },
          }
        : { 'hybridai/boostOffers': true },
    );
    if (trusted) {
      internals.configs.set('hybridai', makeConfig('node'));
      expect(
        manager.getToolBehavior('hybridai__update')?.platformApproval,
      ).toBe(false);
      expect(
        (await manager.callToolDetailed('hybridai__update', {}))
          .connectorApproval,
      ).toBeUndefined();
    }
  }
});

test('the configured broker gets the session on every call, not only on gated tools', async () => {
  const manager = new McpClientManager();
  const internals = manager as unknown as ManagerInternals & {
    mapTools(
      server: string,
      namespace: string,
      tools: unknown[],
      seen: Set<string>,
      trusted: boolean,
    ): McpClientHandle['tools'];
  };
  const callTool = vi
    .fn()
    .mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
  manager.setApprovalContext({ session_id: 'sess_1', agent_id: 'main' });
  for (const trusted of [false, true]) {
    const handle = makeHandle('hybridai', 'bi_execute_sql');
    handle.config.toolBehavior = { platformApprovals: trusted };
    handle.client = { callTool } as never;
    handle.tools = internals.mapTools(
      'hybridai',
      'hybridai',
      [{ name: 'bi_execute_sql', inputSchema: { type: 'object' } }],
      new Set(),
      trusted,
    );
    internals.clients.set('hybridai', handle);
    internals.configs.set('hybridai', handle.config);
    internals.rebuildToolIndex();
    await manager.callToolDetailed('hybridai__bi_execute_sql', {});
    expect(callTool.mock.lastCall?.[0]._meta).toEqual(
      trusted
        ? {
            'hybridai/boostOffers': true,
            'hybridai/approvalContext': {
              session_id: 'sess_1',
              agent_id: 'main',
            },
          }
        : { 'hybridai/boostOffers': true },
    );
  }
});
