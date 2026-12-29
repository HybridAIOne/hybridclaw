import {
  DEFAULT_LOCAL_STARTER_TOOLS,
  normalizeLocalStarterTools,
} from '@hybridclaw/shared/local-tool-config';
import { describe, expect, test } from 'vitest';
import { ToolCatalog } from '../container/src/tool-catalog.js';
import { leadingParallelRun } from '../container/src/tool-parallelism.js';
import type { ToolCall, ToolDefinition } from '../container/src/types.js';

function tool(name: string, description = name): ToolDefinition {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties: {}, required: [] },
    },
  };
}
function call(name: string, args: Record<string, unknown>): ToolCall {
  return {
    id: 'call_1',
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}
function catalogCall(args: Record<string, unknown>): ToolCall {
  return call('tool_catalog', {
    ...(args.action === 'list' ? { name: '' } : {}),
    ...args,
  });
}
const available = [
  ...DEFAULT_LOCAL_STARTER_TOOLS.map((name) => tool(name)),
  tool('memory'),
  tool('mcp__lookup'),
];

describe('local tool catalog boundary', () => {
  test('offers nine starters plus discovery without growing model definitions', () => {
    const catalog = new ToolCatalog(available);
    const before = JSON.stringify(catalog.tools);
    expect(catalog.tools).toHaveLength(10);
    expect(
      catalog.tools.find((entry) => entry.function.name === 'tool_catalog')
        ?.function.parameters.required,
    ).toEqual(['action']);
    expect(catalog.tools.map((entry) => entry.function.name)).not.toContain(
      'memory',
    );
    expect(
      catalog.discoveryResult(
        catalogCall({ action: 'describe', name: 'memory' }),
      )?.output,
    ).toContain('parameters');
    catalog.resolveCall(
      catalogCall({ action: 'call', name: 'memory', arguments: {} }),
    );
    expect(JSON.stringify(catalog.tools)).toBe(before);
  });
  test('uses the configured selection, including catalog-only mode', () => {
    expect(
      new ToolCatalog(available, ['memory']).tools.map(
        (entry) => entry.function.name,
      ),
    ).toEqual(['memory', 'tool_catalog']);
    expect(
      new ToolCatalog(available, []).tools.map((entry) => entry.function.name),
    ).toEqual(['tool_catalog']);
  });
  test('never restores filtered tools, including direct and replayed calls', () => {
    const catalog = new ToolCatalog([tool('read'), tool('memory')], ['bash']);
    for (const request of [
      catalogCall({ action: 'call', name: 'bash', arguments: {} }),
      call('bash', {}),
    ])
      expect(() => catalog.resolveCall(request)).toThrow('not available');
    const missing = catalog.discoveryResult(
      catalogCall({ action: 'describe', name: 'bash' }),
    );
    expect(missing?.isError).toBe(true);
    expect(missing?.output).not.toContain('parameters');
    expect(
      catalog.discoveryResult(catalogCall({ action: 'list' }))?.output,
    ).not.toContain('bash');
    expect(new ToolCatalog([]).tools).toEqual([]);
    expect(() =>
      new ToolCatalog([]).resolveCall(catalogCall({ action: 'list' })),
    ).toThrow('not available');
  });
  test('resolves the real action before batching and preserves model history', () => {
    const catalog = new ToolCatalog(available);
    const original = catalogCall({
      action: 'call',
      name: 'bash',
      arguments: { command: 'pwd' },
    });
    const resolved = catalog.resolveCall(original);
    expect(resolved.id).toBe(original.id);
    expect(resolved.function).toEqual({
      name: 'bash',
      arguments: '{"command":"pwd"}',
    });
    expect(original.function.name).toBe('tool_catalog');
    expect(leadingParallelRun([resolved, resolved])).toEqual([]);
  });
  test.each([
    { action: 'call', name: 'tool_catalog', arguments: {} },
    { action: 'call', name: 'memory', arguments: [] },
    { action: 'call', name: 'memory' },
    { action: 'delete' },
    { action: 'list', offset: -1 },
    { action: 'list', offset: 0.5 },
    { action: 'list', query: {} },
  ])('rejects malformed and recursive catalog actions: %j', (args) => {
    expect(() =>
      new ToolCatalog(available).resolveCall(catalogCall(args)),
    ).toThrow();
  });
  test('bounds pages, descriptions and individual schema output', () => {
    const tools = Array.from({ length: 25 }, (_, i) =>
      tool(`mcp__item_${i}`, 'description'.repeat(100)),
    );
    const catalog = new ToolCatalog(tools);
    const first = JSON.parse(
      catalog.discoveryResult(catalogCall({ action: 'list' }))!.output,
    );
    expect(first.tools).toHaveLength(10);
    expect(first.nextOffset).toBe(10);
    expect(first.tools[0].description).toHaveLength(160);
    const last = JSON.parse(
      catalog.discoveryResult(catalogCall({ action: 'list', offset: 20 }))!
        .output,
    );
    expect(last.tools).toHaveLength(5);
    expect(last.nextOffset).toBeNull();
    const search = JSON.parse(
      catalog.discoveryResult(
        catalogCall({ action: 'list', query: 'ITEM_24' }),
      )!.output,
    );
    expect(search.tools[0].name).toBe('mcp__item_24');
    const huge = new ToolCatalog([tool('huge', 'x'.repeat(70_000))]);
    expect(
      huge.discoveryResult(catalogCall({ action: 'describe', name: 'huge' }))
        ?.isError,
    ).toBe(true);
  });
  test('respects disabling discovery and rejects a reserved name collision', () => {
    expect(
      new ToolCatalog(available, ['read'], true).tools.map(
        (entry) => entry.function.name,
      ),
    ).toEqual(['read']);
    expect(() => new ToolCatalog([tool('tool_catalog')])).toThrow('reserved');
  });
  test.each([
    {},
    [''],
    ['read', 'read'],
    ['tool_catalog'],
    Array(10).fill('read'),
    [123],
  ])('rejects invalid starter configuration: %j', (value) => {
    expect(() =>
      normalizeLocalStarterTools(value, 'tools.localStarterTools'),
    ).toThrow('tools.localStarterTools');
  });
});

test('prompt guidance reflects actual exposed schemas without granting hidden tools', () => {
  const available = [tool('read'), tool('skills_list'), tool('bash')];
  const compact = new ToolCatalog(available, ['skills_list']);
  const prompt = compact.promptGuidance();
  expect(prompt).toContain(
    'Directly exposed functions in this request are skills_list and tool_catalog.',
  );
  expect(prompt).toContain(
    'Additional permitted tools are available through tool_catalog',
  );
  expect(prompt).toContain(
    'their own schemas do not need to be directly exposed',
  );
  expect(prompt).toContain(
    'the function name is tool_catalog and the target tool goes in its name argument',
  );
  expect(prompt).toContain(
    'Skills are instruction packages, not tool functions',
  );
  expect(prompt).not.toContain(
    'All tool calls must use the names in the supplied function schemas',
  );
  expect(prompt).toContain('Never emit a direct read call');
  expect(prompt).toContain('Never emit a direct bash call');
  expect(prompt).toContain(
    '"action":"call","name":"bash","arguments":{"command":',
  );
  expect(prompt).toContain('describe when its parameters are unknown');
  expect(prompt).toContain('do not repeat discovery before each action');
  expect(prompt).not.toContain('first call tool_catalog');
  expect(prompt).toContain('unavailable or blocked');
  expect(compact.promptGuidance()).toBe(prompt);
  const direct = new ToolCatalog(available, ['read']);
  expect(direct.promptGuidance()).not.toContain(
    'Never emit a direct read call',
  );
  const noDiscovery = new ToolCatalog(available, ['skills_list'], true);
  expect(noDiscovery.promptGuidance()).toContain(
    'Tool discovery is not exposed',
  );
  expect(noDiscovery.promptGuidance()).not.toContain('call tool_catalog');
  const restricted = new ToolCatalog(
    [tool('skills_list')],
    [],
  ).promptGuidance();
  expect(restricted).not.toContain('name":"bash');
  expect(restricted).not.toContain('name":"read');
  expect(new ToolCatalog([]).promptGuidance()).toContain(
    'No functions are exposed',
  );
});

test('returns corrective lookup errors without echoing unknown names or restoring tools', () => {
  const catalog = new ToolCatalog(
    [tool('read'), tool('skills_list')],
    ['skills_list'],
  );
  const schemas = JSON.stringify(catalog.tools);
  const missing = catalogCall({
    action: 'describe',
    name: 'sensitive-placeholder',
  });
  expect(catalog.resolveCall(missing)).toBe(missing);
  const result = catalog.discoveryResult(missing);
  expect(result).toMatchObject({
    isError: true,
    output: expect.stringContaining(
      'Skill names and file paths are not tool names',
    ),
  });
  expect(result?.output).toContain('describe the tool named read');
  expect(result?.output).not.toContain('sensitive-placeholder');
  expect(
    catalog.discoveryResult(catalogCall({ action: 'describe', name: 'read' }))
      ?.isError,
  ).toBe(false);
  catalog.discoveryResult(missing);
  expect(() => catalog.resolveCall(missing)).toThrow('not available');
  expect(
    catalog.discoveryResult(catalogCall({ action: 'describe', name: 'read' }))
      ?.isError,
  ).toBe(false);
  expect(JSON.stringify(catalog.tools)).toBe(schemas);
  expect(() =>
    catalog.resolveCall(
      catalogCall({ action: 'call', name: 'pdf', arguments: {} }),
    ),
  ).toThrow('not available');
  const noRead = new ToolCatalog([tool('memory')], []);
  expect(noRead.discoveryResult(missing)?.output).not.toContain(
    'tool named read',
  );
});

test('describes the exact catalog invocation without exposing another function', () => {
  const read = tool('read', 'Read a file.');
  read.function.parameters = {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  };
  const catalog = new ToolCatalog([read], []);
  const before = JSON.stringify(catalog.tools);
  const result = JSON.parse(
    catalog.discoveryResult(catalogCall({ action: 'describe', name: 'read' }))!
      .output,
  );
  expect(result.function.name).toBe('tool_catalog');
  expect(result.function.parameters.properties.action.enum).toEqual(['call']);
  expect(result.function.parameters.properties.name.enum).toEqual(['read']);
  expect(result.function.parameters.properties.arguments).toEqual(
    read.function.parameters,
  );
  expect(result.function.parameters.required).toEqual([
    'action',
    'name',
    'arguments',
  ]);
  expect(JSON.stringify(catalog.tools)).toBe(before);
});

test('only malformed catalog call fields and unavailable call targets can receive bounded correction', () => {
  const catalog = new ToolCatalog(available, ['skills_list']);
  for (const args of [
    { action: 'call', arguments: { path: 'notes.txt' } },
    { action: 'call', name: 'read' },
  ]) {
    try {
      catalog.resolveCall(catalogCall(args));
      throw new Error('Expected validation failure');
    } catch (error) {
      expect(catalog.recoverArgumentError(error)).toMatchObject({
        isError: true,
        output: expect.stringContaining('No tool in this batch was executed'),
      });
    }
  }
  try {
    catalog.resolveCall(catalogCall({ action: 'call' }));
  } catch (error) {
    expect(catalog.recoverArgumentError(error)).toBeNull();
  }
  expect(
    catalog.recoverArgumentError(new Error('sensitive-placeholder')),
  ).toBeNull();
  const restricted = new ToolCatalog([tool('skills_list')], []);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      restricted.resolveCall(
        catalogCall({
          action: 'call',
          name: 'sensitive-placeholder',
          arguments: {},
        }),
      );
      throw new Error('Expected unavailable target');
    } catch (error) {
      expect(String(error)).toContain('not available');
      const correction = restricted.recoverArgumentError(error);
      if (attempt < 2) {
        expect(correction?.output).toContain(
          'its connector may be disconnected',
        );
        expect(correction?.output).not.toContain('sensitive-placeholder');
      } else expect(correction).toBeNull();
    }
  }
});

test.each([undefined, null, '', 'search', 'LIST', 1, {}, []])(
  'allows bounded correction of invalid catalog action %j',
  (action) => {
    const catalog = new ToolCatalog(available);
    const request = catalogCall({ action });
    for (let attempt = 0; attempt < 3; attempt++) {
      let failure: unknown;
      try {
        catalog.resolveCall(request);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      const correction = catalog.recoverArgumentError(failure);
      if (attempt < 2) {
        expect(correction).toMatchObject({
          isError: true,
          output: expect.stringContaining(
            'action must be list, describe, or call',
          ),
        });
        expect(
          catalog.resolveCall(
            catalogCall({ action: 'call', name: 'read', arguments: {} }),
          ).function.name,
        ).toBe('read');
      } else {
        expect(correction).toBeNull();
      }
    }
  },
);

test('lists tools without a target name and still requires names for execution', () => {
  const catalog = new ToolCatalog(available);
  expect(
    catalog.discoveryResult(call('tool_catalog', { action: 'list' }))?.isError,
  ).toBe(false);
  expect(() =>
    catalog.resolveCall(
      call('tool_catalog', { action: 'call', arguments: {} }),
    ),
  ).toThrow('top-level name');
  expect(() =>
    catalog.resolveCall(call('tool_catalog', { action: 'describe' })),
  ).toThrow('exact tool name');
});

test('tool discovery retains common and partial matches across pages', () => {
  const tools = Array.from({ length: 24 }, (_, i) =>
    tool(`store__item_${i}`, 'Search the directory.'),
  );
  const catalog = new ToolCatalog(
    [...tools, tool('store__archive', 'Search the archive.')],
    [],
  );
  const list = (offset: number) =>
    JSON.parse(
      catalog.discoveryResult(
        catalogCall({ action: 'list', query: 'search archive', offset }),
      )!.output,
    );
  expect(list(0)).toMatchObject({ total: 25, nextOffset: 10 });
  expect(list(0).tools[0].name).toBe('store__archive');
  expect(list(20).tools).toHaveLength(5);
});

test('ranks multiword capabilities and parameter names, with inline input schemas', () => {
  const lookup = tool('mcp__calendar_search', 'Find scheduled events.');
  lookup.function.parameters = {
    type: 'object',
    properties: { attendee_email: { type: 'string' } },
    required: ['attendee_email'],
  };
  const catalog = new ToolCatalog(
    [
      lookup,
      tool('mcp__files_search', 'Find files.'),
      tool('mcp__pdf_create', 'Create PDF files.'),
    ],
    [],
  );
  const page = JSON.parse(
    catalog.discoveryResult(
      catalogCall({ action: 'list', query: 'create PDF' }),
    )!.output,
  );
  expect(page.tools[0]).toMatchObject({
    name: 'mcp__pdf_create',
    parameters: { type: 'object' },
  });
  expect(page.tools[0].next).toBeUndefined();
  const byParameter = JSON.parse(
    catalog.discoveryResult(
      catalogCall({ action: 'list', query: 'attendee email' }),
    )!.output,
  );
  expect(byParameter.tools[0].name).toBe(lookup.function.name);
  expect(byParameter.tools[0].required).toEqual(['attendee_email']);
  expect(byParameter.tools[0].parameters).toEqual(lookup.function.parameters);
  const empty = JSON.parse(
    catalog.discoveryResult(catalogCall({ action: 'list', query: 'absent' }))!
      .output,
  );
  expect(empty).toMatchObject({ tools: [], total: 0, availableCount: 3 });
  expect(empty.hint).toContain('fewer keywords');
});

test('validates nested arguments before resolving an action without coercion or payload echoes', () => {
  const target = tool('target');
  target.function.parameters = {
    type: 'object',
    properties: {
      command: { type: 'string' },
      options: {
        type: 'object',
        properties: { mode: { type: 'string', enum: ['safe'] } },
        required: ['mode'],
      },
    },
    required: ['command', 'options'],
    additionalProperties: false,
  };
  for (const args of [
    { path: 'private-placeholder' },
    { command: 123, options: { mode: 'safe' } },
    { command: 'pwd', options: { mode: 'wrong' } },
  ]) {
    const catalog = new ToolCatalog([target], []);
    try {
      catalog.resolveCall(
        catalogCall({ action: 'call', name: 'target', arguments: args }),
      );
      throw new Error('Expected rejection');
    } catch (error) {
      const correction = catalog.recoverArgumentError(error);
      expect(correction?.output).toContain('Arguments do not match');
      expect(correction?.output).not.toContain('private-placeholder');
    }
  }
  const args = { command: 'pwd', options: { mode: 'safe' } };
  const original = catalogCall({
    action: 'call',
    name: 'target',
    arguments: args,
  });
  expect(
    new ToolCatalog([target], []).resolveCall(original).function.arguments,
  ).toBe(JSON.stringify(args));
  expect(original.function.name).toBe('tool_catalog');
});

test('isolates schema ids and refuses schemas requiring external resolution', () => {
  const a = tool('one');
  const b = tool('two');
  Object.assign(a.function.parameters, {
    $id: 'https://example.com/shared',
    required: ['a'],
  });
  Object.assign(b.function.parameters, {
    $id: 'https://example.com/shared',
    required: ['b'],
  });
  const catalog = new ToolCatalog([a, b], []);
  expect(
    catalog.resolveCall(
      catalogCall({ action: 'call', name: 'one', arguments: { a: true } }),
    ).function.name,
  ).toBe('one');
  expect(() =>
    catalog.resolveCall(
      catalogCall({ action: 'call', name: 'two', arguments: { a: true } }),
    ),
  ).toThrow('do not match');
  expect(
    catalog.resolveCall(
      catalogCall({ action: 'call', name: 'two', arguments: { b: true } }),
    ).function.name,
  ).toBe('two');
  const external = tool('external');
  Object.assign(external.function.parameters, {
    $ref: 'https://example.com/missing',
  });
  const blocked = new ToolCatalog([external], []);
  try {
    blocked.resolveCall(
      catalogCall({ action: 'call', name: 'external', arguments: {} }),
    );
    throw new Error('Expected rejection');
  } catch (error) {
    expect(String(error)).toContain('cannot be validated');
    expect(blocked.recoverArgumentError(error)).toBeNull();
  }
});

describe('deferred MCP tools behind the catalog', () => {
  const builtins = [tool('read'), tool('bash'), tool('skills_list')];
  const mcp = [
    tool('crm__search', 'Search CRM contacts'),
    tool('crm__create_note'),
  ];
  const deferred = new Set(mcp.map((entry) => entry.function.name));

  test('keeps every non-MCP tool exposed and routes MCP tools through tool_catalog', () => {
    const catalog = ToolCatalog.deferring(
      [...builtins, ...mcp],
      deferred,
      () => false,
    )!;
    expect(catalog.tools.map((entry) => entry.function.name)).toEqual([
      'bash',
      'read',
      'skills_list',
      'tool_catalog',
    ]);
    const listed = JSON.parse(
      catalog.discoveryResult(
        catalogCall({ action: 'list', query: 'crm contacts' }),
      )!.output,
    );
    expect(listed.tools.map((entry: { name: string }) => entry.name)).toEqual([
      'crm__search',
      'crm__create_note',
    ]);
    expect(listed.availableCount).toBe(2);
    expect(
      catalog.discoveryResult(
        catalogCall({ action: 'describe', name: 'crm__search' }),
      )?.output,
    ).toContain('Search CRM contacts');
    const resolved = catalog.resolveCall(
      catalogCall({ action: 'call', name: 'crm__search', arguments: {} }),
    );
    expect(resolved.function.name).toBe('crm__search');
    expect(
      catalog.resolveCall(call('bash', { command: 'pwd' })).function.name,
    ).toBe('bash');
    // Hiding a schema never revokes permission: a direct call still resolves, as in local mode.
    expect(catalog.resolveCall(call('crm__search', {})).function.name).toBe(
      'crm__search',
    );
    expect(() => catalog.resolveCall(call('crm__delete', {}))).toThrow(
      'not available',
    );
  });
  test('names each deferred tool with its parameters, so it can be called without discovery', () => {
    const search: ToolDefinition = {
      type: 'function',
      function: {
        name: 'hybridai__dm__search_products',
        description:
          "[MCP hybridai] Searches dm's range with prices. Returns up to ten products.",
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            store_id: { type: 'string' },
          },
          required: ['query'],
        },
      },
    };
    const prompt = ToolCatalog.deferring(
      [...builtins, search, ...mcp],
      new Set([search.function.name, ...deferred]),
      () => false,
    )!.promptGuidance();
    expect(prompt).toContain(
      "- hybridai__dm__search_products(query, store_id?): Searches dm's range with prices.",
    );
    expect(prompt).toContain('- crm__create_note(): crm__create_note');
    expect(prompt).not.toContain('- bash(');
    const many = Array.from({ length: 45 }, (_, i) => tool(`crm__tool_${i}`));
    const cappedCatalog = ToolCatalog.deferring(
      many,
      new Set(many.map((entry) => entry.function.name)),
      () => false,
    )!;
    const capped = cappedCatalog.promptGuidance();
    expect(capped).toContain('- crm__tool_39(');
    expect(capped).toContain('- crm__tool_44(');
    expect(capped).not.toContain('more: find them');
    // Indexed tools also remain available through discovery.
    const found = JSON.parse(
      cappedCatalog.discoveryResult(
        catalogCall({ action: 'list', query: 'crm tool 44' }),
      )!.output,
    );
    expect(found.tools[0].name).toBe('crm__tool_44');
    expect(
      cappedCatalog.resolveCall(
        catalogCall({ action: 'call', name: 'crm__tool_44', arguments: {} }),
      ).function.name,
    ).toBe('crm__tool_44');
    // Local requests pick their own starters and keep the plain guidance.
    expect(new ToolCatalog(builtins, ['read']).promptGuidance()).not.toContain(
      'with their parameters',
    );
  });
  test('is not created when the request holds no deferred tool', () => {
    expect(ToolCatalog.deferring(builtins, deferred, () => false)).toBeNull();
    expect(ToolCatalog.deferring([], deferred, () => false)).toBeNull();
  });
  test('is not capped at nine starters and names MCP servers in its guidance', () => {
    const many = Array.from({ length: 30 }, (_, i) => tool(`builtin_${i}`));
    const catalog = ToolCatalog.deferring(
      [...many, ...mcp],
      deferred,
      () => false,
    )!;
    expect(catalog.tools).toHaveLength(31);
    const prompt = catalog.promptGuidance();
    expect(prompt).toContain('## Tool call boundary');
    expect(prompt).toContain('connected MCP servers');
    expect(prompt).not.toContain('Never emit a direct read call');
    expect(new ToolCatalog(builtins, ['read']).promptGuidance()).toContain(
      'Additional permitted tools are available through tool_catalog',
    );
  });
});
