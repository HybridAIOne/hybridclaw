import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

const sandbox = vi.hoisted(() => ({ mode: 'host' as 'host' | 'container' }));
const audits = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('../src/config/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config/config.js')>()),
  getResolvedSandboxMode: () => sandbox.mode,
}));
vi.mock('../src/audit/audit-events.js', () => ({
  makeAuditRunId: (prefix: string) => `${prefix}-run`,
  recordAuditEvent: (entry: { event: Record<string, unknown> }) => {
    audits.push(entry.event);
  },
}));

const devices = vi.hoisted(() => ({
  tokens: [] as Array<Record<string, unknown>>,
}));
vi.mock('../src/security/api-tokens.js', () => ({
  listApiTokens: () => devices.tokens,
}));

const takeOver = await import('../src/gateway/browser-take-over.js');

const OWNER_PHONE = {
  claims: { actions: ['chat.send', 'browser.control'], owner: true },
  revoked_at: null,
  expires_at: null,
};

let gateway: http.Server;
let browser: WebSocketServer;
let gatewayUrl = '';
let browserPort = 0;
const received: Array<Record<string, unknown>> = [];

// The gateway's own wiring, minus authentication, which RBAC does in front.
function serveGateway(): Promise<void> {
  gateway = http.createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://x').pathname;
    try {
      if (
        pathname === takeOver.TAKE_OVER_CONNECT_PATH ||
        pathname === takeOver.TAKE_OVER_FINISH_PATH
      ) {
        await takeOver.handleApiTakeOver(req, res, pathname, {
          actor: 'owner-phone',
        });
      } else {
        await takeOver.handleApiTakeOverRuntime(req, res, pathname);
      }
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 500;
      res.writeHead(status).end(JSON.stringify({ error: String(error) }));
    }
  });
  gateway.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://x');
    const id = takeOver.consumeTakeOverStreamToken(
      url.searchParams.get('token') || '',
    );
    if (!id) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    takeOver.handleTakeOverUpgrade(req, socket, head, id);
  });
  return new Promise((resolve) =>
    gateway.listen(0, '127.0.0.1', () => {
      gatewayUrl = `127.0.0.1:${(gateway.address() as AddressInfo).port}`;
      resolve();
    }),
  );
}

// agent-browser's stream server: a frame, the tabs, and its command log.
function serveBrowser(): Promise<void> {
  browser = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  browser.on('connection', (socket) => {
    socket.send(
      JSON.stringify({
        type: 'tabs',
        tabs: [
          {
            active: true,
            title: 'Invoices',
            url: 'https://shop.example/account/invoices?session=secret',
          },
        ],
      }),
    );
    socket.send(
      JSON.stringify({ type: 'command', action: 'fill', value: 'x' }),
    );
    socket.send(
      JSON.stringify({
        type: 'frame',
        data: 'anBlZw==',
        metadata: { deviceWidth: 400, deviceHeight: 820, offsetTop: 0 },
      }),
    );
    socket.on('message', (data) => received.push(JSON.parse(String(data))));
  });
  return new Promise((resolve) =>
    browser.on('listening', () => {
      browserPort = (browser.address() as AddressInfo).port;
      resolve();
    }),
  );
}

async function post(
  pathname: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`http://${gatewayUrl}${pathname}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

beforeEach(async () => {
  sandbox.mode = 'host';
  devices.tokens = [OWNER_PHONE];
  received.length = 0;
  audits.length = 0;
  await serveGateway();
  await serveBrowser();
});

afterEach(async () => {
  takeOver.resetBrowserTakeOversForTests();
  await new Promise((resolve) => gateway.close(resolve));
  await new Promise((resolve) => browser.close(resolve));
});

test('relays frames and the page out and only known input in, then reports the outcome', async () => {
  const opened = await post(takeOver.TAKE_OVER_OPEN_PATH, {
    sessionId: 'main-abc',
    port: browserPort,
    reason: 'Sign in to shop.example',
  });
  expect(opened.status).toBe(200);
  const id = String(opened.body.id);

  const connected = await post(takeOver.TAKE_OVER_CONNECT_PATH, {
    sessionId: 'main-abc',
  });
  expect(connected.body).toMatchObject({
    id,
    reason: 'Sign in to shop.example',
  });

  const phone = new WebSocket(`ws://${gatewayUrl}${connected.body.path}`);
  const messages: Array<Record<string, unknown>> = [];
  await new Promise<void>((resolve) => {
    phone.on('message', (data) => {
      messages.push(JSON.parse(String(data)));
      if (messages.length === 2) resolve();
    });
  });
  expect(messages).toEqual([
    {
      type: 'page',
      url: 'https://shop.example/account/invoices',
      title: 'Invoices',
    },
    { type: 'frame', data: 'anBlZw==', width: 400, height: 820 },
  ]);

  phone.send(
    JSON.stringify({
      type: 'input_mouse',
      eventType: 'mousePressed',
      x: 120,
      y: 99_999,
      button: 'left',
      clickCount: 1,
      extra: 'dropped',
    }),
  );
  phone.send(JSON.stringify({ type: 'navigate', url: 'https://evil.example' }));
  phone.send(
    JSON.stringify({
      type: 'input_keyboard',
      eventType: 'keyDown',
      key: 'a',
      code: 'KeyA',
      text: 'a',
    }),
  );
  await vi.waitFor(() => expect(received).toHaveLength(2));
  expect(received[0]).toEqual({
    type: 'input_mouse',
    eventType: 'mousePressed',
    x: 120,
    y: 10_000,
    button: 'left',
    clickCount: 1,
    modifiers: 0,
  });
  expect(received[1]).toMatchObject({ type: 'input_keyboard', key: 'a' });

  expect((await post(takeOver.TAKE_OVER_STATUS_PATH, { id })).body).toEqual({
    state: 'active',
  });
  await post(takeOver.TAKE_OVER_FINISH_PATH, { id, remember: true });
  expect((await post(takeOver.TAKE_OVER_STATUS_PATH, { id })).body).toEqual({
    state: 'ended',
    reason: 'handed_back',
    remember: true,
  });
  // A retried tap answers as the first did, and audits once.
  expect(
    (await post(takeOver.TAKE_OVER_FINISH_PATH, { id, remember: false })).body,
  ).toEqual({ finished: true, remember: true });
  await vi.waitFor(() => expect(phone.readyState).toBe(WebSocket.CLOSED));
  expect(audits.map((event) => event.type)).toEqual([
    'browser.take_over_started',
    'browser.take_over_finished',
  ]);

  // A finished take-over can't be joined again.
  expect(
    (await post(takeOver.TAKE_OVER_CONNECT_PATH, { sessionId: 'main-abc' }))
      .status,
  ).toBe(404);
});

test('a stream token works once', async () => {
  await post(takeOver.TAKE_OVER_OPEN_PATH, {
    sessionId: 'main-abc',
    port: browserPort,
  });
  const { body } = await post(takeOver.TAKE_OVER_CONNECT_PATH, {
    sessionId: 'main-abc',
  });
  const first = new WebSocket(`ws://${gatewayUrl}${body.path}`);
  await new Promise((resolve) => first.on('open', resolve));
  const second = new WebSocket(`ws://${gatewayUrl}${body.path}`);
  const failed = await new Promise<string>((resolve) =>
    second.on('error', (error) => resolve(error.message)),
  );
  expect(failed).toContain('401');
  first.close();
});

test('nothing to take over in another chat or outside host sandbox mode', async () => {
  await post(takeOver.TAKE_OVER_OPEN_PATH, {
    sessionId: 'main-abc',
    port: browserPort,
  });
  expect(
    (await post(takeOver.TAKE_OVER_CONNECT_PATH, { sessionId: 'other' }))
      .status,
  ).toBe(404);

  sandbox.mode = 'container';
  expect(
    (
      await post(takeOver.TAKE_OVER_OPEN_PATH, {
        sessionId: 'main-abc',
        port: browserPort,
      })
    ).status,
  ).toBe(409);
});

test.each([
  ['no paired device', []],
  ['a revoked owner phone', [{ ...OWNER_PHONE, revoked_at: '2026-01-01' }]],
  ['an expired owner phone', [{ ...OWNER_PHONE, expires_at: '2020-01-01' }]],
  [
    'a phone without browser.control',
    [{ ...OWNER_PHONE, claims: { actions: ['chat.send'], owner: true } }],
  ],
  [
    'a scoped token that is not the owner phone',
    [{ ...OWNER_PHONE, claims: { actions: ['browser.control'] } }],
  ],
])('refuses to open a take-over with %s', async (_label, tokens) => {
  devices.tokens = tokens;
  const opened = await post(takeOver.TAKE_OVER_OPEN_PATH, {
    sessionId: 'main-abc',
    port: browserPort,
  });
  expect(opened.status).toBe(409);
  expect(String(opened.body.error)).toContain('browser_sign_in');
});

test.each([
  ['replaced by a newer take-over in the chat', 'replaced'],
  ['unknown to the gateway', 'lost'],
])(
  'a take-over %s ends as %s, never as handed back',
  async (_label, reason) => {
    const first = await post(takeOver.TAKE_OVER_OPEN_PATH, {
      sessionId: 'main-abc',
      port: browserPort,
    });
    await post(takeOver.TAKE_OVER_OPEN_PATH, {
      sessionId: 'main-abc',
      port: browserPort,
    });
    const id = reason === 'replaced' ? first.body.id : 'unknown-id';
    expect((await post(takeOver.TAKE_OVER_STATUS_PATH, { id })).body).toEqual({
      state: 'ended',
      reason,
      remember: false,
    });
  },
);

test('the gateway times a take-over out and says so to the worker', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const opened = await post(takeOver.TAKE_OVER_OPEN_PATH, {
      sessionId: 'main-abc',
      port: browserPort,
    });
    const id = opened.body.id;
    vi.setSystemTime(
      Date.now() + Number(opened.body.expiresInSeconds) * 1000 + 1,
    );
    expect((await post(takeOver.TAKE_OVER_STATUS_PATH, { id })).body).toEqual({
      state: 'ended',
      reason: 'timed_out',
      remember: false,
    });
    // The phone can no longer finish it as a hand-back.
    expect(
      (await post(takeOver.TAKE_OVER_FINISH_PATH, { id, remember: true }))
        .status,
    ).toBe(404);
    expect(audits).toContainEqual(
      expect.objectContaining({
        type: 'browser.take_over_ended',
        reason: 'timed_out',
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});

test('a browser closed without handing it back ends the wait, unless the phone returns in time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const { body } = await post(takeOver.TAKE_OVER_OPEN_PATH, {
      sessionId: 'main-abc',
      port: browserPort,
    });
    const status = async () =>
      (await post(takeOver.TAKE_OVER_STATUS_PATH, { id: body.id })).body;
    const join = async () => {
      const connected = await post(takeOver.TAKE_OVER_CONNECT_PATH, {
        sessionId: 'main-abc',
      });
      const phone = new WebSocket(`ws://${gatewayUrl}${connected.body.path}`);
      await new Promise((resolve) => phone.once('message', resolve));
      return phone;
    };
    // The browser's side closes once the gateway saw the phone leave.
    const leave = async (phone: WebSocket) => {
      phone.close();
      await vi.waitFor(() => expect(browser.clients.size).toBe(0));
    };
    const pass = (minutes: number) =>
      vi.setSystemTime(Date.now() + minutes * 60_000);

    // Nine minutes in all: the ten-minute limit never ends this one.
    const phone = await join();
    pass(1);
    expect(await status()).toEqual({ state: 'active' });
    await leave(phone);
    pass(2);
    expect(await status()).toEqual({ state: 'active' });

    // Asking to come back is enough to keep it open until the stream is.
    await post(takeOver.TAKE_OVER_CONNECT_PATH, { sessionId: 'main-abc' });
    pass(2);
    expect(await status()).toEqual({ state: 'active' });

    const back = await join();
    pass(1);
    expect(await status()).toEqual({ state: 'active' });
    // A message over the limit closes the stream, not the gateway.
    back.send('x'.repeat(5_000));
    await new Promise((resolve) => back.once('close', resolve));
    await vi.waitFor(() => expect(browser.clients.size).toBe(0));
    pass(3);
    expect(await status()).toEqual({
      state: 'ended',
      reason: 'timed_out',
      remember: false,
    });
  } finally {
    vi.useRealTimers();
  }
});
