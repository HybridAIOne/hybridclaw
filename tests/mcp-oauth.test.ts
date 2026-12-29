import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

const ORIGINAL_HYBRIDCLAW_DATA_DIR = process.env.HYBRIDCLAW_DATA_DIR;

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-mcp-oauth-'));
  tempDirs.push(dir);
  return dir;
}

async function importFreshMcpOAuth(homeDir: string) {
  vi.resetModules();
  process.env.HYBRIDCLAW_DATA_DIR = homeDir;
  return await import('../src/mcp/mcp-oauth.ts');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  if (ORIGINAL_HYBRIDCLAW_DATA_DIR === undefined) {
    delete process.env.HYBRIDCLAW_DATA_DIR;
  } else {
    process.env.HYBRIDCLAW_DATA_DIR = ORIGINAL_HYBRIDCLAW_DATA_DIR;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface RecordedRequest {
  url: string;
  method: string;
  body: URLSearchParams | Record<string, unknown> | null;
}

function stubOAuthServerFetch(options?: {
  withProtectedResourceMetadata?: boolean;
  registrationFails?: boolean;
  tokenResponse?: Record<string, unknown>;
}): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  const tokenResponse = options?.tokenResponse ?? {
    access_token: 'access-1',
    refresh_token: 'refresh-1',
    expires_in: 3600,
    scope: 'mcp.read',
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      let body: RecordedRequest['body'] = null;
      if (init?.body instanceof URLSearchParams) {
        body = init.body;
      } else if (typeof init?.body === 'string') {
        body = JSON.parse(init.body) as Record<string, unknown>;
      }
      requests.push({ url, method, body });

      if (url.includes('/.well-known/oauth-protected-resource')) {
        if (options?.withProtectedResourceMetadata === false) {
          return jsonResponse({ error: 'not found' }, 404);
        }
        if (
          url !==
          'https://mcp.example.com/.well-known/oauth-protected-resource/mcp'
        ) {
          return jsonResponse({ error: 'not found' }, 404);
        }
        return jsonResponse({
          resource: 'https://mcp.example.com/mcp',
          authorization_servers: ['https://auth.example.com'],
          scopes_supported: ['mcp.read', 'mcp.write'],
        });
      }
      if (url.includes('/.well-known/oauth-authorization-server')) {
        if (!url.startsWith('https://auth.example.com/')) {
          return jsonResponse({ error: 'not found' }, 404);
        }
        return jsonResponse({
          issuer: 'https://auth.example.com',
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
          registration_endpoint: 'https://auth.example.com/register',
        });
      }
      if (url.includes('/.well-known/openid-configuration')) {
        return jsonResponse({ error: 'not found' }, 404);
      }
      if (url === 'https://auth.example.com/register') {
        if (options?.registrationFails) {
          return jsonResponse({ error: 'access_denied' }, 403);
        }
        return jsonResponse({ client_id: 'client-123' }, 201);
      }
      if (url === 'https://auth.example.com/token') {
        return jsonResponse(tokenResponse);
      }
      return jsonResponse({ error: 'unexpected request' }, 500);
    }),
  );
  return requests;
}

test('start + complete flow discovers metadata, registers a client, and stores tokens', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  const requests = stubOAuthServerFetch();

  const started = await mod.startMcpOAuthFlow({
    serverName: 'linear',
    serverUrl: 'https://mcp.example.com/mcp',
    redirectUri: 'http://127.0.0.1:8787/api/mcp/oauth/callback',
  });

  const authUrl = new URL(started.authorizationUrl);
  expect(authUrl.origin + authUrl.pathname).toBe(
    'https://auth.example.com/authorize',
  );
  expect(authUrl.searchParams.get('client_id')).toBe('client-123');
  expect(authUrl.searchParams.get('response_type')).toBe('code');
  expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authUrl.searchParams.get('resource')).toBe(
    'https://mcp.example.com/mcp',
  );
  expect(authUrl.searchParams.get('scope')).toBe('mcp.read mcp.write');
  expect(authUrl.searchParams.get('state')).toBe(started.state);

  const completed = await mod.completeMcpOAuthFlow({
    state: started.state,
    code: 'auth-code-1',
  });
  expect(completed.serverName).toBe('linear');

  const tokenRequest = requests.find(
    (request) => request.url === 'https://auth.example.com/token',
  );
  expect(tokenRequest).toBeTruthy();
  const tokenBody = tokenRequest?.body as URLSearchParams;
  expect(tokenBody.get('grant_type')).toBe('authorization_code');
  expect(tokenBody.get('code')).toBe('auth-code-1');
  expect(tokenBody.get('resource')).toBe('https://mcp.example.com/mcp');
  const verifier = tokenBody.get('code_verifier') || '';
  const expectedChallenge = createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  expect(authUrl.searchParams.get('code_challenge')).toBe(expectedChallenge);

  const record = mod.getMcpOAuthRecord('linear');
  expect(record?.tokens?.accessToken).toBe('access-1');
  expect(record?.tokens?.refreshToken).toBe('refresh-1');

  // Credentials live in the encrypted runtime secret store: the entry name
  // (hex of "linear") is visible, the token values are not.
  const storePath = path.join(homeDir, 'credentials.json');
  expect(fs.existsSync(storePath)).toBe(true);
  expect(fs.statSync(storePath).mode & 0o777).toBe(0o600);
  const rawStore = fs.readFileSync(storePath, 'utf-8');
  expect(rawStore).toContain('MCP_OAUTH_6C696E656172');
  expect(rawStore).not.toContain('access-1');
  expect(rawStore).not.toContain('refresh-1');
});

test('server names too long for hex encoding fall back to a digest secret name', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  stubOAuthServerFetch();
  const longName = `srv-${'a'.repeat(80)}`;

  const started = await mod.startMcpOAuthFlow({
    serverName: longName,
    serverUrl: 'https://mcp.example.com/mcp',
    redirectUri: 'http://127.0.0.1:8787/api/mcp/oauth/callback',
  });
  await mod.completeMcpOAuthFlow({ state: started.state, code: 'code-1' });

  expect(mod.getMcpOAuthRecord(longName)?.tokens?.accessToken).toBe('access-1');
  const rawStore = fs.readFileSync(
    path.join(homeDir, 'credentials.json'),
    'utf-8',
  );
  expect(rawStore).toContain('MCP_OAUTH_H_');

  expect(mod.clearMcpOAuth(longName)).toBe(true);
  expect(mod.getMcpOAuthRecord(longName)).toBeNull();
});

test('falls back to the server origin as issuer without protected resource metadata', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/.well-known/oauth-protected-resource')) {
        return jsonResponse({ error: 'not found' }, 404);
      }
      if (
        url === 'https://mcp.example.com/.well-known/oauth-authorization-server'
      ) {
        return jsonResponse({
          authorization_endpoint: 'https://mcp.example.com/authorize',
          token_endpoint: 'https://mcp.example.com/token',
          registration_endpoint: 'https://mcp.example.com/register',
        });
      }
      if (url === 'https://mcp.example.com/register') {
        return jsonResponse({ client_id: 'client-xyz' }, 201);
      }
      return jsonResponse({ error: 'not found' }, 404);
    }),
  );

  const started = await mod.startMcpOAuthFlow({
    serverName: 'local',
    serverUrl: 'https://mcp.example.com/mcp',
    redirectUri: 'http://127.0.0.1:8787/api/mcp/oauth/callback',
  });
  expect(
    started.authorizationUrl.startsWith('https://mcp.example.com/authorize?'),
  ).toBe(true);
  expect(new URL(started.authorizationUrl).searchParams.get('resource')).toBe(
    'https://mcp.example.com/mcp',
  );
});

test('start fails with a clear error when registration is unsupported', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/.well-known/oauth-authorization-server')) {
        return jsonResponse({
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
        });
      }
      return jsonResponse({ error: 'not found' }, 404);
    }),
  );

  await expect(
    mod.startMcpOAuthFlow({
      serverName: 'noreg',
      serverUrl: 'https://mcp.example.com/mcp',
      redirectUri: 'http://127.0.0.1:8787/api/mcp/oauth/callback',
    }),
  ).rejects.toThrow(/dynamic client registration/);
});

test('complete rejects unknown state', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await expect(
    mod.completeMcpOAuthFlow({ state: 'bogus', code: 'code' }),
  ).rejects.toThrow(/Unknown or expired/);
});

async function seedConnectedServer(
  mod: Awaited<ReturnType<typeof importFreshMcpOAuth>>,
  tokenOverrides?: Record<string, unknown>,
): Promise<void> {
  stubOAuthServerFetch({
    tokenResponse: {
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_in: 3600,
      ...tokenOverrides,
    },
  });
  const started = await mod.startMcpOAuthFlow({
    serverName: 'linear',
    serverUrl: 'https://mcp.example.com/mcp',
    redirectUri: 'http://127.0.0.1:8787/api/mcp/oauth/callback',
  });
  await mod.completeMcpOAuthFlow({ state: started.state, code: 'code-1' });
}

test('ensureFreshMcpAccessToken returns the stored token while valid', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod);

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no network expected');
    }),
  );
  await expect(mod.ensureFreshMcpAccessToken('linear')).resolves.toBe(
    'access-1',
  );
});

test('ensureFreshMcpAccessToken refreshes expired tokens and persists the result', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod, { expires_in: 1 });

  const requests = stubOAuthServerFetch({
    tokenResponse: { access_token: 'access-2', expires_in: 3600 },
  });
  await expect(mod.ensureFreshMcpAccessToken('linear')).resolves.toBe(
    'access-2',
  );
  const refreshRequest = requests.find(
    (request) => request.url === 'https://auth.example.com/token',
  );
  const body = refreshRequest?.body as URLSearchParams;
  expect(body.get('grant_type')).toBe('refresh_token');
  expect(body.get('refresh_token')).toBe('refresh-1');

  // Rotated refresh tokens are kept; missing ones fall back to the old token.
  const record = mod.getMcpOAuthRecord('linear');
  expect(record?.tokens?.accessToken).toBe('access-2');
  expect(record?.tokens?.refreshToken).toBe('refresh-1');
});

test('ensureFreshMcpAccessToken returns null when refresh fails', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod, { expires_in: 1 });

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse({ error: 'invalid_grant' }, 400)),
  );
  await expect(mod.ensureFreshMcpAccessToken('linear')).resolves.toBeNull();
});

test('resolveMcpServersForRuntime injects Authorization for oauth servers only', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod);

  const resolved = await mod.resolveMcpServersForRuntime({
    linear: {
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      auth: 'oauth',
      headers: { 'X-Extra': 'kept' },
    },
    plain: {
      transport: 'http',
      url: 'https://plain.example.com/mcp',
      headers: { Authorization: 'Bearer static' },
    },
    disabled: {
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      auth: 'oauth',
      enabled: false,
    },
    local: { transport: 'stdio', command: 'echo' },
  });

  expect(resolved.linear.headers).toEqual({
    'X-Extra': 'kept',
    Authorization: 'Bearer access-1',
  });
  expect(resolved.plain.headers).toEqual({ Authorization: 'Bearer static' });
  expect(resolved.disabled.headers).toBeUndefined();
  expect(resolved.local.headers).toBeUndefined();
});

test('getMcpOAuthStatus reports unauthorized, connected, and url changes', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);

  expect(
    mod.getMcpOAuthStatus('linear', {
      auth: 'oauth',
      url: 'https://mcp.example.com/mcp',
    }),
  ).toEqual({ method: 'oauth', state: 'unauthorized' });
  expect(mod.getMcpOAuthStatus('linear', { url: 'x' })).toEqual({
    method: 'none',
  });

  await seedConnectedServer(mod);
  expect(
    mod.getMcpOAuthStatus('linear', {
      auth: 'oauth',
      url: 'https://mcp.example.com/mcp',
    }).state,
  ).toBe('connected');

  // Pointing the config at a different URL invalidates stored credentials.
  expect(
    mod.getMcpOAuthStatus('linear', {
      auth: 'oauth',
      url: 'https://other.example.com/mcp',
    }).state,
  ).toBe('unauthorized');

  mod.clearMcpOAuth('linear');
  expect(
    mod.getMcpOAuthStatus('linear', {
      auth: 'oauth',
      url: 'https://mcp.example.com/mcp',
    }).state,
  ).toBe('unauthorized');
});

const LINEAR_CONFIG = {
  auth: 'oauth' as const,
  url: 'https://mcp.example.com/mcp',
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Token endpoint stub that holds every request until `release` is called. */
function stubHeldTokenEndpoint(): {
  calls: URLSearchParams[];
  release: (response: Response) => void;
} {
  const calls: URLSearchParams[] = [];
  const held = deferred<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init?.body as URLSearchParams);
      return (await held.promise).clone();
    }),
  );
  return { calls, release: held.resolve };
}

test('concurrent launches share one refresh request per server', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod, { expires_in: 1 });

  const endpoint = stubHeldTokenEndpoint();
  const launches = Promise.all([
    mod.ensureFreshMcpAccessToken('linear'),
    mod.ensureFreshMcpAccessToken('linear'),
    mod.ensureFreshMcpAccessToken('linear'),
  ]);
  await vi.waitFor(() => expect(endpoint.calls).toHaveLength(1));
  endpoint.release(
    jsonResponse({
      access_token: 'access-2',
      refresh_token: 'refresh-2',
      expires_in: 3600,
    }),
  );

  await expect(launches).resolves.toEqual(['access-2', 'access-2', 'access-2']);
  expect(endpoint.calls).toHaveLength(1);
  expect(endpoint.calls[0].get('refresh_token')).toBe('refresh-1');
  expect(mod.getMcpOAuthRecord('linear')?.tokens?.refreshToken).toBe(
    'refresh-2',
  );
});

test('a login that lands during a refresh is not overwritten', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod, { expires_in: 1 });

  const endpoint = stubHeldTokenEndpoint();
  const refresh = mod.ensureFreshMcpAccessToken('linear');
  await vi.waitFor(() => expect(endpoint.calls).toHaveLength(1));

  // The user logs in again while the refresh request is in flight.
  await seedConnectedServer(mod, {
    access_token: 'access-login',
    refresh_token: 'refresh-login',
  });
  endpoint.release(
    jsonResponse({ access_token: 'access-stale', expires_in: 3600 }),
  );

  await expect(refresh).resolves.toBe('access-login');
  expect(mod.getMcpOAuthRecord('linear')?.tokens).toMatchObject({
    accessToken: 'access-login',
    refreshToken: 'refresh-login',
  });
});

test('logout during a refresh stays logged out', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod, { expires_in: 1 });

  const endpoint = stubHeldTokenEndpoint();
  const refresh = mod.ensureFreshMcpAccessToken('linear');
  await vi.waitFor(() => expect(endpoint.calls).toHaveLength(1));
  expect(mod.clearMcpOAuth('linear')).toBe(true);
  endpoint.release(
    jsonResponse({ access_token: 'access-2', expires_in: 3600 }),
  );

  await expect(refresh).resolves.toBeNull();
  expect(mod.getMcpOAuthRecord('linear')).toBeNull();
});

test.each([
  ['before the callback', false],
  ['during the code exchange', true],
])('logout %s cancels the pending login', async (_label, duringExchange) => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  stubOAuthServerFetch();
  const started = await mod.startMcpOAuthFlow({
    serverName: 'linear',
    serverUrl: 'https://mcp.example.com/mcp',
    redirectUri: 'http://127.0.0.1:8787/api/mcp/oauth/callback',
  });

  let completion: Promise<unknown>;
  if (duringExchange) {
    const endpoint = stubHeldTokenEndpoint();
    completion = mod.completeMcpOAuthFlow({
      state: started.state,
      code: 'code-1',
    });
    await vi.waitFor(() => expect(endpoint.calls).toHaveLength(1));
    mod.clearMcpOAuth('linear');
    endpoint.release(
      jsonResponse({ access_token: 'access-1', expires_in: 3600 }),
    );
  } else {
    mod.clearMcpOAuth('linear');
    completion = mod.completeMcpOAuthFlow({
      state: started.state,
      code: 'code-1',
    });
  }

  await expect(completion).rejects.toThrow(/Restart the login flow/);
  expect(mod.getMcpOAuthRecord('linear')).toBeNull();
  expect(mod.getMcpOAuthStatus('linear', LINEAR_CONFIG).state).toBe(
    'unauthorized',
  );
});

test.each([
  ['rejected', 400, { error: 'invalid_grant' }, false],
  ['unavailable', 503, { error: 'temporarily_unavailable' }, true],
])(
  'a %s refresh reports refresh_failed until the next login',
  async (reason, status, payload, keepsTokens) => {
    const homeDir = makeTempHome();
    const mod = await importFreshMcpOAuth(homeDir);
    await seedConnectedServer(mod, { expires_in: 1 });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(payload, status)),
    );
    await expect(mod.ensureFreshMcpAccessToken('linear')).resolves.toBeNull();

    expect(mod.getMcpOAuthStatus('linear', LINEAR_CONFIG).state).toBe(
      'refresh_failed',
    );
    const record = mod.getMcpOAuthRecord('linear');
    expect(record?.refreshFailure?.reason).toBe(reason);
    expect(Boolean(record?.tokens)).toBe(keepsTokens);

    await seedConnectedServer(mod);
    expect(mod.getMcpOAuthStatus('linear', LINEAR_CONFIG).state).toBe(
      'connected',
    );
    expect(mod.getMcpOAuthRecord('linear')?.refreshFailure).toBeUndefined();
  },
);

test('a successful retry after an unavailable refresh clears the failure', async () => {
  const homeDir = makeTempHome();
  const mod = await importFreshMcpOAuth(homeDir);
  await seedConnectedServer(mod, { expires_in: 1 });

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse({ error: 'server_error' }, 503)),
  );
  await mod.ensureFreshMcpAccessToken('linear');

  stubOAuthServerFetch({
    tokenResponse: { access_token: 'access-2', expires_in: 3600 },
  });
  await expect(mod.ensureFreshMcpAccessToken('linear')).resolves.toBe(
    'access-2',
  );
  expect(mod.getMcpOAuthStatus('linear', LINEAR_CONFIG).state).toBe(
    'connected',
  );
});
