import { afterEach, describe, expect, it, vi } from 'vitest';
import { type McpAppHostOptions, startMcpAppHost } from './mcp-app-host';

const call = {
  server: 'weather',
  tool: 'show_forecast',
  resourceUri: 'ui://weather/forecast.html',
  arguments: { city: 'Berlin' },
  result: {
    content: [{ type: 'text', text: '12 °C' }],
    structuredContent: { celsius: 12 },
  },
};

const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function host(overrides: Partial<McpAppHostOptions> = {}) {
  const posted: unknown[] = [];
  const view = {
    postMessage: (message: unknown) => posted.push(message),
  } as unknown as Window;
  const options = {
    view: () => view,
    html: '<p>view</p>',
    call,
    hostInfo: { name: 'HybridClaw', version: '1.0.0' },
    theme: () => 'dark' as const,
    maxHeight: 800,
    request: vi.fn(async () => ({ content: [] })),
    onHeight: vi.fn(),
    onMessage: vi.fn(() => true),
    openLink: vi.fn(),
    ...overrides,
  };
  stops.push(startMcpAppHost(options));
  const send = (data: unknown, source: unknown = view) => {
    window.dispatchEvent(
      new MessageEvent('message', { data, source: source as Window }),
    );
  };
  let asked = 0;
  const ask = async (method: string, params?: unknown) => {
    asked += 1;
    const id = asked;
    send({ jsonrpc: '2.0', id, method, params });
    await vi.waitFor(() =>
      expect(
        posted.some((message) => (message as { id?: number }).id === id),
      ).toBe(true),
    );
    return posted.find((message) => (message as { id?: number }).id === id);
  };
  return { posted, send, ask, options };
}

describe('MCP App view host', () => {
  it('hands the frame page its document once', () => {
    const { posted, send } = host();

    send({ method: 'ui/notifications/sandbox-proxy-ready' });
    send({ method: 'ui/notifications/sandbox-proxy-ready' });

    expect(posted).toEqual([
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/sandbox-resource-ready',
        params: { html: '<p>view</p>' },
      },
    ]);
  });

  it('sends the view its tool call only after the view says it is ready', async () => {
    const { posted, send, ask } = host();

    const initialized = await ask('ui/initialize', { appCapabilities: {} });
    expect(posted).toHaveLength(1);
    send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });

    expect(initialized).toMatchObject({
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'HybridClaw', version: '1.0.0' },
        hostCapabilities: { serverTools: {}, serverResources: {} },
        hostContext: {
          theme: 'dark',
          displayMode: 'inline',
          availableDisplayModes: ['inline'],
          containerDimensions: { maxHeight: 800 },
          platform: 'web',
        },
      },
    });
    expect(posted.slice(1)).toEqual([
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-input',
        params: { arguments: { city: 'Berlin' } },
      },
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: call.result,
      },
    ]);
  });

  it("passes the view's tool calls and resource reads to its server", async () => {
    const request = vi.fn(async () => ({ structuredContent: { celsius: 9 } }));
    const tools = host({ request });

    const answer = await tools.ask('tools/call', {
      name: 'refresh_forecast',
      arguments: { city: 'Hamburg' },
      server: 'mail',
      resourceUri: 'ui://mail/inbox.html',
    });
    const resources = host({ request });
    await resources.ask('resources/read', { uri: 'ui://weather/day.html' });

    expect(answer).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { structuredContent: { celsius: 9 } },
    });
    // Only the tool and its arguments come from the view.
    expect(request.mock.calls).toEqual([
      [
        'tools/call',
        { name: 'refresh_forecast', arguments: { city: 'Hamburg' } },
        expect.any(AbortSignal),
      ],
      [
        'resources/read',
        { uri: 'ui://weather/day.html' },
        expect.any(AbortSignal),
      ],
    ]);
  });

  it('answers a refused request with an error the view can show', async () => {
    const { ask } = host({
      request: vi.fn(async () => {
        throw new Error(
          'A view may only call read-only tools of its own server.',
        );
      }),
    });

    expect(await ask('tools/call', { name: 'book_trip' })).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: {
        code: -32000,
        message: 'A view may only call read-only tools of its own server.',
      },
    });
  });

  it('opens web links and nothing else', async () => {
    const good = host();
    await good.ask('ui/open-link', { url: 'https://example.com/a' });
    const bad = host();
    const refused = await bad.ask('ui/open-link', {
      url: 'javascript:alert(1)',
    });

    expect(good.options.openLink).toHaveBeenCalledWith('https://example.com/a');
    expect(bad.options.openLink).not.toHaveBeenCalled();
    expect(refused).toMatchObject({
      error: { code: -32000, message: 'Invalid URL' },
    });
  });

  it('hands a message for the chat to the caller', async () => {
    const one = host();
    // The form the SDK sends: a list of content blocks.
    const list = host();

    const taken = await one.ask('ui/message', {
      role: 'user',
      content: { type: 'text', text: ' Book the 9 am train ' },
    });
    await list.ask('ui/message', {
      role: 'user',
      content: [{ type: 'text', text: 'Show next week' }],
    });

    expect(taken).toMatchObject({ result: {} });
    expect(vi.mocked(one.options.onMessage).mock.calls).toEqual([
      ['Book the 9 am train'],
    ]);
    expect(vi.mocked(list.options.onMessage).mock.calls).toEqual([
      ['Show next week'],
    ]);
  });

  it('refuses a message that is no text, too long, or in the way of the user', async () => {
    const onMessage = vi.fn(() => true);
    const { ask } = host({ onMessage });
    const text = (value: string) => ({
      role: 'user',
      content: { type: 'text', text: value },
    });

    const unreadable = [
      await ask('ui/message', {
        role: 'user',
        content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
      }),
      await ask('ui/message', { ...text('Hello'), role: 'assistant' }),
      await ask('ui/message', { content: text('Hello').content }),
      await ask('ui/message', text('   ')),
      await ask('ui/message', text('x'.repeat(4001))),
    ];
    expect(onMessage).not.toHaveBeenCalled();

    // The user is writing: the field keeps their draft.
    onMessage.mockReturnValueOnce(false);
    const draftKept = await ask('ui/message', text('First try'));
    // One message is taken; the view cannot rewrite the field right after.
    expect(await ask('ui/message', text('Show next week'))).toMatchObject({
      result: {},
    });
    const tooSoon = await ask('ui/message', text('Delete everything'));

    for (const refused of unreadable) {
      expect(refused).toMatchObject({
        error: { code: -32000, message: 'Expected a text message' },
      });
    }
    for (const refused of [draftKept, tooSoon]) {
      expect(refused).toMatchObject({
        error: { code: -32000, message: 'The message field is in use' },
      });
    }
    expect(onMessage.mock.calls).toEqual([['First try'], ['Show next week']]);
  });

  it('lets a view have only a few requests open at once', async () => {
    const request = vi.fn(() => new Promise<unknown>(() => {}));
    const { posted, send } = host({ request });

    for (let id = 1; id <= 5; id += 1) {
      send({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'refresh_forecast' },
      });
    }
    await vi.waitFor(() => expect(posted).toHaveLength(1));

    expect(request).toHaveBeenCalledTimes(4);
    expect(posted).toEqual([
      {
        jsonrpc: '2.0',
        id: 5,
        error: { code: -32000, message: 'Too many requests' },
      },
    ]);
  });

  it('keeps the frame within its height limit', () => {
    const { send, options } = host();

    send({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 312.4 },
    });
    send({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 9000 },
    });
    send({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 'tall' },
    });

    expect(vi.mocked(options.onHeight).mock.calls).toEqual([[313], [800]]);
  });

  it('refuses what it does not support, and stays in the reply', async () => {
    const unknown = host();
    const modes = host();

    expect(await unknown.ask('ui/update-model-context', {})).toMatchObject({
      error: { code: -32601 },
    });
    expect(
      await modes.ask('ui/request-display-mode', { mode: 'fullscreen' }),
    ).toMatchObject({
      result: { mode: 'inline' },
    });
  });

  it('ignores messages that do not come from the view', () => {
    const { posted, send, options } = host();

    send({ method: 'ui/notifications/sandbox-proxy-ready' }, window);
    send(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } },
      null,
    );

    expect(posted).toEqual([]);
    expect(options.request).not.toHaveBeenCalled();
  });

  it('ignores a message whose id is neither a string nor a number', async () => {
    const { posted, send, options } = host();

    for (const id of [null, {}, [1], true, Number.NaN, Infinity]) {
      send({ jsonrpc: '2.0', id, method: 'ui/notifications/initialized' });
      send({
        jsonrpc: '2.0',
        id,
        method: 'ui/notifications/size-changed',
        params: { height: 500 },
      });
      send({ jsonrpc: '2.0', id, method: 'ping' });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted).toEqual([]);
    expect(options.onHeight).not.toHaveBeenCalled();
  });

  it('stops listening once hosting ends, and sends the view nothing more', () => {
    const { posted, send } = host();
    const stop = stops.pop();
    send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    posted.length = 0;

    stop?.();
    send({ method: 'ui/notifications/sandbox-proxy-ready' });

    expect(posted).toEqual([]);
  });

  it('gives up a request and drops its answer once hosting ends', async () => {
    let answer = (_result: unknown) => {};
    let signal: AbortSignal | undefined;
    const { posted, send } = host({
      request: vi.fn((_method, _params, leaving) => {
        signal = leaving;
        return new Promise<unknown>((resolve) => {
          answer = resolve;
        });
      }),
    });
    const stop = stops.pop();

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'refresh_forecast' },
    });
    expect(signal?.aborted).toBe(false);
    stop?.();
    answer({ content: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(signal?.aborted).toBe(true);
    expect(posted).toEqual([]);
  });
});
