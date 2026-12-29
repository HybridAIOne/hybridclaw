import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_HYBRIDAI_API_KEY = process.env.HYBRIDAI_API_KEY;
const ORIGINAL_HYBRIDAI_BASE_URL = process.env.HYBRIDAI_BASE_URL;
const ORIGINAL_API_KEY = process.env.API_KEY;
const ORIGINAL_SSH_CONNECTION = process.env.SSH_CONNECTION;
const ORIGINAL_SSH_CLIENT = process.env.SSH_CLIENT;
const ORIGINAL_SSH_TTY = process.env.SSH_TTY;
const ORIGINAL_CI = process.env.CI;
const ORIGINAL_CONTAINER = process.env.CONTAINER;
const ORIGINAL_DOCKER_CONTAINER = process.env.DOCKER_CONTAINER;
const ORIGINAL_KUBERNETES_SERVICE_HOST = process.env.KUBERNETES_SERVICE_HOST;
const ORIGINAL_DISPLAY = process.env.DISPLAY;
const ORIGINAL_WAYLAND_DISPLAY = process.env.WAYLAND_DISPLAY;
const ORIGINAL_CWD = process.cwd();
const ORIGINAL_STDIN_IS_TTY = process.stdin.isTTY;
const ORIGINAL_STDOUT_IS_TTY = process.stdout.isTTY;

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-hybridai-auth-'));
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

async function importFreshHybridAIAuth(
  homeDir: string,
  options?: {
    readlineAnswers?: string[];
    spawnMock?: ReturnType<typeof vi.fn>;
  },
) {
  process.env.HOME = homeDir;
  process.chdir(homeDir);
  vi.resetModules();

  if (options?.readlineAnswers) {
    const answers = [...options.readlineAnswers];
    vi.doMock('node:readline/promises', () => ({
      default: {
        createInterface: () => ({
          question: vi.fn(async () => answers.shift() || ''),
          close: vi.fn(),
        }),
      },
    }));
    vi.doMock('../src/utils/secret-prompt.js', () => ({
      promptForSecretInput: vi.fn(async () => answers.shift() || ''),
    }));
  }

  if (options?.spawnMock) {
    vi.doMock('node:child_process', () => ({
      spawn: options.spawnMock,
    }));
  }

  return import('../src/auth/hybridai-auth.ts');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock('node:child_process');
  vi.doUnmock('node:readline/promises');
  vi.doUnmock('../src/utils/secret-prompt.js');
  vi.resetModules();
  restoreEnvVar('HOME', ORIGINAL_HOME);
  restoreEnvVar('HYBRIDAI_API_KEY', ORIGINAL_HYBRIDAI_API_KEY);
  restoreEnvVar('HYBRIDAI_BASE_URL', ORIGINAL_HYBRIDAI_BASE_URL);
  restoreEnvVar('API_KEY', ORIGINAL_API_KEY);
  restoreEnvVar('SSH_CONNECTION', ORIGINAL_SSH_CONNECTION);
  restoreEnvVar('SSH_CLIENT', ORIGINAL_SSH_CLIENT);
  restoreEnvVar('SSH_TTY', ORIGINAL_SSH_TTY);
  restoreEnvVar('CI', ORIGINAL_CI);
  restoreEnvVar('CONTAINER', ORIGINAL_CONTAINER);
  restoreEnvVar('DOCKER_CONTAINER', ORIGINAL_DOCKER_CONTAINER);
  restoreEnvVar('KUBERNETES_SERVICE_HOST', ORIGINAL_KUBERNETES_SERVICE_HOST);
  restoreEnvVar('DISPLAY', ORIGINAL_DISPLAY);
  restoreEnvVar('WAYLAND_DISPLAY', ORIGINAL_WAYLAND_DISPLAY);
  process.chdir(ORIGINAL_CWD);
  Object.defineProperty(process.stdin, 'isTTY', {
    value: ORIGINAL_STDIN_IS_TTY,
    configurable: true,
  });
  Object.defineProperty(process.stdout, 'isTTY', {
    value: ORIGINAL_STDOUT_IS_TTY,
    configurable: true,
  });
});

describe('HybridAI auth status', () => {
  it('reports missing credentials when no key is configured', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.chdir(homeDir);
    delete process.env.HYBRIDAI_API_KEY;

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toEqual({
      authenticated: false,
      path: path.join(homeDir, '.hybridclaw', 'credentials.json'),
      maskedApiKey: null,
      source: null,
      method: null,
    });
    expect(() => hybridAIAuth.getHybridAIApiKey()).toThrowError(
      expect.objectContaining({
        envVar: 'HYBRIDAI_API_KEY',
      }),
    );
  });

  it('resolves the API key from runtime secrets', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.chdir(homeDir);
    delete process.env.HYBRIDAI_API_KEY;
    vi.resetModules();

    const runtimeSecrets = await import('../src/security/runtime-secrets.ts');
    runtimeSecrets.saveRuntimeSecrets(
      { HYBRIDAI_API_KEY: 'hai-1234567890abcdef' },
      homeDir,
    );

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.getHybridAIApiKey()).toBe('hai-1234567890abcdef');
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toEqual({
      authenticated: true,
      path: path.join(homeDir, '.hybridclaw', 'credentials.json'),
      maskedApiKey: 'hai-…cdef',
      source: 'runtime-secrets',
      method: 'api-key',
    });
  });

  it('reports shell-exported API keys as env sourced', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.env.HYBRIDAI_API_KEY = 'hai-fedcba0987654321';

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toEqual({
      authenticated: true,
      path: path.join(homeDir, '.hybridclaw', 'credentials.json'),
      maskedApiKey: 'hai-…4321',
      source: 'env',
      method: 'api-key',
    });
  });

  it('uses local platform API_KEY before stored production keys for custom base URLs', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.env.HYBRIDAI_BASE_URL = 'http://localhost:5000';
    process.env.API_KEY = 'hai-local1234567890';
    delete process.env.HYBRIDAI_API_KEY;
    vi.resetModules();

    const runtimeSecrets = await import('../src/security/runtime-secrets.ts');
    runtimeSecrets.saveRuntimeSecrets(
      { HYBRIDAI_API_KEY: 'hai-prod1234567890' },
      homeDir,
    );

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.getHybridAIApiKey()).toBe('hai-local1234567890');
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toMatchObject({
      authenticated: true,
      maskedApiKey: 'hai-…7890',
      source: 'env',
    });
  });

  it('does not use generic API_KEY for the default production base URL', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.env.API_KEY = 'hai-local1234567890';
    delete process.env.HYBRIDAI_API_KEY;
    delete process.env.HYBRIDAI_BASE_URL;

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toMatchObject({
      authenticated: false,
      maskedApiKey: null,
      source: null,
      method: null,
    });
    expect(() => hybridAIAuth.getHybridAIApiKey()).toThrowError(
      expect.objectContaining({
        envVar: 'HYBRIDAI_API_KEY',
      }),
    );
  });
});

describe('HybridAI auth credential management', () => {
  it('requires a shell key before env import', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(() =>
      hybridAIAuth.importHybridAIEnvCredentials(homeDir),
    ).toThrowError(
      expect.objectContaining({
        envVar: 'HYBRIDAI_API_KEY',
      }),
    );
  });

  it('imports the current shell key into runtime secrets', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.env.HYBRIDAI_API_KEY = 'hai-import1234567890';

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    const result = hybridAIAuth.importHybridAIEnvCredentials(homeDir);

    expect(result).toMatchObject({
      method: 'env-import',
      maskedApiKey: 'hai-…7890',
      path: path.join(homeDir, '.hybridclaw', 'credentials.json'),
      validated: false,
    });
    const runtimeSecrets = await import('../src/security/runtime-secrets.ts');
    expect(runtimeSecrets.readStoredRuntimeSecret('HYBRIDAI_API_KEY')).toBe(
      'hai-import1234567890',
    );
    expect(fs.readFileSync(result.path, 'utf-8')).not.toContain(
      'hai-import1234567890',
    );
  });

  it('clears stored HybridAI credentials', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;
    process.chdir(homeDir);
    vi.resetModules();

    const runtimeSecrets = await import('../src/security/runtime-secrets.ts');
    runtimeSecrets.saveRuntimeSecrets(
      { HYBRIDAI_API_KEY: 'hai-clear1234567890' },
      homeDir,
    );

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    const filePath = hybridAIAuth.clearHybridAICredentials(homeDir);

    expect(filePath).toBe(
      path.join(homeDir, '.hybridclaw', 'credentials.json'),
    );
    expect(fs.existsSync(filePath)).toBe(false);
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toEqual({
      authenticated: false,
      path: filePath,
      maskedApiKey: null,
      source: null,
      method: null,
    });
  });
});

describe('HybridAI login helpers', () => {
  it('prefers headless login in SSH-like environments', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.env.SSH_CONNECTION = 'host 1 2';

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.selectDefaultHybridAILoginMethod()).toBe('device-code');
  });

  it('prefers browser login when a local interactive environment is available', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.SSH_CONNECTION;
    delete process.env.SSH_CLIENT;
    delete process.env.SSH_TTY;
    delete process.env.CI;
    delete process.env.CONTAINER;
    delete process.env.DOCKER_CONTAINER;
    delete process.env.KUBERNETES_SERVICE_HOST;
    if (process.platform === 'linux') {
      process.env.DISPLAY = ':0';
      delete process.env.WAYLAND_DISPLAY;
    }

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    expect(hybridAIAuth.selectDefaultHybridAILoginMethod()).toBe('browser');
  });

  it('stores a validated API key through the api-key login flow', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      configurable: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir, {
      readlineAnswers: ['n', 'hai-login1234567890'],
    });
    const result = await hybridAIAuth.loginHybridAIInteractive({
      method: 'api-key',
      homeDir,
    });

    expect(result).toMatchObject({
      method: 'api-key',
      maskedApiKey: 'hai-…7890',
      path: path.join(homeDir, '.hybridclaw', 'credentials.json'),
      validated: true,
    });
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toEqual({
      authenticated: true,
      path: result.path,
      maskedApiKey: 'hai-…7890',
      source: 'runtime-secrets',
      method: 'api-key',
    });
  });

  it('signs in through the device flow on headless shells', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      configurable: true,
    });
    const json = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    let polls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/.well-known/oauth-authorization-server')) {
          return json({
            issuer: 'https://hybridai.one',
            authorization_endpoint: 'https://hybridai.one/oauth/authorize',
            token_endpoint: 'https://hybridai.one/oauth/token',
            registration_endpoint: 'https://hybridai.one/oauth/register',
            userinfo_endpoint: 'https://hybridai.one/oauth/userinfo',
            device_authorization_endpoint:
              'https://hybridai.one/oauth/device_authorization',
          });
        }
        if (url.endsWith('/oauth/register')) {
          return json({ client_id: 'hac_device' }, 201);
        }
        if (url.endsWith('/oauth/device_authorization')) {
          return json({
            device_code: 'dev-1',
            user_code: 'WXKT-QMBD',
            verification_uri: 'https://hybridai.one/device',
            expires_in: 900,
            interval: 0,
          });
        }
        if (url.endsWith('/oauth/token')) {
          polls += 1;
          if (polls === 1) return json({ error: 'authorization_pending' }, 400);
          return json({
            access_token: 'hao_device-token',
            refresh_token: 'hor_device-refresh',
            expires_in: 3600,
            scope: 'profile api mcp',
          });
        }
        if (url.endsWith('/oauth/userinfo')) {
          return json({ sub: 'user-1', email: 'max@example.com' });
        }
        if (url.includes('/api/v1/bot-management/bots')) {
          return json({ data: [] });
        }
        return json(
          { error: `unexpected ${url} ${init?.method ?? 'GET'}` },
          404,
        );
      }),
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir, {
      readlineAnswers: [],
    });
    const result = await hybridAIAuth.loginHybridAIInteractive({
      method: 'device-code',
      homeDir,
    });

    expect(result).toMatchObject({
      method: 'device-code',
      maskedApiKey: 'hao_…oken',
      validated: true,
      account: { email: 'max@example.com' },
    });
    expect(logSpy).toHaveBeenCalledWith('  https://hybridai.one/device');
    expect(logSpy).toHaveBeenCalledWith('and enter the code:  WXKT-QMBD');
    expect(hybridAIAuth.getHybridAIAuthStatus(homeDir)).toMatchObject({
      authenticated: true,
      method: 'oauth',
      account: { email: 'max@example.com' },
    });
  });

  it('rejects interactive login when no tty is available', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: false,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: false,
      configurable: true,
    });

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    await expect(
      hybridAIAuth.loginHybridAIInteractive({
        method: 'browser',
        homeDir,
      }),
    ).rejects.toThrow('HybridAI login requires an interactive terminal.');
  });

  it('opens the API keys page, retries blank input, and extracts an API key from a URL', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      configurable: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );

    const spawnMock = vi.fn(() => {
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = vi.fn();
      queueMicrotask(() => child.emit('error', new Error('open failed')));
      return child;
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir, {
      readlineAnswers: [
        'yes',
        '',
        'https://hybridai.one/path?token=hai-browser1234567890',
      ],
      spawnMock,
    });
    const result = await hybridAIAuth.loginHybridAIInteractive({
      method: 'api-key',
      homeDir,
    });

    expect(spawnMock).toHaveBeenCalled();
    expect(result).toMatchObject({
      method: 'api-key',
      maskedApiKey: 'hai-…7890',
      path: path.join(homeDir, '.hybridclaw', 'credentials.json'),
      validated: true,
    });
    expect(logSpy).toHaveBeenCalledWith('Please enter a value.');
    expect(logSpy).toHaveBeenCalledWith(
      'Could not auto-open browser. Open the link manually.',
    );
  });

  it('can retry after validation errors and eventually save a validated key', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      configurable: true,
    });

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir, {
      readlineAnswers: [
        'n',
        'hai-first1234567890',
        'y',
        'hai-second1234567890',
      ],
    });
    const result = await hybridAIAuth.loginHybridAIInteractive({
      method: 'api-key',
      homeDir,
    });

    expect(result).toMatchObject({
      method: 'api-key',
      maskedApiKey: 'hai-…7890',
      validated: true,
    });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Validation failed: Could not validate API key (network down).',
      ),
    );
  });

  it('can save an unvalidated key after a JSON validation error', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    delete process.env.HYBRIDAI_API_KEY;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      configurable: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'bad key' } }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir, {
      readlineAnswers: ['n', 'hai-saveanyway1234567890', 'n', 'y'],
    });
    const result = await hybridAIAuth.loginHybridAIInteractive({
      method: 'api-key',
      homeDir,
    });

    expect(result).toMatchObject({
      method: 'api-key',
      maskedApiKey: 'hai-…7890',
      validated: false,
    });
    expect(logSpy).toHaveBeenCalledWith('Validation failed: bad key');
  });

  it('uses env import when requested explicitly', async () => {
    const homeDir = makeTempHome();
    process.env.HOME = homeDir;
    process.env.HYBRIDAI_API_KEY = 'hai-autoimport1234567890';

    const hybridAIAuth = await importFreshHybridAIAuth(homeDir);
    const result = await hybridAIAuth.loginHybridAIInteractive({
      method: 'import',
      homeDir,
    });

    expect(result).toMatchObject({
      method: 'env-import',
      maskedApiKey: 'hai-…7890',
      validated: false,
    });
  });
});
