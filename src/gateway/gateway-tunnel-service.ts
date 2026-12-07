/**
 * Admin tunnel service: config, status, and operator stop/reconnect.
 *
 * Operator actions run one at a time in request order, so the latest request
 * decides the final tunnel state. Provider-internal races (health-check
 * reconnects vs. stop) are the provider's job (`tunnel/*-tunnel-provider.ts`).
 */

import { errorMessage } from '@hybridclaw/shared/errors';
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import {
  getRuntimeConfig,
  RUNTIME_DEPLOYMENT_TUNNEL_PROVIDERS,
  type RuntimeDeploymentKnownTunnelProvider,
  type RuntimeDeploymentTunnelProvider,
  updateRuntimeConfig,
} from '../config/runtime-config.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import { createCloudflareTunnelProvider } from '../tunnel/cloudflare-tunnel-provider.js';
import { createNgrokTunnelProvider } from '../tunnel/ngrok-tunnel-provider.js';
import { createTailscaleTunnelProvider } from '../tunnel/tailscale-tunnel-provider.js';
import type {
  TunnelProvider,
  TunnelState,
  TunnelStatus,
} from '../tunnel/tunnel-provider.js';
import { DEFAULT_TUNNEL_AUDIT_SESSION_ID } from '../tunnel/tunnel-provider-utils.js';
import { isRecord } from '../utils/type-guards.js';
import type {
  GatewayAdminTunnelConfig,
  GatewayAdminTunnelConfigResponse,
  GatewayAdminTunnelHealth,
  GatewayAdminTunnelStatus,
} from './gateway-types.js';

let managedProvider: TunnelProvider | null = null;
let managedProviderKey: string | null = null;
// One admin tunnel operation runs at a time; later requests queue behind it,
// so the most recent request decides the final state (a stop issued during a
// reconnect leaves the tunnel down). A repeat of the queued tail joins it.
let tunnelOperation: {
  kind: 'reconnect' | 'stop';
  promise: Promise<GatewayAdminTunnelStatus>;
} | null = null;

type ManagedTunnelFactory = (options: {
  addr: string;
  healthCheckIntervalMs: number;
  publicUrl: string;
}) => TunnelProvider;

const TUNNEL_PROVIDER_META = {
  cloudflare: {
    create: createCloudflareTunnelProvider,
    usesConfiguredPublicUrl: true,
    requiresPublicUrl: true,
  },
  manual: {
    create: null,
    usesConfiguredPublicUrl: true,
    requiresPublicUrl: false,
  },
  ngrok: {
    create: ({ addr, healthCheckIntervalMs }) =>
      createNgrokTunnelProvider({ addr, healthCheckIntervalMs }),
    usesConfiguredPublicUrl: false,
    requiresPublicUrl: false,
  },
  ssh: {
    create: null,
    usesConfiguredPublicUrl: true,
    requiresPublicUrl: false,
  },
  tailscale: {
    create: ({ addr, healthCheckIntervalMs }) =>
      createTailscaleTunnelProvider({ addr, healthCheckIntervalMs }),
    usesConfiguredPublicUrl: false,
    requiresPublicUrl: false,
  },
} as const satisfies Record<
  RuntimeDeploymentKnownTunnelProvider,
  {
    create: ManagedTunnelFactory | null;
    usesConfiguredPublicUrl: boolean;
    requiresPublicUrl: boolean;
  }
>;

function normalizePublicUrl(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function normalizeConfigPublicUrl(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') {
    throw new GatewayRequestError(400, 'publicUrl must be a string.');
  }
  const trimmed = value.trim();
  if (!trimmed) return '';

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new GatewayRequestError(400, 'publicUrl must be a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new GatewayRequestError(
      400,
      'publicUrl must use http:// or https://.',
    );
  }
  return url.toString().replace(/\/$/, '');
}

function normalizeKnownTunnelProvider(
  value: unknown,
): RuntimeDeploymentKnownTunnelProvider {
  if (typeof value !== 'string' || !value.trim()) {
    throw new GatewayRequestError(400, 'provider is required.');
  }
  const normalized = value.trim().toLowerCase();
  if (
    !(RUNTIME_DEPLOYMENT_TUNNEL_PROVIDERS as readonly string[]).includes(
      normalized,
    )
  ) {
    throw new GatewayRequestError(400, 'provider is not supported.');
  }
  return normalized as RuntimeDeploymentKnownTunnelProvider;
}

function getKnownTunnelProvider(
  value: RuntimeDeploymentTunnelProvider | undefined,
): RuntimeDeploymentKnownTunnelProvider | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (
    (RUNTIME_DEPLOYMENT_TUNNEL_PROVIDERS as readonly string[]).includes(
      normalized,
    )
  ) {
    return normalized as RuntimeDeploymentKnownTunnelProvider;
  }
  return null;
}

function getManagedTunnelFactory(
  provider: RuntimeDeploymentTunnelProvider | undefined,
): ManagedTunnelFactory | null {
  const knownProvider = getKnownTunnelProvider(provider);
  return knownProvider ? TUNNEL_PROVIDER_META[knownProvider].create : null;
}

function isManagedTunnelProvider(
  provider: RuntimeDeploymentTunnelProvider | undefined,
): boolean {
  return getManagedTunnelFactory(provider) !== null;
}

function tunnelHealthForState(state: TunnelState): GatewayAdminTunnelHealth {
  if (state === 'up') return 'healthy';
  if (state === 'starting' || state === 'reconnecting') return 'reconnecting';
  return 'down';
}

function formatTunnelTargetAddr(host: string, port: number): string {
  const normalizedHost = host.trim() || '127.0.0.1';
  const displayHost = normalizedHost.includes(':')
    ? `[${normalizedHost.replace(/^\[|\]$/g, '')}]`
    : normalizedHost;
  return `${displayHost}:${port}`;
}

function managedProviderKeyFor(params: {
  addr: string;
  publicUrl: string | null;
  provider: RuntimeDeploymentTunnelProvider | undefined;
  healthCheckIntervalMs: number;
}): string {
  const healthKey =
    params.provider === 'ngrok' || params.provider === 'tailscale'
      ? `:${params.healthCheckIntervalMs}`
      : '';
  const publicUrlKey =
    params.provider === 'cloudflare' ? `:${params.publicUrl ?? ''}` : '';
  return `${params.provider || 'none'}:${params.addr}${healthKey}${publicUrlKey}`;
}

function stopStaleManagedProvider(provider: TunnelProvider): void {
  void provider.stop().catch((error) => {
    console.warn(
      '[tunnel] failed to stop stale managed tunnel provider.',
      errorMessage(error),
    );
  });
}

function getManagedTunnelProvider(): TunnelProvider | null {
  const config = getRuntimeConfig();
  const provider = config.deployment.tunnel.provider;
  const createManagedProvider = getManagedTunnelFactory(provider);
  if (!createManagedProvider) {
    if (managedProvider) {
      stopStaleManagedProvider(managedProvider);
    }
    managedProvider = null;
    managedProviderKey = null;
    return null;
  }

  const addr = formatTunnelTargetAddr(
    config.ops.healthHost,
    config.ops.healthPort,
  );
  const key = managedProviderKeyFor({
    addr,
    publicUrl: normalizePublicUrl(config.deployment.public_url),
    provider,
    healthCheckIntervalMs: config.deployment.tunnel.health_check_interval_ms,
  });
  if (!managedProvider || managedProviderKey !== key) {
    if (managedProvider) {
      stopStaleManagedProvider(managedProvider);
    }
    managedProvider = createManagedProvider({
      addr,
      healthCheckIntervalMs: config.deployment.tunnel.health_check_interval_ms,
      publicUrl: config.deployment.public_url,
    });
    managedProviderKey = key;
  }
  return managedProvider;
}

function mapTunnelStatus(params: {
  provider: RuntimeDeploymentTunnelProvider | undefined;
  configuredPublicUrl: string | null;
  managedStatus: TunnelStatus | null;
}): GatewayAdminTunnelStatus {
  const publicUrl =
    normalizePublicUrl(params.managedStatus?.public_url) ||
    params.configuredPublicUrl;
  const state = params.managedStatus?.state ?? (publicUrl ? 'up' : 'down');

  return {
    provider: params.provider ?? null,
    publicUrl,
    state,
    health: tunnelHealthForState(state),
    reconnectSupported: isManagedTunnelProvider(params.provider),
    lastError: params.managedStatus?.last_error ?? null,
    lastCheckedAt: params.managedStatus?.last_checked_at ?? null,
    nextReconnectAt: params.managedStatus?.next_reconnect_at ?? null,
  };
}

function mapTunnelConfig(): GatewayAdminTunnelConfig {
  const config = getRuntimeConfig();
  return {
    mode: config.deployment.mode,
    provider: config.deployment.tunnel.provider ?? null,
    publicUrl: normalizePublicUrl(config.deployment.public_url) ?? '',
    healthCheckIntervalMs: config.deployment.tunnel.health_check_interval_ms,
  };
}

export function getGatewayAdminTunnelStatus(): GatewayAdminTunnelStatus {
  const config = getRuntimeConfig();
  const provider = config.deployment.tunnel.provider;
  const managedStatus = getManagedTunnelProvider()?.status() ?? null;

  return mapTunnelStatus({
    provider,
    configuredPublicUrl: normalizePublicUrl(config.deployment.public_url),
    managedStatus,
  });
}

export function getGatewayAdminTunnelConfig(): GatewayAdminTunnelConfigResponse {
  return {
    config: mapTunnelConfig(),
    tunnel: getGatewayAdminTunnelStatus(),
  };
}

export function saveGatewayAdminTunnelConfig(
  input: unknown,
): GatewayAdminTunnelConfigResponse {
  if (!isRecord(input)) {
    throw new GatewayRequestError(
      400,
      'Expected tunnel config request object.',
    );
  }

  const provider = normalizeKnownTunnelProvider(input.provider);
  const meta = TUNNEL_PROVIDER_META[provider];
  const publicUrl = meta.usesConfiguredPublicUrl
    ? normalizeConfigPublicUrl(input.publicUrl)
    : '';
  if (meta.requiresPublicUrl && !publicUrl) {
    throw new GatewayRequestError(
      400,
      'publicUrl is required for this tunnel provider.',
    );
  }

  updateRuntimeConfig(
    (draft) => {
      draft.deployment.public_url = publicUrl;
      draft.deployment.tunnel.provider = provider;
    },
    {
      route: 'api.admin.tunnel',
      source: 'admin-console',
    },
  );

  return getGatewayAdminTunnelConfig();
}

export async function reconnectGatewayAdminTunnel(): Promise<GatewayAdminTunnelStatus> {
  const before = getGatewayAdminTunnelStatus();
  recordAuditEvent({
    sessionId: DEFAULT_TUNNEL_AUDIT_SESSION_ID,
    runId: makeAuditRunId('tunnel-admin'),
    event: {
      type: 'tunnel.manual_reconnect',
      provider: before.provider ?? 'none',
      public_url: before.publicUrl,
      state: before.state,
    },
  });

  const provider = getManagedTunnelProvider();
  if (!provider) {
    throw new GatewayRequestError(
      409,
      'Manual reconnect is only supported for managed tunnel providers.',
    );
  }

  return runTunnelOperation('reconnect', provider, async () => {
    await provider.stop();
    await provider.start();
  });
}

export async function stopGatewayAdminTunnel(): Promise<GatewayAdminTunnelStatus> {
  const before = getGatewayAdminTunnelStatus();
  recordAuditEvent({
    sessionId: DEFAULT_TUNNEL_AUDIT_SESSION_ID,
    runId: makeAuditRunId('tunnel-admin'),
    event: {
      type: 'tunnel.manual_stop',
      provider: before.provider ?? 'none',
      public_url: before.publicUrl,
      state: before.state,
    },
  });

  const provider = getManagedTunnelProvider();
  if (!provider) {
    throw new GatewayRequestError(
      409,
      'Manual stop is only supported for managed tunnel providers.',
    );
  }

  return runTunnelOperation('stop', provider, () => provider.stop());
}

function runTunnelOperation(
  kind: 'reconnect' | 'stop',
  provider: TunnelProvider,
  run: () => Promise<void>,
): Promise<GatewayAdminTunnelStatus> {
  if (tunnelOperation?.kind === kind) return tunnelOperation.promise;
  const previous = tunnelOperation?.promise.catch(() => undefined);
  const operation = {
    kind,
    promise: (async () => {
      await previous;
      // Config may have switched providers while queued; the stale one was
      // already stopped by getManagedTunnelProvider, so do not revive it.
      if (getManagedTunnelProvider() !== provider) {
        throw new GatewayRequestError(
          409,
          'Tunnel provider changed while the request was queued.',
        );
      }
      await run();
      return getGatewayAdminTunnelStatus();
    })(),
  };
  tunnelOperation = operation;
  void operation.promise
    .finally(() => {
      if (tunnelOperation === operation) tunnelOperation = null;
    })
    .catch(() => undefined);
  return operation.promise;
}

export function resetGatewayAdminTunnelForTests(): void {
  managedProvider = null;
  managedProviderKey = null;
  tunnelOperation = null;
}
