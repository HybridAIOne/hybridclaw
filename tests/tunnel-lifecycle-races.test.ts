import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordAuditEventInput } from '../src/audit/audit-events.js';
import type { RuntimeConfig } from '../src/config/runtime-config.js';
import {
  CLOUDFLARE_TUNNEL_TOKEN_SECRET,
  type CloudflaredProcess,
  CloudflareTunnelProvider,
} from '../src/tunnel/cloudflare-tunnel-provider.js';
import type {
  TunnelProvider,
  TunnelStatus,
} from '../src/tunnel/tunnel-provider.js';

class FakeCloudflaredProcess
  extends EventEmitter
  implements CloudflaredProcess
{
  readonly stderr = new PassThrough();
  readonly stdout = new PassThrough();
  exited = false;
  readonly kill = vi.fn((_signal?: NodeJS.Signals) => {
    if (!this.exited) {
      this.exited = true;
      queueMicrotask(() => this.emit('exit', null, 'SIGTERM'));
    }
    return true;
  });

  emitReady(): void {
    this.stderr.write('Connection 1 registered connIndex=0\n');
  }
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
}

function makeProvider(options: {
  fetch?: () => Promise<{ ok: boolean; status: number }>;
  recordAuditEvent?: (input: RecordAuditEventInput) => Promise<void>;
  runProcess: () => CloudflaredProcess;
}) {
  return new CloudflareTunnelProvider({
    fetch: options.fetch ?? (async () => ({ ok: true, status: 200 })),
    healthCheckIntervalMs: 100,
    publicUrl: 'https://bot.example.com',
    readSecret: (name) =>
      name === CLOUDFLARE_TUNNEL_TOKEN_SECRET ? 'cf-token-secret' : null,
    reconnectInitialBackoffMs: 50,
    reconnectMaxBackoffMs: 50,
    recordAuditEvent: options.recordAuditEvent ?? (async () => {}),
    runProcess: options.runProcess,
  });
}

// Spawns a fresh fake per call; `ready` decides whether it reports ready.
function processFactory(ready: (index: number) => boolean) {
  const spawned: FakeCloudflaredProcess[] = [];
  const runProcess = vi.fn(() => {
    const child = new FakeCloudflaredProcess();
    const index = spawned.length;
    spawned.push(child);
    if (ready(index)) queueMicrotask(() => child.emitReady());
    return child;
  });
  return { runProcess, spawned };
}

describe('CloudflareTunnelProvider lifecycle races', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a stop during a failed health check is not undone by a reconnect', async () => {
    vi.useFakeTimers();
    const downAudit = gate();
    let blockDown = true;
    const { runProcess, spawned } = processFactory(() => true);
    const provider = makeProvider({
      fetch: async () => ({ ok: false, status: 503 }),
      recordAuditEvent: async (input) => {
        if (blockDown && input.event.type === 'tunnel.down') {
          blockDown = false;
          await downAudit.promise;
        }
      },
      runProcess,
    });

    await provider.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(provider.status().state).toBe('reconnecting');

    await provider.stop();
    downAudit.open();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(runProcess).toHaveBeenCalledTimes(1);
    expect(spawned[0]?.kill).toHaveBeenCalled();
    expect(provider.status()).toMatchObject({
      running: false,
      state: 'down',
      next_reconnect_at: null,
    });
  });

  it('a stop while reconnect is spawning kills the spawn and stays down', async () => {
    vi.useFakeTimers();
    // First spawn becomes ready; the reconnect spawn never does.
    const { runProcess, spawned } = processFactory((index) => index === 0);
    const provider = makeProvider({
      fetch: async () => ({ ok: false, status: 503 }),
      runProcess,
    });

    await provider.start();
    await vi.advanceTimersByTimeAsync(100 + 60);
    expect(runProcess).toHaveBeenCalledTimes(2);

    await provider.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(spawned[1]?.kill).toHaveBeenCalledWith('SIGTERM');
    expect(runProcess).toHaveBeenCalledTimes(2);
    expect(provider.status()).toMatchObject({ running: false, state: 'down' });
  });

  it('a stop after the reconnect spawn is ready but before it is marked up wins', async () => {
    vi.useFakeTimers();
    const readyGate = gate();
    const spawned: FakeCloudflaredProcess[] = [];
    const runProcess = vi.fn(() => {
      const child = new FakeCloudflaredProcess();
      spawned.push(child);
      if (spawned.length === 1) queueMicrotask(() => child.emitReady());
      else void readyGate.promise.then(() => child.emitReady());
      return child;
    });
    const provider = makeProvider({
      fetch: async () => ({ ok: false, status: 503 }),
      runProcess,
    });

    await provider.start();
    await vi.advanceTimersByTimeAsync(100 + 60);
    expect(runProcess).toHaveBeenCalledTimes(2);

    // Ready output arrives in the same tick as the stop.
    readyGate.open();
    await provider.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(spawned[1]?.kill).toHaveBeenCalled();
    expect(provider.status()).toMatchObject({ running: false, state: 'down' });
  });

  it('concurrent starts share one cloudflared process', async () => {
    const { runProcess } = processFactory(() => true);
    const provider = makeProvider({ runProcess });

    const results = await Promise.all([provider.start(), provider.start()]);

    expect(results).toEqual([
      { public_url: 'https://bot.example.com' },
      { public_url: 'https://bot.example.com' },
    ]);
    expect(runProcess).toHaveBeenCalledTimes(1);
    await provider.stop();
  });

  it('a start during a reconnect spawn replaces it without orphaning it', async () => {
    vi.useFakeTimers();
    // Spawn 0 (start) ready, spawn 1 (reconnect) hangs, spawn 2 (start) ready.
    const { runProcess, spawned } = processFactory((index) => index !== 1);
    let healthy = false;
    const provider = makeProvider({
      fetch: async () => ({ ok: healthy, status: healthy ? 200 : 503 }),
      runProcess,
    });

    await provider.start();
    await vi.advanceTimersByTimeAsync(100 + 60);
    expect(runProcess).toHaveBeenCalledTimes(2);

    healthy = true;
    await provider.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(spawned[1]?.kill).toHaveBeenCalled();
    expect(spawned[2]?.kill).not.toHaveBeenCalled();
    expect(runProcess).toHaveBeenCalledTimes(3);
    expect(provider.status()).toMatchObject({ running: true, state: 'up' });

    await provider.stop();
    expect(spawned[2]?.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('a stop while start is spawning cancels the start and kills the spawn', async () => {
    const { runProcess, spawned } = processFactory(() => false);
    const recordAuditEvent = vi.fn(async () => {});
    const provider = makeProvider({ recordAuditEvent, runProcess });

    const starting = provider.start();
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(1));
    await provider.stop();

    await expect(starting).rejects.toThrow(/cancelled/);
    expect(spawned[0]?.kill).toHaveBeenCalledWith('SIGTERM');
    expect(provider.status()).toMatchObject({ running: false, state: 'down' });
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });
});

describe('gateway admin tunnel operations', () => {
  afterEach(() => {
    vi.doUnmock('../src/config/runtime-config.js');
    vi.doUnmock('../src/audit/audit-events.js');
    vi.doUnmock('../src/tunnel/cloudflare-tunnel-provider.js');
    vi.resetModules();
  });

  const downStatus: TunnelStatus = {
    running: false,
    public_url: null,
    state: 'down',
    last_error: null,
    last_checked_at: null,
    next_reconnect_at: null,
    reconnect_attempt: 0,
  };

  async function importService(provider: TunnelProvider) {
    vi.resetModules();
    const config = {
      deployment: {
        mode: 'local',
        public_url: 'https://bot.example.com',
        tunnel: { provider: 'cloudflare', health_check_interval_ms: 30_000 },
      },
      ops: { healthHost: '127.0.0.1', healthPort: 9090 },
    } as RuntimeConfig;
    vi.doMock('../src/config/runtime-config.js', () => ({
      RUNTIME_DEPLOYMENT_TUNNEL_PROVIDERS: ['cloudflare', 'manual'],
      getRuntimeConfig: () => config,
      updateRuntimeConfig: vi.fn(),
    }));
    vi.doMock('../src/audit/audit-events.js', () => ({
      makeAuditRunId: () => 'tunnel-admin-run',
      recordAuditEvent: vi.fn(),
    }));
    vi.doMock('../src/tunnel/cloudflare-tunnel-provider.js', () => ({
      createCloudflareTunnelProvider: () => provider,
    }));
    const service = await import('../src/gateway/gateway-tunnel-service.js');
    service.resetGatewayAdminTunnelForTests();
    return service;
  }

  function makeFakeProvider() {
    const calls: string[] = [];
    const startGate = gate();
    let status: TunnelStatus = { ...downStatus };
    const provider: TunnelProvider = {
      status: () => status,
      stop: vi.fn(async () => {
        calls.push('stop');
        status = { ...downStatus };
      }),
      start: vi.fn(async () => {
        calls.push('start');
        await startGate.promise;
        status = {
          ...downStatus,
          running: true,
          public_url: 'https://bot.example.com',
          state: 'up',
        };
        return { public_url: 'https://bot.example.com' };
      }),
    };
    return { calls, provider, startGate };
  }

  it('a stop issued during a reconnect runs after it and leaves the tunnel down', async () => {
    const { calls, provider, startGate } = makeFakeProvider();
    const service = await importService(provider);

    const reconnect = service.reconnectGatewayAdminTunnel();
    await vi.waitFor(() => expect(provider.start).toHaveBeenCalledTimes(1));
    const stop = service.stopGatewayAdminTunnel();
    await Promise.resolve();
    expect(calls).toEqual(['stop', 'start']);

    startGate.open();
    await reconnect;
    await expect(stop).resolves.toMatchObject({ state: 'down' });
    expect(calls).toEqual(['stop', 'start', 'stop']);
    expect(provider.status().state).toBe('down');
  });

  it('a reconnect issued during a stop waits for it, then starts once', async () => {
    const { calls, provider, startGate } = makeFakeProvider();
    const stopGate = gate();
    provider.stop = vi.fn(async () => {
      calls.push('stop');
      await stopGate.promise;
    });
    const service = await importService(provider);

    const stop = service.stopGatewayAdminTunnel();
    const reconnect = service.reconnectGatewayAdminTunnel();
    const reconnectAgain = service.reconnectGatewayAdminTunnel();
    await Promise.resolve();
    expect(calls).toEqual(['stop']);

    stopGate.open();
    startGate.open();
    await Promise.all([stop, reconnect, reconnectAgain]);
    expect(calls).toEqual(['stop', 'stop', 'start']);
    expect(provider.start).toHaveBeenCalledTimes(1);
  });
});
