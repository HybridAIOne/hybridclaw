import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

vi.mock('node:dns/promises', () => import('./helpers/public-dns.ts'));

type ManagedCloudPlaywrightModule = {
  chromium: {
    connectOverCDP(
      endpointURL: string,
      options?: { headers?: Record<string, string> },
    ): Promise<unknown>;
  };
};

let tempRoot = '';
const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_MASTER_KEY = process.env.HYBRIDCLAW_MASTER_KEY;

function makeTempRoot(): string {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-managed-browser-'));
  return tempRoot;
}

// Built after vi.resetModules() so the host shares the test's db and audit.
async function testHost() {
  const { createBrowserProviderHost } = await import(
    '../src/browser/provider-host.js'
  );
  return createBrowserProviderHost({ allowPrivateNetwork: false });
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
    text: vi.fn(async () => JSON.stringify(body)),
  };
}

function writeAgentSecretPolicy(
  root: string,
  agentId: string,
  secretId = 'TEST_BROWSER_PASSWORD',
): void {
  const policyDir = path.join(
    root,
    '.hybridclaw',
    'data',
    'agents',
    agentId,
    'workspace',
    '.hybridclaw',
  );
  fs.mkdirSync(policyDir, { recursive: true });
  fs.writeFileSync(
    path.join(policyDir, 'policy.yaml'),
    [
      'secret:',
      '  default: deny',
      '  rules:',
      '    - action: allow',
      '      when:',
      '        predicate: secret_resolve_allowed',
      '        source: store',
      `        id: ${secretId}`,
      '        sink: dom',
      '        skill: managed-login',
      '        host: "*.example"',
      '        selector: "#password"',
      '',
    ].join('\n'),
    'utf-8',
  );
}

async function saveManagedBrowserSecrets(
  secrets: Record<string, string>,
): Promise<void> {
  const { saveNamedRuntimeSecrets } = await import(
    '../src/security/runtime-secrets.js'
  );
  saveNamedRuntimeSecrets(secrets);
}

function createMockPlaywright(): {
  playwright: ManagedCloudPlaywrightModule;
  connectOverCDP: ReturnType<typeof vi.fn>;
  browser: {
    contexts: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  page: {
    screenshot: ReturnType<typeof vi.fn>;
    goto: ReturnType<typeof vi.fn>;
    pdf: ReturnType<typeof vi.fn>;
    setInputFiles: ReturnType<typeof vi.fn>;
  };
  emitConsole: (level: string, text: string) => void;
} {
  const consoleHandlers: Array<
    (message: { type(): string; text(): string }) => void
  > = [];
  const page = {
    evaluate: vi.fn(async (fn: () => unknown) => await fn()),
    screenshot: vi.fn(async () => Buffer.from('managed-png')),
    pdf: vi.fn(async () => Buffer.from('managed-pdf')),
    goto: vi.fn(async () => undefined),
    goBack: vi.fn(async () => undefined),
    goForward: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    fill: vi.fn(async () => undefined),
    setInputFiles: vi.fn(async () => undefined),
    url: vi.fn(() => 'https://allowed.example/login'),
    on: vi.fn(
      (
        event: 'console',
        handler: (message: { type(): string; text(): string }) => void,
      ) => {
        if (event === 'console') consoleHandlers.push(handler);
      },
    ),
    mouse: { wheel: vi.fn(async () => undefined) },
    waitForSelector: vi.fn(async () => undefined),
    locator: vi.fn(() => ({
      fill: vi.fn(async () => undefined),
      pressSequentially: vi.fn(async () => undefined),
      evaluate: vi.fn(async () => undefined),
    })),
  };
  const context = {
    pages: vi.fn(() => [page]),
    newPage: vi.fn(async () => page),
  };
  const browser = {
    contexts: vi.fn(() => [context]),
    close: vi.fn(async () => undefined),
  };
  const connectOverCDP = vi.fn(async () => browser);
  return {
    playwright: {
      chromium: {
        connectOverCDP,
      },
    },
    connectOverCDP,
    browser,
    page,
    emitConsole: (level, text) => {
      for (const handler of consoleHandlers) {
        handler({
          type: () => level,
          text: () => text,
        });
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = '';
  }
  restoreEnvVar('HOME', ORIGINAL_HOME);
  restoreEnvVar('HYBRIDCLAW_MASTER_KEY', ORIGINAL_MASTER_KEY);
});

test.each([
  ['http://pool.example:8787', 'http://pool.example:8787'],
  ['http://pool.example:8787///', 'http://pool.example:8787'],
  [`http://pool.example/${'/'.repeat(50_000)}`, 'http://pool.example'],
  ['', 'http://127.0.0.1:8787'],
])(
  'managed cloud endpoint %# drops trailing slashes',
  async (input, expected) => {
    const { normalizeManagedCloudEndpointUrl } = await import(
      '../plugins/managed-cloud/src/provider.js'
    );

    expect(normalizeManagedCloudEndpointUrl(input)).toBe(expected);
  },
);

test('managed cloud browser provider leases, navigates, screenshots, audits, meters, and closes', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase, getRecentStructuredAuditForSession } = await import(
    '../src/memory/db.js'
  );
  const { getSessionUsageTotals } = await import('../src/memory/db.js');
  const { flushAuditTrail, verifyAuditSessionChain } = await import(
    '../src/audit/audit-trail.js'
  );
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });
  await saveManagedBrowserSecrets({
    MANAGED_BROWSER_POOL_TOKEN: 'pool-token',
  });

  const mock = createMockPlaywright();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse(
        {
          leaseId: 'lease-1',
          nodeId: 'node-a',
          cdpUrl: 'wss://pool.example/lease-1',
          startedAt: '2026-05-14T10:00:00.000Z',
          expiresAt: '2026-05-14T10:01:00.000Z',
          costUsd: 0.001,
        },
        201,
      ),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        verdict: 'allow',
        url: 'https://allowed.example/',
        reason: null,
        matchedRule: { host: 'allowed.example' },
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-1',
        endedAt: '2026-05-14T10:01:00.000Z',
        costUsd: 0.003,
      }),
    );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    endpointUrl: 'https://managed-browser.example',
    getPoolToken: () => 'pool-token',
    fetch: fetchMock,
    playwright: mock.playwright,
    pricing: {
      actionUsd: 0.0005,
    },
  });

  const session = await provider.launchSession({
    timeoutMs: 60_000,
    metering: {
      sessionId: 'session-managed',
      agentId: 'agent-managed',
      tenantId: 'tenant-a',
      auditRunId: 'run-managed',
    },
  });
  await session.navigate('https://allowed.example/');
  const screenshot = await session.screenshot();
  await provider.closeSession(session);

  expect(screenshot.toString()).toBe('managed-png');
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    'https://managed-browser.example/leases',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        Authorization: 'Bearer pool-token',
      }),
      body: JSON.stringify({
        tenantId: 'tenant-a',
        agentId: 'agent-managed',
        sessionId: 'session-managed',
        auditRunId: 'run-managed',
      }),
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    'https://managed-browser.example/leases/lease-1/navigation',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        tenantId: 'tenant-a',
        agentId: 'agent-managed',
        sessionId: 'session-managed',
        url: 'https://allowed.example/',
        method: 'GET',
      }),
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    'https://managed-browser.example/leases/lease-1',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(mock.connectOverCDP).toHaveBeenCalledWith(
    'wss://pool.example/lease-1',
    {
      headers: { Authorization: 'Bearer pool-token' },
    },
  );
  expect(mock.page.goto).toHaveBeenCalledWith(
    'https://allowed.example/',
    undefined,
  );
  expect(mock.browser.close).toHaveBeenCalledTimes(1);

  const totals = getSessionUsageTotals('session-managed');
  expect(totals.total_tool_calls).toBe(2);
  expect(totals.total_cost_usd).toBeCloseTo(0.004, 6);

  await flushAuditTrail();
  const auditEvents = getRecentStructuredAuditForSession(
    'session-managed',
    10,
  ).sort((left, right) => left.seq - right.seq);
  expect(auditEvents.map((event) => event.event_type)).toEqual([
    'browser.session_started',
    'browser.navigation',
    'browser.screenshot_taken',
    'browser.session_ended',
  ]);
  expect(JSON.parse(String(auditEvents[0]?.payload))).toMatchObject({
    provider: 'managed-cloud',
    tenantId: 'tenant-a',
    leaseId: 'lease-1',
    poolNodeId: 'node-a',
  });
  expect(JSON.parse(String(auditEvents[1]?.payload))).toMatchObject({
    verdict: 'allow',
    url: 'https://allowed.example/',
  });
  const chain = verifyAuditSessionChain('session-managed');
  expect(chain.ok).toBe(true);
  expect(chain.checkedRecords).toBe(4);
});

test('managed cloud browser provider falls back to agent id when tenant id is blank', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.js');
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });

  const mock = createMockPlaywright();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-agent',
        nodeId: 'node-a',
        cdpUrl: 'wss://pool.example/lease-agent',
        startedAt: '2026-05-14T10:00:00.000Z',
        expiresAt: '2026-05-14T10:01:00.000Z',
        costUsd: 0,
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-agent',
        endedAt: '2026-05-14T10:00:10.000Z',
        costUsd: 0,
      }),
    );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    endpointUrl: 'https://managed-browser.example',
    defaultTenantId: '   ',
    fetch: fetchMock,
    playwright: mock.playwright,
  });

  const session = await provider.launchSession({
    metering: {
      sessionId: 'session-agent-tenant',
      agentId: 'agent-managed',
      tenantId: '',
    },
  });
  await provider.closeSession(session);

  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    'https://managed-browser.example/leases',
    expect.objectContaining({
      body: JSON.stringify({
        tenantId: 'agent-managed',
        agentId: 'agent-managed',
        sessionId: 'session-agent-tenant',
        auditRunId: null,
      }),
    }),
  );
});

test('managed cloud browser provider returns guard denials before page navigation', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase, getRecentStructuredAuditForSession } = await import(
    '../src/memory/db.js'
  );
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });

  const mock = createMockPlaywright();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-deny',
        nodeId: 'node-a',
        cdpUrl: 'wss://pool.example/lease-deny',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        verdict: 'deny',
        url: 'https://tenant-b.example/',
        reason: 'host belongs to tenant-b',
      }),
    );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    fetch: fetchMock,
    playwright: mock.playwright,
  });
  const session = await provider.launchSession({
    metering: {
      sessionId: 'session-deny',
      agentId: 'agent-a',
      tenantId: 'tenant-a',
    },
  });

  await expect(session.navigate('https://tenant-b.example/')).rejects.toThrow(
    /host belongs to tenant-b/u,
  );
  expect(mock.page.goto).not.toHaveBeenCalled();
  await flushAuditTrail();
  const navigation = getRecentStructuredAuditForSession(
    'session-deny',
    10,
  ).find((event) => event.event_type === 'browser.navigation');
  expect(JSON.parse(String(navigation?.payload))).toMatchObject({
    verdict: 'deny',
    tenantId: 'tenant-a',
    url: 'https://tenant-b.example/',
  });
});

test('managed cloud browser provider audits session loss on CDP disconnect', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase, getRecentStructuredAuditForSession } = await import(
    '../src/memory/db.js'
  );
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });

  const mock = createMockPlaywright();
  mock.page.screenshot.mockRejectedValueOnce(new Error('Target closed'));
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-lost-client',
        nodeId: 'node-a',
        cdpUrl: 'wss://pool.example/lease-lost-client',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-lost-client',
        endedAt: '2026-05-14T10:01:00.000Z',
        costUsd: 0.001,
      }),
    );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    fetch: fetchMock,
    playwright: mock.playwright,
  });
  const session = await provider.launchSession({
    metering: {
      sessionId: 'session-lost-client',
      agentId: 'agent-a',
      tenantId: 'tenant-a',
      auditRunId: 'run-lost-client',
    },
  });

  await expect(session.screenshot()).rejects.toThrow(/Target closed/u);
  await provider.closeSession(session);

  await flushAuditTrail();
  const events = getRecentStructuredAuditForSession(
    'session-lost-client',
    10,
  ).map((entry) => JSON.parse(entry.payload));
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'browser.session_lost',
        provider: 'managed-cloud',
        tenantId: 'tenant-a',
        leaseId: 'lease-lost-client',
        poolNodeId: 'node-a',
        action: 'screenshot',
        reason: 'Target closed',
      }),
    ]),
  );
});

test('managed cloud browser provider supports upload, pdf, console, and waypoint actions', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase, getRecentStructuredAuditForSession } = await import(
    '../src/memory/db.js'
  );
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });
  await saveManagedBrowserSecrets({
    MANAGED_BROWSER_POOL_TOKEN: 'pool-token',
  });

  const mock = createMockPlaywright();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse(
        {
          leaseId: 'lease-actions',
          nodeId: 'node-a',
          cdpUrl: 'wss://pool.example/lease-actions',
          startedAt: null,
          expiresAt: null,
          costUsd: 0,
        },
        201,
      ),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-actions',
        endedAt: null,
        costUsd: 0,
      }),
    );

  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    endpointUrl: 'https://managed-browser.example',
    getPoolToken: () => 'pool-token',
    fetch: fetchMock,
    playwright: mock.playwright,
  });

  const session = await provider.launchSession({
    timeoutMs: 60_000,
    metering: {
      sessionId: 'session-actions',
      agentId: 'agent-actions',
      tenantId: 'tenant-a',
      auditRunId: 'run-actions',
      skillName: 'managed-login',
    },
  });

  mock.emitConsole('log', 'hello from page');
  await session.upload?.('#file', ['/tmp/example.txt']);
  const pdf = await session.pdf?.({ printBackground: true, format: 'A4' });
  const messages = await session.consoleMessages?.({ clear: true });
  await session.waypoint?.('browser_await_two_factor', {
    modality: 'totp',
    prompt: 'Enter code',
    sessionId: 'suspended-1',
  });
  await provider.closeSession(session);

  expect(mock.page.setInputFiles).toHaveBeenCalledWith('#file', [
    '/tmp/example.txt',
  ]);
  expect(mock.page.pdf).toHaveBeenCalledWith({
    printBackground: true,
    format: 'A4',
  });
  expect(pdf?.toString()).toBe('managed-pdf');
  expect(messages).toEqual([
    expect.objectContaining({
      level: 'log',
      text: 'hello from page',
    }),
  ]);

  await flushAuditTrail();
  const audit = getRecentStructuredAuditForSession('session-actions', 20).map(
    (entry) => JSON.parse(entry.payload),
  );
  expect(audit).toContainEqual(
    expect.objectContaining({
      type: 'browser.waypoint',
      provider: 'managed-cloud',
      waypoint: 'browser_await_two_factor',
      suspendedSessionId: 'suspended-1',
    }),
  );
});

test('managed cloud browser provider rejects unmetered sessions', async () => {
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  const mock = createMockPlaywright();
  const fetchMock = vi.fn();
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    fetch: fetchMock,
    playwright: mock.playwright,
  });

  await expect(provider.launchSession({})).rejects.toThrow(
    /requires metering\.sessionId and metering\.agentId/u,
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

test('managed cloud browser provider keeps F13 credential injection opaque', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  writeAgentSecretPolicy(root, 'agent-secret');
  vi.resetModules();

  const { initDatabase, getRecentStructuredAuditForSession } = await import(
    '../src/memory/db.js'
  );
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });
  await saveManagedBrowserSecrets({
    TEST_BROWSER_PASSWORD: 'opaque-managed-password',
  });

  const mock = createMockPlaywright();
  const fetchMock = vi.fn().mockResolvedValueOnce(
    jsonResponse({
      leaseId: 'lease-secret',
      nodeId: 'node-a',
      cdpUrl: 'wss://pool.example/lease-secret',
    }),
  );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    fetch: fetchMock,
    playwright: mock.playwright,
  });
  const session = await provider.launchSession({
    metering: {
      sessionId: 'session-secret',
      agentId: 'agent-secret',
      tenantId: 'tenant-a',
      skillName: 'managed-login',
      auditRunId: 'run-secret',
    },
  });

  await session.fill('#password', {
    source: 'store',
    id: 'TEST_BROWSER_PASSWORD',
  });

  expect(mock.page.fill).not.toHaveBeenCalled();
  const locator = mock.page.locator.mock.results[0]?.value;
  expect(locator.fill).toHaveBeenCalledWith('');
  expect(locator.pressSequentially).toHaveBeenCalledWith(
    'opaque-managed-password',
  );
  await flushAuditTrail();
  const payloads = getRecentStructuredAuditForSession('session-secret', 10).map(
    (entry) => JSON.parse(entry.payload),
  );
  expect(payloads).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'browser.credential_filled',
        secretRef: { source: 'store', id: 'TEST_BROWSER_PASSWORD' },
        selector: '#password',
      }),
    ]),
  );
  expect(JSON.stringify(payloads)).not.toContain('opaque-managed-password');
});

test('managed cloud browser provider advertises F13 and F14 hook parity', async () => {
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  const capabilities = new ManagedCloudBrowserProvider({
    host: await testHost(),
  }).getCapabilities();
  expect(capabilities).toEqual({
    credentialInjection: 'opaque-handle',
    waypointEvents: ['browser_await_two_factor', 'browser_resume_interaction'],
  });
});

// The gateway launches with timeoutMs 60s; that bounds the launch, not the
// pool lease lifetime, which would otherwise expire after one minute.
test('managed cloud browser provider does not derive lease ttlSeconds from launch timeoutMs', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.js');
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });

  const mock = createMockPlaywright();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-default-ttl',
        nodeId: 'node-a',
        cdpUrl: 'wss://pool.example/lease-default-ttl',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({ leaseId: 'lease-default-ttl', endedAt: null }),
    );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    endpointUrl: 'https://managed-browser.example',
    fetch: fetchMock,
    playwright: mock.playwright,
  });

  const session = await provider.launchSession({
    timeoutMs: 60_000,
    metering: {
      sessionId: 'session-default-ttl',
      agentId: 'agent-default-ttl',
    },
  });
  await provider.closeSession(session);

  const leaseBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
  expect(leaseBody).not.toHaveProperty('ttlSeconds');
});

test('managed cloud browser provider propagates closeSession abort signal to lease DELETE', async () => {
  const root = makeTempRoot();
  process.env.HOME = root;
  process.env.HYBRIDCLAW_MASTER_KEY = 'managed-browser-test-master-key';
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.js');
  const { ManagedCloudBrowserProvider } = await import(
    '../plugins/managed-cloud/src/provider.js'
  );
  initDatabase({ quiet: true, dbPath: path.join(root, 'usage.db') });

  const mock = createMockPlaywright();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse({
        leaseId: 'lease-abort',
        nodeId: 'node-a',
        cdpUrl: 'wss://pool.example/lease-abort',
      }),
    )
    .mockImplementationOnce(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('aborted'));
          });
        }),
    );
  const provider = new ManagedCloudBrowserProvider({
    host: await testHost(),
    endpointUrl: 'https://managed-browser.example',
    fetch: fetchMock,
    playwright: mock.playwright,
  });

  const session = await provider.launchSession({
    metering: {
      sessionId: 'session-abort',
      agentId: 'agent-abort',
    },
  });
  const controller = new AbortController();
  const closing = provider.closeSession(session, { signal: controller.signal });
  controller.abort(new Error('shutdown timeout'));

  await expect(closing).rejects.toThrow(/shutdown timeout/u);
  expect(mock.browser.close).toHaveBeenCalledTimes(1);
});
