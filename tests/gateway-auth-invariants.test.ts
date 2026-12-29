// Gateway authn/authz invariants from the 2026-12 invariants audit: each case
// is one counterexample the audit reproduced against a running gateway.
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { SESSION_COOKIE_NAME } from '../src/gateway/auth-token.js';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import {
  createHostedLaunchForm,
  HOSTED_TEST_AUDIENCE,
  HOSTED_TEST_ISSUER,
} from './helpers/hosted-launch.js';
import {
  FORECAST_VIEW_HTML,
  FORECAST_VIEW_URI,
  type McpAppServerOptions,
  startMcpAppServer,
} from './helpers/mcp-app-server.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempHome = useTempDir('hybridclaw-gateway-auth-invariants-');
useCleanMocks({
  cleanup: cleanupGatewayRuntime,
  resetModules: true,
  restoreAllMocks: true,
  unmock: ['node:http', '../src/gateway/admin-terminal.js'],
  unstubAllEnvs: true,
});

const AUTH_SECRET = 'test-auth-secret';
const GATEWAY_TOKEN = 'gateway-test-token';
const WEB_TOKEN = 'web-test-token';
const ORIGIN = 'http://127.0.0.1:9090';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

function sign(payload: Record<string, unknown>): string {
  const segment = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', AUTH_SECRET)
    .update(segment)
    .digest('base64url');
  return `${segment}.${signature}`;
}

async function sessionCookie(claims: Record<string, unknown>): Promise<string> {
  const { setSessionCookie } = await import('../src/gateway/auth-token.js');
  let cookie = '';
  const res = {
    getHeader: () => undefined,
    setHeader: (_name: string, value: string) => {
      cookie = value.split(';', 1)[0] ?? '';
    },
  };
  setSessionCookie(res as unknown as ServerResponse, {
    sub: 'user_a',
    ...claims,
  });
  return cookie;
}

async function startGateway(): Promise<Handler> {
  vi.resetModules();
  vi.stubEnv('HOME', makeTempHome());
  vi.stubEnv('HYBRIDCLAW_DISABLE_CONFIG_WATCHER', '1');
  vi.stubEnv('HYBRIDCLAW_AUTH_SECRET', AUTH_SECRET);
  vi.stubEnv('GATEWAY_API_TOKEN', GATEWAY_TOKEN);
  vi.stubEnv('WEB_API_TOKEN', WEB_TOKEN);
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.js'
  );
  updateRuntimeConfig((draft) => {
    draft.hybridai.baseUrl = HOSTED_TEST_ISSUER;
    draft.deployment.public_url = HOSTED_TEST_AUDIENCE;
  });
  let handler: Handler | null = null;
  vi.doMock('node:http', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:http')>();
    const createServer = vi.fn((next: Handler) => {
      handler = next;
      return { on: vi.fn(), listen: vi.fn(), close: vi.fn() };
    });
    return { ...actual, default: { ...actual, createServer }, createServer };
  });
  // A refused request must never reach a host shell; the stub only has to exist.
  vi.doMock('../src/gateway/admin-terminal.js', () => ({
    createAdminTerminalManager: vi.fn(() => ({
      startSession: vi.fn(),
      stopSession: vi.fn(),
      handleUpgrade: vi.fn(),
      broadcastShutdown: vi.fn(),
      dispose: vi.fn(),
    })),
  }));
  const { initDatabase } = await import('../src/memory/db.js');
  initDatabase({ quiet: true });
  const { startGatewayHttpServer } = await import(
    '../src/gateway/gateway-http-server.js'
  );
  startGatewayHttpServer();
  if (!handler) throw new Error('Gateway HTTP server did not initialize.');
  return handler;
}

interface Sent {
  status: number;
  body: string;
  headers: Record<string, unknown>;
}

async function send(
  handler: Handler,
  params: {
    method: string;
    url: string;
    token?: string;
    cookie?: string;
    body?: unknown;
    onConnect?: (disconnect: () => void) => void;
  },
): Promise<Sent> {
  const form = params.body instanceof URLSearchParams ? params.body : null;
  const req = Object.assign(
    Readable.from(
      params.body === undefined
        ? []
        : [Buffer.from(form ? form.toString() : JSON.stringify(params.body))],
    ),
    {
      method: params.method,
      url: params.url,
      headers: {
        host: '127.0.0.1:9090',
        origin: form ? HOSTED_TEST_ISSUER : ORIGIN,
        'sec-fetch-site': 'same-origin',
        ...(params.body === undefined
          ? {}
          : {
              'content-type': form
                ? 'application/x-www-form-urlencoded'
                : 'application/json',
            }),
        ...(params.token ? { authorization: `Bearer ${params.token}` } : {}),
        ...(params.cookie ? { cookie: params.cookie } : {}),
      },
      socket: { remoteAddress: '127.0.0.1' },
    },
  );
  const result: Sent = { status: 0, body: '', headers: {} };
  const responseEvents = new EventEmitter();
  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader: vi.fn((name: string, value: unknown) => {
      result.headers[name.toLowerCase()] = value;
    }),
    getHeader: vi.fn((name: string) => result.headers[name.toLowerCase()]),
    on: responseEvents.on.bind(responseEvents),
    once: responseEvents.once.bind(responseEvents),
    off: responseEvents.off.bind(responseEvents),
    writeHead(status: number, headers?: Record<string, unknown>) {
      result.status = status;
      for (const [name, value] of Object.entries(headers ?? {})) {
        result.headers[name.toLowerCase()] = value;
      }
      res.headersSent = true;
      return res;
    },
    write(chunk: unknown) {
      result.body += String(chunk);
      return true;
    },
    end(chunk?: unknown) {
      if (chunk != null) result.body += String(chunk);
      res.writableEnded = true;
    },
    destroy() {
      if (res.destroyed) return;
      res.destroyed = true;
      res.writableEnded = true;
      req.destroy();
      responseEvents.emit('close');
    },
  };
  params.onConnect?.(res.destroy);
  try {
    handler(req as never, res as never);
    await vi.waitFor(() => expect(res.headersSent).toBe(true));
    return result;
  } finally {
    res.destroy();
  }
}

async function mintToken(
  handler: Handler,
  body: Record<string, unknown>,
  auth: { token?: string; cookie?: string } = { token: WEB_TOKEN },
): Promise<{ status: number; token?: string; error?: string }> {
  const response = await send(handler, {
    method: 'POST',
    url: '/api/admin/tokens',
    body: { label: 'probe', ...body },
    ...auth,
  });
  const parsed = JSON.parse(response.body) as {
    token?: string;
    error?: string;
  };
  return { status: response.status, ...parsed };
}

beforeEach(() => {
  vi.stubEnv('HOME', makeTempHome());
});

describe('S5: scoped sessions get the API-token rule on every /api route', () => {
  const routes: Array<[string, string, unknown?]> = [
    ['POST', '/api/notes', { operation: 'create', title: 'probe page' }],
    ['GET', '/api/history?sessionId=probe-session'],
    ['GET', '/api/data-controls'],
    ['GET', '/api/system/files'],
    ['GET', '/api/artifact?path=probe.txt'],
  ];
  const scopedClaims = [{ actions: [] }, { roles: ['admin:auditor'] }];

  test.each(routes)(
    'a scoped session is refused %s %s like a token',
    async (method, url, body) => {
      const handler = await startGateway();
      for (const claims of scopedClaims) {
        const minted = await mintToken(handler, { claims });
        const viaToken = await send(handler, {
          method,
          url,
          body,
          token: minted.token,
        });
        const viaSession = await send(handler, {
          method,
          url,
          body,
          cookie: await sessionCookie(claims),
        });
        expect([viaToken.status, viaSession.status]).toEqual([403, 403]);
      }
    },
  );

  test('the live event stream needs the overview action it streams', async () => {
    const handler = await startGateway();
    for (const [claims, status] of [
      [{ actions: [] }, 403],
      [{ roles: ['admin:auditor'] }, 200],
    ] as const) {
      const minted = await mintToken(handler, { claims });
      for (const auth of [
        { token: minted.token },
        { cookie: await sessionCookie(claims) },
      ]) {
        const response = await send(handler, {
          method: 'GET',
          url: '/api/events',
          ...auth,
        });
        expect(response.status).toBe(status);
      }
    }
  });

  test('an unscoped session and a scoped one holding the action still pass', async () => {
    const handler = await startGateway();
    for (const claims of [
      {},
      { actions: ['data_controls.read'] },
      { actions: ['*'] },
    ]) {
      const response = await send(handler, {
        method: 'GET',
        url: '/api/data-controls',
        cookie: await sessionCookie(claims),
      });
      expect(response.status).toBe(200);
    }
  });
});

describe('MCP Apps: a view asks through the caller, and its frame holds nothing', () => {
  const request = {
    method: 'POST',
    url: '/api/mcp-apps/request',
    body: {
      server: 'not-configured',
      resourceUri: 'ui://weather/forecast.html',
      method: 'resources/read',
      params: { uri: 'ui://weather/forecast.html' },
    },
  };

  test("a view's request needs sign-in and the grant to chat", async () => {
    const handler = await startGateway();
    const reader = await mintToken(handler, {
      claims: { actions: ['artifacts.read'] },
    });
    const chatter = await mintToken(handler, {
      claims: { actions: ['chat.send'] },
    });

    const statuses = [];
    for (const auth of [
      {},
      { token: reader.token },
      { cookie: await sessionCookie({ actions: ['artifacts.read'] }) },
      // Past the gate the route answers for itself: no such MCP server.
      { token: chatter.token },
      { token: WEB_TOKEN },
    ]) {
      statuses.push((await send(handler, { ...request, ...auth })).status);
    }

    expect(statuses).toEqual([401, 403, 403, 404, 404]);
  });

  async function gatewayWithWeatherServer(options: McpAppServerOptions = {}) {
    const handler = await startGateway();
    const server = await startMcpAppServer(options);
    onTestFinished(server.close);
    const { updateRuntimeConfig } = await import(
      '../src/config/runtime-config.js'
    );
    updateRuntimeConfig((draft) => {
      draft.mcpServers = { weather: { transport: 'http', url: server.url } };
    });
    return { handler, server };
  }

  test("a view's request is answered with its server's result", async () => {
    const { handler } = await gatewayWithWeatherServer();

    const response = await send(handler, {
      ...request,
      body: { ...request.body, server: 'weather' },
      token: WEB_TOKEN,
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      result: {
        contents: [{ uri: FORECAST_VIEW_URI, text: FORECAST_VIEW_HTML }],
      },
    });
  });

  test("a view's request ends when its caller disconnects", async () => {
    const { handler, server } = await gatewayWithWeatherServer({
      silent: 'resources/read',
    });
    const hangUp: Array<() => void> = [];

    const response = send(handler, {
      ...request,
      body: { ...request.body, server: 'weather' },
      token: WEB_TOKEN,
      onConnect: (disconnect) => hangUp.push(disconnect),
    });
    await vi.waitFor(() =>
      expect(server.seen.map((seen) => seen.method)).toContain(
        'resources/read',
      ),
    );
    for (const listener of hangUp) listener();

    expect((await response).status).toBe(502);
  });

  test('the frame page is served without sign-in, sandboxed, with no domain it was not given well-formed', async () => {
    const handler = await startGateway();
    const csp = JSON.stringify({
      connectDomains: [
        'https://api.weather.example',
        'https://ok.example; script-src *',
        '*',
        'http://plain.example',
      ],
      resourceDomains: ["'unsafe-eval'", 'data:', 'https://*.cdn.example:8443'],
    });

    const response = await send(handler, {
      method: 'GET',
      url: `/api/mcp-apps/frame?csp=${encodeURIComponent(csp)}`,
    });

    expect(response.status).toBe(200);
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none'; " +
        "script-src 'unsafe-inline' https://*.cdn.example:8443; " +
        "style-src 'unsafe-inline' https://*.cdn.example:8443; " +
        'img-src data: https://*.cdn.example:8443; ' +
        'font-src https://*.cdn.example:8443; ' +
        'media-src data: https://*.cdn.example:8443; ' +
        'connect-src https://api.weather.example; ' +
        "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
        "sandbox allow-scripts allow-forms; frame-ancestors 'self'",
    );
    expect(response.body).not.toContain('weather.example');
  });

  test('a frame page asked for nothing reaches nothing', async () => {
    const handler = await startGateway();

    const response = await send(handler, {
      method: 'GET',
      url: '/api/mcp-apps/frame?csp=%7Bnot-json',
    });

    expect(response.headers['content-security-policy']).toContain(
      "font-src 'none'; media-src data:; connect-src 'none'; frame-src 'none'",
    );
  });
});

describe('S6: a minted token never exceeds its minter', () => {
  const securityManager = () =>
    sessionCookie({ roles: ['admin.security_manager'] });

  test.each([
    [{ actions: ['*'] }],
    [{ actions: ['admin.config.reload'] }],
    [{ actions: ['admin:*'] }],
    [{ roles: ['admin:owner'] }],
    [{ actions: ['admin.terminal.start'] }],
    [{ claims: { actions: ['chat.send'], owner: true } }],
  ])('a security manager cannot mint %j', async (body) => {
    const handler = await startGateway();

    const minted = await mintToken(handler, body, {
      cookie: await securityManager(),
    });

    expect(minted.status).toBe(403);
    expect(minted.token).toBeUndefined();
  });

  test('a security manager mints within its own claims; unscoped callers mint anything', async () => {
    const handler = await startGateway();

    const within = await mintToken(
      handler,
      { actions: ['admin.policy.write', 'secret.list_metadata'] },
      { cookie: await securityManager() },
    );
    const wildcard = await mintToken(handler, { actions: ['*'] });

    expect(within.status).toBe(201);
    expect(wildcard.status).toBe(201);
    const reload = await send(handler, {
      method: 'POST',
      url: '/api/admin/config/reload',
      token: within.token,
    });
    expect(reload.status).toBe(403);
  });

  test('approving a device needs the claims the device token gets', async () => {
    const handler = await startGateway();
    const { startDeviceGrant } = await import(
      '../src/gateway/device-grants.js'
    );
    const grant = startDeviceGrant({
      clientName: 'Probe phone',
      sourceIp: null,
      origin: ORIGIN,
    });

    const response = await send(handler, {
      method: 'POST',
      url: `/api/admin/devices/${encodeURIComponent(grant.user_code)}`,
      body: { approve: true },
      cookie: await securityManager(),
    });

    expect(response.status).toBe(403);
  });
});

describe('M16: only a launch token is accepted at /auth/callback', () => {
  test.each([
    ['a session cookie', { typ: 'session', sub: 'user_a' }],
    ['an untyped token', { sub: 'user_a' }],
    [
      'a device handoff pass',
      { typ: 'device-handoff', sub: 'user_a', jti: 'j' },
    ],
  ])('refuses %s', async (_label, payload) => {
    const handler = await startGateway();
    const now = Math.floor(Date.now() / 1000);
    const token = sign({
      aud: HOSTED_TEST_AUDIENCE,
      exp: now + 60,
      session_exp: now + 600,
      jti: 'auth-invariant',
      ...payload,
    });

    const response = await send(handler, {
      method: 'POST',
      url: '/auth/callback',
      body: new URLSearchParams({ token }),
    });

    expect(response.status).toBe(401);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  test('accepts a launch token', async () => {
    const handler = await startGateway();

    const response = await send(handler, {
      method: 'POST',
      url: '/auth/callback',
      body: createHostedLaunchForm(AUTH_SECRET, '*'),
    });

    expect(response.status).toBe(303);
    expect(String(response.headers['set-cookie'])).toContain(
      `${SESSION_COOKIE_NAME}=`,
    );
  });
});

describe('runtime route list covers the agent tool callbacks', () => {
  test('every sessionless scope route is an agent runtime route', async () => {
    const { SESSIONLESS_ROUTES } = await import(
      '../src/scopes/scope-runtime-auth.js'
    );
    const { resolveAdminRbacAction } = await import(
      '../src/security/admin-rbac.js'
    );
    for (const route of SESSIONLESS_ROUTES) {
      expect([route, resolveAdminRbacAction(route, 'POST')]).toEqual([
        route,
        'agent.runtime',
      ]);
    }
  });

  test('the runtime token reaches the payment-card lookup', async () => {
    const handler = await startGateway();
    const { resolveAgentRuntimeToken } = await import(
      '../src/security/agent-runtime-token.js'
    );

    const response = await send(handler, {
      method: 'POST',
      url: '/api/browser/payment-card',
      body: { host: 'example.com' },
      token: resolveAgentRuntimeToken(),
    });

    expect(response.status).toBe(200);
  });
});

describe('stored expiry: verify and prune apply one rule', () => {
  test.each(['+010000-01-01T00:00:00.000Z', '-000001-01-01T00:00:00.000Z'])(
    'rejects expiry %s at mint',
    async (expiresAt) => {
      const handler = await startGateway();

      const minted = await mintToken(handler, {
        actions: ['status.read'],
        expiresAt,
      });

      expect(minted.status).toBe(400);
    },
  );

  test('a far-future token stays valid after a prune', async () => {
    const handler = await startGateway();
    const far = await mintToken(handler, {
      actions: ['status.read'],
      expiresAt: '9999-12-31T00:00:00.000Z',
    });
    await mintToken(handler, { actions: ['status.read'] });

    const status = await send(handler, {
      method: 'GET',
      url: '/api/status',
      token: far.token,
    });

    expect(status.status).toBe(200);
  });

  test.each([
    ['2026-01-01T00:00:00.000Z', true],
    ['2099-01-01T00:00:00.000Z', false],
    ['+010000-01-01T00:00:00.000Z', true],
    ['2099-01-01', true],
    [null, false],
  ] as const)(
    'isStoredExpiryPast(%s) = %s, as the SQL prune decides',
    async (expiresAt, past) => {
      const { isStoredExpiryPast, normalizeStoredExpiry } = await import(
        '../src/security/stored-expiry.js'
      );
      const now = new Date('2026-12-04T00:00:00.000Z');
      expect(isStoredExpiryPast(expiresAt, now)).toBe(past);
      if (expiresAt && /^\d{4}-.*Z$/.test(expiresAt)) {
        expect(isStoredExpiryPast(expiresAt, now)).toBe(
          expiresAt <= now.toISOString(),
        );
        expect(normalizeStoredExpiry(expiresAt, 'expiry')).toBe(expiresAt);
      }
    },
  );

  test('a publication takes the same expiry range', async () => {
    await startGateway();
    const { createPublication } = await import(
      '../src/security/app-publications.js'
    );
    const create = (expiresAt: string) =>
      createPublication({
        appId: 'app_a',
        policy: { kind: 'link' },
        expiresAt,
      });

    expect(create('9999-12-31T00:00:00.000Z').metadata.expires_at).toBe(
      '9999-12-31T00:00:00.000Z',
    );
    expect(() => create('+010000-01-01T00:00:00.000Z')).toThrow();
  });
});

test('plugin admin identity comes only from the verified hosted session', async () => {
  const handler = await startGateway();
  const { getPluginManager } = await import('../src/plugins/plugin-manager.js');
  const url = '/api/admin/demo/review';
  const action = 'admin.overview.read';
  getPluginManager().adminRoutes.register('demo', {
    method: 'POST',
    path: url,
    rbacAction: action,
    handler({ res, hostedSession }) {
      res.writeHead(200);
      res.end(JSON.stringify(hostedSession ?? null));
    },
  });
  const request = { method: 'POST', url, body: { sub: 'fake', mfa: true } };
  const cookie = await sessionCookie({
    actions: [action],
    tenantId: 'tenant-a',
    amr: ['mfa'],
    accountType: 'human',
    shared: false,
    privateField: 'ignored',
  });
  const ok = await send(handler, { ...request, cookie });
  expect(JSON.parse(ok.body)).toEqual({
    subject: 'user_a',
    tenantId: 'tenant-a',
    individual: true,
    mfa: true,
    explicitAction: true,
  });
  const weak = await send(handler, {
    ...request,
    cookie: await sessionCookie({
      actions: ['*'],
      shared: true,
      accountType: 'human',
    }),
  });
  expect(JSON.parse(weak.body)).toEqual({
    subject: 'user_a',
    tenantId: null,
    individual: false,
    mfa: false,
    explicitAction: false,
  });
  const scoped = await mintToken(handler, { claims: { actions: [action] } });
  expect(scoped.token).toBeTruthy();
  for (const auth of [
    { token: WEB_TOKEN },
    { cookie, token: WEB_TOKEN },
    { token: scoped.token, cookie },
  ]) {
    expect((await send(handler, { ...request, ...auth })).body).toBe('null');
  }
  expect(
    (await send(handler, { ...request, cookie: cookie + 'invalid' })).status,
  ).toBe(401);
  expect(
    (
      await send(handler, {
        ...request,
        cookie: await sessionCookie({ actions: [] }),
      })
    ).status,
  ).toBe(403);
});
