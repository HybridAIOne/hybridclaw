import { afterEach, expect, test, vi } from 'vitest';
import type { RuntimeConfig } from '../src/config/runtime-config.js';
import type {
  TunnelProvider,
  TunnelStatus,
} from '../src/tunnel/tunnel-provider.js';

function makeRuntimeConfig(
  deployment: RuntimeConfig['deployment'],
  options: { healthHost?: string; healthPort?: number } = {},
): RuntimeConfig {
  return {
    deployment,
    ops: {
      healthHost: options.healthHost ?? '127.0.0.1',
      healthPort: options.healthPort ?? 9090,
    },
  } as RuntimeConfig;
}

const downStatus: TunnelStatus = {
  running: false,
  public_url: null,
  state: 'down',
  last_error: null,
  last_checked_at: null,
  next_reconnect_at: null,
  reconnect_attempt: 0,
};

async function importService(options: {
  config: RuntimeConfig;
  provider?: TunnelProvider;
  providers?: TunnelProvider[];
}) {
  vi.resetModules();

  const recordAuditEvent = vi.fn();
  const makeAuditRunId = vi.fn(() => 'tunnel-admin-run');
  const providers = options.providers
    ? [...options.providers]
    : options.provider
      ? [options.provider]
      : [];
  const createNgrokTunnelProvider = vi.fn(() => {
    const provider = providers.shift();
    if (!provider) {
      throw new Error('unexpected provider creation');
    }
    return provider;
  });
  const createTailscaleTunnelProvider = vi.fn(() => {
    const provider = providers.shift();
    if (!provider) {
      throw new Error('unexpected provider creation');
    }
    return provider;
  });
  const createCloudflareTunnelProvider = vi.fn(() => {
    const provider = providers.shift();
    if (!provider) {
      throw new Error('unexpected provider creation');
    }
    return provider;
  });
  const updateRuntimeConfig = vi.fn(
    (mutator: (draft: RuntimeConfig) => void) => {
      mutator(options.config);
      return options.config;
    },
  );

  vi.doMock('../src/config/runtime-config.js', () => ({
    RUNTIME_DEPLOYMENT_TUNNEL_PROVIDERS: [
      'cloudflare',
      'manual',
      'ngrok',
      'ssh',
      'tailscale',
    ],
    getRuntimeConfig: () => options.config,
    updateRuntimeConfig,
  }));
  vi.doMock('../src/audit/audit-events.js', () => ({
    makeAuditRunId,
    recordAuditEvent,
  }));
  vi.doMock('../src/tunnel/ngrok-tunnel-provider.js', () => ({
    createNgrokTunnelProvider,
  }));
  vi.doMock('../src/tunnel/tailscale-tunnel-provider.js', () => ({
    createTailscaleTunnelProvider,
  }));
  vi.doMock('../src/tunnel/cloudflare-tunnel-provider.js', () => ({
    createCloudflareTunnelProvider,
  }));

  const service = await import('../src/gateway/gateway-tunnel-service.js');
  service.resetGatewayAdminTunnelForTests();
  return {
    ...service,
    createCloudflareTunnelProvider,
    createNgrokTunnelProvider,
    createTailscaleTunnelProvider,
    makeAuditRunId,
    recordAuditEvent,
    updateRuntimeConfig,
  };
}

afterEach(() => {
  vi.doUnmock('../src/config/runtime-config.js');
  vi.doUnmock('../src/audit/audit-events.js');
  vi.doUnmock('../src/tunnel/cloudflare-tunnel-provider.js');
  vi.doUnmock('../src/tunnel/ngrok-tunnel-provider.js');
  vi.doUnmock('../src/tunnel/tailscale-tunnel-provider.js');
  vi.resetModules();
});

test('admin tunnel status reports configured manual public URL as healthy', async () => {
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: 'https://bot.example.test',
      tunnel: {
        provider: 'manual',
        health_check_interval_ms: 30_000,
      },
    }),
  });

  expect(service.getGatewayAdminTunnelStatus()).toEqual({
    provider: 'manual',
    publicUrl: 'https://bot.example.test',
    state: 'up',
    health: 'healthy',
    reconnectSupported: false,
    lastError: null,
    lastCheckedAt: null,
    nextReconnectAt: null,
  });
  expect(service.createNgrokTunnelProvider).not.toHaveBeenCalled();
  expect(service.createTailscaleTunnelProvider).not.toHaveBeenCalled();
  expect(service.createCloudflareTunnelProvider).not.toHaveBeenCalled();
});

test('admin tunnel config returns lightweight config and current status', async () => {
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'cloud',
      public_url: 'https://bot.example.test',
      tunnel: {
        provider: 'manual',
        health_check_interval_ms: 45_000,
      },
    }),
  });

  expect(service.getGatewayAdminTunnelConfig()).toEqual({
    config: {
      mode: 'cloud',
      provider: 'manual',
      publicUrl: 'https://bot.example.test',
      healthCheckIntervalMs: 45_000,
    },
    tunnel: {
      provider: 'manual',
      publicUrl: 'https://bot.example.test',
      state: 'up',
      health: 'healthy',
      reconnectSupported: false,
      lastError: null,
      lastCheckedAt: null,
      nextReconnectAt: null,
    },
  });
});

test('admin tunnel config save preserves deployment mode and gateway base URL', async () => {
  const config = makeRuntimeConfig({
    mode: 'cloud',
    public_url: '',
    tunnel: {
      provider: 'manual',
      health_check_interval_ms: 30_000,
    },
  });
  config.ops.gatewayBaseUrl = 'http://127.0.0.1:9090';
  const service = await importService({ config });

  const result = service.saveGatewayAdminTunnelConfig({
    provider: 'manual',
    publicUrl: 'https://public.example.test/',
  });

  expect(result.config).toEqual({
    mode: 'cloud',
    provider: 'manual',
    publicUrl: 'https://public.example.test',
    healthCheckIntervalMs: 30_000,
  });
  expect(config.deployment.mode).toBe('cloud');
  expect(config.ops.gatewayBaseUrl).toBe('http://127.0.0.1:9090');
  expect(config.deployment.public_url).toBe('https://public.example.test');
  expect(config.deployment.tunnel.provider).toBe('manual');
  expect(service.updateRuntimeConfig).toHaveBeenCalledWith(
    expect.any(Function),
    {
      route: 'api.admin.tunnel',
      source: 'admin-console',
    },
  );
});

test('admin tunnel config save clears configured public URL for ngrok', async () => {
  const config = makeRuntimeConfig({
    mode: 'local',
    public_url: 'https://old.example.test',
    tunnel: {
      provider: 'manual',
      health_check_interval_ms: 30_000,
    },
  });
  const provider: TunnelProvider = {
    status: vi.fn(() => downStatus),
    stop: vi.fn(async () => {}),
    start: vi.fn(async () => ({ public_url: 'https://next.example.test' })),
  };
  const service = await importService({ config, provider });

  const result = service.saveGatewayAdminTunnelConfig({
    provider: 'ngrok',
    publicUrl: 'https://ignored.example.test',
  });

  expect(result.config).toMatchObject({
    provider: 'ngrok',
    publicUrl: '',
  });
  expect(config.deployment.public_url).toBe('');
  expect(config.deployment.tunnel.provider).toBe('ngrok');
});

test('admin tunnel config save rejects unsupported providers and invalid URLs', async () => {
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: '',
      tunnel: {
        provider: 'manual',
        health_check_interval_ms: 30_000,
      },
    }),
  });

  for (const input of [
    {
      provider: 'localtunnel',
      publicUrl: 'https://public.example.test',
    },
    {
      provider: 'manual',
      publicUrl: 'not a url',
    },
    {
      provider: 'cloudflare',
      publicUrl: '',
    },
  ]) {
    try {
      service.saveGatewayAdminTunnelConfig(input);
      throw new Error('expected tunnel config save to fail');
    } catch (error) {
      expect(error).toMatchObject({ statusCode: 400 });
    }
  }
});

test('admin tunnel status stops stale ngrok provider when config changes', async () => {
  const config = makeRuntimeConfig({
    mode: 'local',
    public_url: '',
    tunnel: {
      provider: 'ngrok',
      health_check_interval_ms: 30_000,
    },
  });
  const oldProvider: TunnelProvider = {
    status: vi.fn(() => downStatus),
    stop: vi.fn(async () => {}),
    start: vi.fn(async () => ({ public_url: 'https://old.example.test' })),
  };
  const newProvider: TunnelProvider = {
    status: vi.fn(() => downStatus),
    stop: vi.fn(async () => {}),
    start: vi.fn(async () => ({ public_url: 'https://new.example.test' })),
  };
  const service = await importService({
    config,
    providers: [oldProvider, newProvider],
  });

  service.getGatewayAdminTunnelStatus();
  config.deployment.tunnel.health_check_interval_ms = 45_000;
  service.getGatewayAdminTunnelStatus();

  expect(oldProvider.stop).toHaveBeenCalledTimes(1);
  expect(service.createNgrokTunnelProvider).toHaveBeenCalledTimes(2);

  config.deployment.tunnel.provider = 'manual';
  service.getGatewayAdminTunnelStatus();

  expect(newProvider.stop).toHaveBeenCalledTimes(1);
});

const MANAGED_PROVIDER_FACTORIES = {
  cloudflare: 'createCloudflareTunnelProvider',
  ngrok: 'createNgrokTunnelProvider',
  tailscale: 'createTailscaleTunnelProvider',
} as const;

test.each([
  {
    provider: 'cloudflare',
    publicUrl: 'https://bot.example.com',
    options: {
      addr: '127.0.0.1:19090',
      healthCheckIntervalMs: 60_000,
      publicUrl: 'https://bot.example.com',
    },
  },
  {
    provider: 'ngrok',
    publicUrl: '',
    options: { addr: '127.0.0.1:19090', healthCheckIntervalMs: 60_000 },
  },
  {
    provider: 'tailscale',
    publicUrl: '',
    options: { addr: '127.0.0.1:19090', healthCheckIntervalMs: 60_000 },
  },
] as const)(
  'admin tunnel status creates a managed $provider provider',
  async ({ provider: providerName, publicUrl, options }) => {
    const provider: TunnelProvider = {
      status: vi.fn(() => ({
        ...downStatus,
        running: true,
        public_url: 'https://gateway.example.test',
        state: 'up',
      })),
      stop: vi.fn(async () => {}),
      start: vi.fn(async () => ({
        public_url: 'https://gateway.example.test',
      })),
    };
    const service = await importService({
      config: makeRuntimeConfig(
        {
          mode: 'local',
          public_url: publicUrl,
          a2a_local_mode: false,
          a2a_e2ee_required: false,
          tunnel: {
            provider: providerName,
            health_check_interval_ms: 60_000,
          },
        },
        { healthPort: 19_090 },
      ),
      provider,
    });

    expect(service.getGatewayAdminTunnelStatus()).toMatchObject({
      provider: providerName,
      publicUrl: 'https://gateway.example.test',
      health: 'healthy',
      reconnectSupported: true,
    });
    for (const [name, factory] of Object.entries(MANAGED_PROVIDER_FACTORIES)) {
      if (name === providerName) {
        expect(service[factory]).toHaveBeenCalledExactlyOnceWith(options);
      } else {
        expect(service[factory]).not.toHaveBeenCalled();
      }
    }
  },
);

test.each(['manual', 'ssh', 'localtunnel'] as const)(
  'admin tunnel status creates no managed provider for %s',
  async (providerName) => {
    const service = await importService({
      config: makeRuntimeConfig({
        mode: 'local',
        public_url: '',
        a2a_local_mode: false,
        a2a_e2ee_required: false,
        tunnel: {
          provider: providerName,
          health_check_interval_ms: 30_000,
        },
      }),
    });

    expect(service.getGatewayAdminTunnelStatus()).toMatchObject({
      provider: providerName,
      state: 'down',
      reconnectSupported: false,
    });
    for (const factory of Object.values(MANAGED_PROVIDER_FACTORIES)) {
      expect(service[factory]).not.toHaveBeenCalled();
    }
    await expect(service.reconnectGatewayAdminTunnel()).rejects.toMatchObject({
      statusCode: 409,
    });
  },
);

test('admin tunnel status stops the stale provider when switching managed providers', async () => {
  const config = makeRuntimeConfig({
    mode: 'local',
    public_url: 'https://bot.example.com',
    tunnel: {
      provider: 'ngrok',
      health_check_interval_ms: 30_000,
    },
  });
  const makeProvider = (): TunnelProvider => ({
    status: vi.fn(() => downStatus),
    stop: vi.fn(async () => {}),
    start: vi.fn(async () => ({ public_url: null })),
  });
  const ngrok = makeProvider();
  const tailscale = makeProvider();
  const cloudflare = makeProvider();
  const service = await importService({
    config,
    providers: [ngrok, tailscale, cloudflare],
  });

  service.getGatewayAdminTunnelStatus();
  config.deployment.tunnel.provider = 'tailscale';
  service.getGatewayAdminTunnelStatus();
  config.deployment.tunnel.provider = 'cloudflare';
  service.getGatewayAdminTunnelStatus();
  config.deployment.tunnel.provider = 'localtunnel';
  service.getGatewayAdminTunnelStatus();

  expect(ngrok.stop).toHaveBeenCalledOnce();
  expect(tailscale.stop).toHaveBeenCalledOnce();
  expect(cloudflare.stop).toHaveBeenCalledOnce();
  for (const factory of Object.values(MANAGED_PROVIDER_FACTORIES)) {
    expect(service[factory]).toHaveBeenCalledOnce();
  }
});

test('admin tunnel status does not restart cloudflare on health interval changes', async () => {
  const config = makeRuntimeConfig({
    mode: 'local',
    public_url: 'https://bot.example.com',
    tunnel: {
      provider: 'cloudflare',
      health_check_interval_ms: 30_000,
    },
  });
  const provider: TunnelProvider = {
    status: vi.fn(() => ({
      ...downStatus,
      running: true,
      public_url: 'https://bot.example.com',
      state: 'up',
    })),
    stop: vi.fn(async () => {}),
    start: vi.fn(async () => ({ public_url: 'https://bot.example.com' })),
  };
  const service = await importService({
    config,
    provider,
  });

  service.getGatewayAdminTunnelStatus();
  config.deployment.tunnel.health_check_interval_ms = 60_000;
  service.getGatewayAdminTunnelStatus();

  expect(provider.stop).not.toHaveBeenCalled();
  expect(service.createCloudflareTunnelProvider).toHaveBeenCalledTimes(1);
});

test('admin tunnel status formats IPv6 tunnel target addresses', async () => {
  const provider: TunnelProvider = {
    status: vi.fn(() => downStatus),
    stop: vi.fn(async () => {}),
    start: vi.fn(async () => ({
      public_url: 'https://gateway.example.ts.net',
    })),
  };
  const service = await importService({
    config: makeRuntimeConfig(
      {
        mode: 'local',
        public_url: '',
        tunnel: {
          provider: 'tailscale',
          health_check_interval_ms: 30_000,
        },
      },
      { healthHost: '::1', healthPort: 9090 },
    ),
    provider,
  });

  service.getGatewayAdminTunnelStatus();

  expect(service.createTailscaleTunnelProvider).toHaveBeenCalledWith({
    addr: '[::1]:9090',
    healthCheckIntervalMs: 30_000,
  });
});

test('admin tunnel reconnect audits the action and restarts ngrok', async () => {
  let status: TunnelStatus = {
    ...downStatus,
    running: true,
    public_url: 'https://old.example.test',
    state: 'up',
  };
  const provider: TunnelProvider = {
    status: vi.fn(() => status),
    stop: vi.fn(async () => {
      status = { ...downStatus };
    }),
    start: vi.fn(async () => {
      status = {
        ...downStatus,
        running: true,
        public_url: 'https://new.example.test',
        state: 'up',
      };
      return { public_url: 'https://new.example.test' };
    }),
  };
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: '',
      tunnel: {
        provider: 'ngrok',
        health_check_interval_ms: 45_000,
      },
    }),
    provider,
  });

  await expect(service.reconnectGatewayAdminTunnel()).resolves.toMatchObject({
    provider: 'ngrok',
    publicUrl: 'https://new.example.test',
    health: 'healthy',
  });

  expect(service.createNgrokTunnelProvider).toHaveBeenCalledWith({
    addr: '127.0.0.1:9090',
    healthCheckIntervalMs: 45_000,
  });
  expect(provider.stop).toHaveBeenCalledTimes(1);
  expect(provider.start).toHaveBeenCalledTimes(1);
  expect(service.recordAuditEvent).toHaveBeenCalledWith({
    sessionId: 'system:tunnel',
    runId: 'tunnel-admin-run',
    event: {
      type: 'tunnel.manual_reconnect',
      provider: 'ngrok',
      public_url: 'https://old.example.test',
      state: 'up',
    },
  });
});

test('admin tunnel reconnect audits the action and restarts cloudflare', async () => {
  let status: TunnelStatus = {
    ...downStatus,
    running: true,
    public_url: 'https://old.example.com',
    state: 'up',
  };
  const provider: TunnelProvider = {
    status: vi.fn(() => status),
    stop: vi.fn(async () => {
      status = { ...downStatus };
    }),
    start: vi.fn(async () => {
      status = {
        ...downStatus,
        running: true,
        public_url: 'https://new.example.com',
        state: 'up',
      };
      return { public_url: 'https://new.example.com' };
    }),
  };
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: 'https://configured.example.com',
      tunnel: {
        provider: 'cloudflare',
        health_check_interval_ms: 45_000,
      },
    }),
    provider,
  });

  await expect(service.reconnectGatewayAdminTunnel()).resolves.toMatchObject({
    provider: 'cloudflare',
    publicUrl: 'https://new.example.com',
    health: 'healthy',
  });

  expect(service.createCloudflareTunnelProvider).toHaveBeenCalledWith({
    addr: '127.0.0.1:9090',
    healthCheckIntervalMs: 45_000,
    publicUrl: 'https://configured.example.com',
  });
  expect(provider.stop).toHaveBeenCalledTimes(1);
  expect(provider.start).toHaveBeenCalledTimes(1);
  expect(service.recordAuditEvent).toHaveBeenCalledWith({
    sessionId: 'system:tunnel',
    runId: 'tunnel-admin-run',
    event: {
      type: 'tunnel.manual_reconnect',
      provider: 'cloudflare',
      public_url: 'https://old.example.com',
      state: 'up',
    },
  });
});

test('admin tunnel stop audits the action and stops ngrok', async () => {
  let status: TunnelStatus = {
    ...downStatus,
    running: true,
    public_url: 'https://running.example.test',
    state: 'up',
  };
  const provider: TunnelProvider = {
    status: vi.fn(() => status),
    stop: vi.fn(async () => {
      status = { ...downStatus };
    }),
    start: vi.fn(async () => ({ public_url: 'https://new.example.test' })),
  };
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: '',
      tunnel: {
        provider: 'ngrok',
        health_check_interval_ms: 45_000,
      },
    }),
    provider,
  });

  await expect(service.stopGatewayAdminTunnel()).resolves.toMatchObject({
    provider: 'ngrok',
    publicUrl: null,
    health: 'down',
  });

  expect(provider.stop).toHaveBeenCalledTimes(1);
  expect(provider.start).not.toHaveBeenCalled();
  expect(service.recordAuditEvent).toHaveBeenCalledWith({
    sessionId: 'system:tunnel',
    runId: 'tunnel-admin-run',
    event: {
      type: 'tunnel.manual_stop',
      provider: 'ngrok',
      public_url: 'https://running.example.test',
      state: 'up',
    },
  });
});

test('admin tunnel reconnect serializes concurrent calls', async () => {
  let resolveStop!: () => void;
  const stopGate = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });
  let status: TunnelStatus = {
    ...downStatus,
    running: true,
    public_url: 'https://old.example.test',
    state: 'up',
  };
  const provider: TunnelProvider = {
    status: vi.fn(() => status),
    stop: vi.fn(async () => {
      status = { ...downStatus };
      await stopGate;
    }),
    start: vi.fn(async () => {
      status = {
        ...downStatus,
        running: true,
        public_url: 'https://new.example.test',
        state: 'up',
      };
      return { public_url: 'https://new.example.test' };
    }),
  };
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: '',
      tunnel: {
        provider: 'ngrok',
        health_check_interval_ms: 45_000,
      },
    }),
    provider,
  });

  const first = service.reconnectGatewayAdminTunnel();
  await vi.waitFor(() => expect(provider.stop).toHaveBeenCalledTimes(1));
  const second = service.reconnectGatewayAdminTunnel();

  expect(provider.stop).toHaveBeenCalledTimes(1);
  expect(provider.start).not.toHaveBeenCalled();

  resolveStop();
  await expect(Promise.all([first, second])).resolves.toEqual([
    expect.objectContaining({
      publicUrl: 'https://new.example.test',
      health: 'healthy',
    }),
    expect.objectContaining({
      publicUrl: 'https://new.example.test',
      health: 'healthy',
    }),
  ]);
  expect(provider.stop).toHaveBeenCalledTimes(1);
  expect(provider.start).toHaveBeenCalledTimes(1);
});

test('unsupported tunnel reconnect is still audited before returning conflict', async () => {
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: '',
      tunnel: {
        provider: 'manual',
        health_check_interval_ms: 30_000,
      },
    }),
  });

  await expect(service.reconnectGatewayAdminTunnel()).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(service.recordAuditEvent).toHaveBeenCalledWith({
    sessionId: 'system:tunnel',
    runId: 'tunnel-admin-run',
    event: {
      type: 'tunnel.manual_reconnect',
      provider: 'manual',
      public_url: null,
      state: 'down',
    },
  });
});

test('unsupported tunnel stop is still audited before returning conflict', async () => {
  const service = await importService({
    config: makeRuntimeConfig({
      mode: 'local',
      public_url: '',
      tunnel: {
        provider: 'manual',
        health_check_interval_ms: 30_000,
      },
    }),
  });

  await expect(service.stopGatewayAdminTunnel()).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(service.recordAuditEvent).toHaveBeenCalledWith({
    sessionId: 'system:tunnel',
    runId: 'tunnel-admin-run',
    event: {
      type: 'tunnel.manual_stop',
      provider: 'manual',
      public_url: null,
      state: 'down',
    },
  });
});
