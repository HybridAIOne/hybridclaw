/**
 * OAuth 2.1 authorization for remote MCP servers (http/sse transports).
 *
 * Implements the MCP authorization spec on the gateway host:
 * - RFC 9728 protected resource metadata discovery
 * - RFC 8414 authorization server metadata discovery
 * - RFC 7591 dynamic client registration
 * - Authorization code flow with PKCE (S256) and RFC 8707 resource indicators
 *
 * Credentials are stored in the encrypted runtime secret store
 * (`~/.hybridclaw/credentials.json`) under one `MCP_OAUTH_*` entry per server
 * and injected as `Authorization` headers when MCP server configs are handed
 * to the container.
 *
 * Lifecycle: a login is `awaiting_callback → exchanging → stored`; logout
 * cancels both pending phases, so a callback that lands after it never writes
 * tokens back. Refreshes are single-flight per server and write only when the
 * stored refresh token is still the one they sent; a login or logout that
 * lands meanwhile wins. A failed refresh is recorded on the record, so status
 * reports `refresh_failed` instead of `connected`.
 */
import { createHash } from 'node:crypto';

import {
  type AuthorizationServerMetadata,
  discoverAuthorizationServerMetadata,
  fetchJson,
  generateOAuthState,
  generatePkcePair,
  OAuthTokenRequestError,
  type OAuthTokenSet,
  registerPublicClient,
  requestToken,
  wellKnownCandidates,
} from '../auth/oauth2-client.js';
import { logger } from '../logger.js';
import {
  readStoredRuntimeSecret,
  saveNamedRuntimeSecrets,
} from '../security/runtime-secrets.js';
import type { McpServerConfig } from '../types/models.js';
import { normalizeTrimmedString } from '../utils/normalized-strings.js';
import { asStringArray, isRecord } from '../utils/type-guards.js';
import { supportsMcpOAuth } from './server-config.js';

const MCP_OAUTH_SECRET_PREFIX = 'MCP_OAUTH_';
const MAX_SECRET_NAME_LENGTH = 128;
const PENDING_FLOW_TTL_MS = 10 * 60_000;
const TOKEN_REFRESH_SKEW_MS = 60_000;
const CLIENT_NAME = 'HybridClaw';

export interface McpOAuthRecord {
  serverUrl: string;
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  scope?: string;
  tokens?: OAuthTokenSet;
  /**
   * Last refresh failure for the stored tokens; cleared by the next successful
   * refresh or login. `rejected` (invalid_grant) also drops the tokens, since
   * the grant is gone; `unavailable` (network, 5xx) keeps them for a retry.
   */
  refreshFailure?: { reason: 'rejected' | 'unavailable'; at: string };
  updatedAt: string;
}

export type McpOAuthConnectionState =
  | 'connected'
  | 'expired'
  | 'refresh_failed'
  | 'unauthorized';

export interface McpOAuthStatus {
  method: 'oauth' | 'none';
  state?: McpOAuthConnectionState;
  expiresAt?: number | null;
  scope?: string;
}

export interface McpOAuthStartResult {
  serverName: string;
  authorizationUrl: string;
  state: string;
  expiresAt: number;
}

interface PendingMcpOAuthFlow {
  phase: 'awaiting_callback' | 'exchanging';
  serverName: string;
  verifier: string;
  record: McpOAuthRecord;
  createdAt: number;
}

const pendingFlows = new Map<string, PendingMcpOAuthFlow>();

/**
 * - `fresh`: the stored access token has more than the refresh skew left.
 * - `refreshed`: a new access token is stored (by this refresh, or by a login
 *   that replaced the record while it was in flight).
 * - `signed-out`: no refresh token, or the provider rejected it; log in again.
 * - `unavailable`: transient failure (network, 5xx); retried on next launch.
 * - `unauthorized`: no stored credentials, or they were cleared meanwhile.
 */
type McpTokenRefreshOutcome =
  | 'fresh'
  | 'refreshed'
  | 'signed-out'
  | 'unavailable'
  | 'unauthorized';

const refreshInFlight = new Map<string, Promise<McpTokenRefreshOutcome>>();

/**
 * Map a server name to its runtime secret name. Hex encoding keeps the result
 * within the secret name charset without collisions (`my-server` vs
 * `my_server`); names beyond the 128-char secret name cap fall back to a
 * digest, whose `H_` marker cannot clash with hex output.
 */
function mcpOAuthSecretName(serverName: string): string {
  const hex = Buffer.from(serverName, 'utf-8').toString('hex').toUpperCase();
  const name = `${MCP_OAUTH_SECRET_PREFIX}${hex}`;
  if (name.length <= MAX_SECRET_NAME_LENGTH) return name;
  const digest = createHash('sha256')
    .update(serverName, 'utf-8')
    .digest('hex')
    .toUpperCase();
  return `${MCP_OAUTH_SECRET_PREFIX}H_${digest}`;
}

function readMcpOAuthRecordFromStore(
  serverName: string,
): McpOAuthRecord | null {
  const raw = readStoredRuntimeSecret(mcpOAuthSecretName(serverName));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? (parsed as unknown as McpOAuthRecord) : null;
  } catch {
    return null;
  }
}

function writeMcpOAuthRecordToStore(
  serverName: string,
  record: McpOAuthRecord,
): void {
  saveNamedRuntimeSecrets({
    [mcpOAuthSecretName(serverName)]: JSON.stringify(record),
  });
}

function pruneExpiredFlows(): void {
  const now = Date.now();
  for (const [state, flow] of pendingFlows) {
    if (
      flow.phase === 'awaiting_callback' &&
      now - flow.createdAt > PENDING_FLOW_TTL_MS
    ) {
      pendingFlows.delete(state);
    }
  }
}

function tokenExpiresSoon(tokens: OAuthTokenSet): boolean {
  return (
    typeof tokens.expiresAt === 'number' &&
    tokens.expiresAt - Date.now() <= TOKEN_REFRESH_SKEW_MS
  );
}

/**
 * RFC 9728: resolve the protected resource metadata for an MCP server URL.
 * Returns the resource identifier, its authorization server issuer, and any
 * advertised scopes. Falls back to treating the MCP origin as the issuer.
 */
export async function discoverProtectedResource(serverUrl: string): Promise<{
  resource: string;
  authorizationServer: string;
  scopes?: string[];
}> {
  for (const candidate of wellKnownCandidates(
    serverUrl,
    'oauth-protected-resource',
  )) {
    const metadata = await fetchJson(candidate);
    if (!metadata) continue;
    const servers = Array.isArray(metadata.authorization_servers)
      ? metadata.authorization_servers.filter(
          (entry): entry is string =>
            typeof entry === 'string' && Boolean(entry.trim()),
        )
      : [];
    return {
      resource: normalizeTrimmedString(metadata.resource) || serverUrl,
      authorizationServer: servers[0] || new URL(serverUrl).origin,
      scopes: asStringArray(metadata.scopes_supported),
    };
  }
  return {
    resource: serverUrl,
    authorizationServer: new URL(serverUrl).origin,
  };
}

/**
 * RFC 8414 / OIDC discovery for the authorization server, with a static
 * fallback to conventional `/authorize`, `/token`, and `/register` paths.
 */
export async function discoverAuthorizationServer(
  issuer: string,
): Promise<AuthorizationServerMetadata> {
  const discovered = await discoverAuthorizationServerMetadata(issuer);
  if (discovered) return discovered;
  const origin = new URL(issuer).origin;
  return {
    authorizationEndpoint: `${origin}/authorize`,
    tokenEndpoint: `${origin}/token`,
    registrationEndpoint: `${origin}/register`,
  };
}

/**
 * Begin an authorization flow for a remote MCP server. Performs discovery and
 * (when needed) dynamic client registration, then returns the authorization
 * URL the user must open in a browser. The flow is completed by
 * `completeMcpOAuthFlow` when the authorization server redirects back.
 */
export async function startMcpOAuthFlow(input: {
  serverName: string;
  serverUrl: string;
  redirectUri: string;
  scope?: string;
}): Promise<McpOAuthStartResult> {
  pruneExpiredFlows();
  const serverUrl = input.serverUrl.trim();
  if (!/^https?:\/\//i.test(serverUrl)) {
    throw new Error('MCP OAuth requires an http(s) server URL.');
  }

  const resource = await discoverProtectedResource(serverUrl);
  const authServer = await discoverAuthorizationServer(
    resource.authorizationServer,
  );

  const requestedScope =
    input.scope?.trim() ||
    (resource.scopes?.length ? resource.scopes.join(' ') : '') ||
    (authServer.scopesSupported?.length
      ? authServer.scopesSupported.join(' ')
      : '');

  const existing = readMcpOAuthRecordFromStore(input.serverName);
  const canReuseClient =
    existing &&
    existing.serverUrl === serverUrl &&
    existing.redirectUri === input.redirectUri &&
    existing.authorizationEndpoint === authServer.authorizationEndpoint &&
    Boolean(existing.clientId);
  const client = canReuseClient
    ? { clientId: existing.clientId, clientSecret: existing.clientSecret }
    : authServer.registrationEndpoint
      ? await registerPublicClient({
          registrationEndpoint: authServer.registrationEndpoint,
          redirectUri: input.redirectUri,
          clientName: CLIENT_NAME,
        }).catch((err: unknown) => {
          throw new Error(
            `MCP ${err instanceof Error ? err.message : String(err)} The authorization server may require a manually configured client id.`,
          );
        })
      : null;
  if (!client) {
    throw new Error(
      'The MCP authorization server does not support dynamic client registration. Configure the server with a static `Authorization` header instead.',
    );
  }

  const pkce = generatePkcePair();
  const state = generateOAuthState();
  const record: McpOAuthRecord = {
    serverUrl,
    resource: resource.resource,
    authorizationEndpoint: authServer.authorizationEndpoint,
    tokenEndpoint: authServer.tokenEndpoint,
    registrationEndpoint: authServer.registrationEndpoint,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    redirectUri: input.redirectUri,
    scope: requestedScope || undefined,
    tokens: undefined,
    updatedAt: new Date().toISOString(),
  };

  pendingFlows.set(state, {
    phase: 'awaiting_callback',
    serverName: input.serverName,
    verifier: pkce.verifier,
    record,
    createdAt: Date.now(),
  });

  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: input.redirectUri,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state,
    resource: resource.resource,
  });
  if (requestedScope) query.set('scope', requestedScope);
  const separator = authServer.authorizationEndpoint.includes('?') ? '&' : '?';
  return {
    serverName: input.serverName,
    authorizationUrl: `${authServer.authorizationEndpoint}${separator}${query.toString()}`,
    state,
    expiresAt: Date.now() + PENDING_FLOW_TTL_MS,
  };
}

/** Exchange the authorization code delivered to the redirect URI for tokens. */
export async function completeMcpOAuthFlow(input: {
  state: string;
  code: string;
}): Promise<{ serverName: string }> {
  pruneExpiredFlows();
  const flow = pendingFlows.get(input.state);
  if (flow?.phase !== 'awaiting_callback') {
    throw new Error(
      'Unknown or expired MCP OAuth state. Restart the login flow.',
    );
  }
  // Stays in the map while the code is exchanged so a logout can cancel it.
  flow.phase = 'exchanging';

  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: flow.record.redirectUri,
    client_id: flow.record.clientId,
    code_verifier: flow.verifier,
    resource: flow.record.resource,
  });
  if (flow.record.clientSecret) {
    params.set('client_secret', flow.record.clientSecret);
  }
  let tokens: OAuthTokenSet;
  try {
    tokens = await requestToken(flow.record.tokenEndpoint, params);
  } catch (err) {
    pendingFlows.delete(input.state);
    throw err;
  }
  // A logout during the exchange removed the flow; the logout wins.
  if (pendingFlows.get(input.state) !== flow) {
    throw new Error(
      'MCP OAuth login was cancelled by a logout. Restart the login flow.',
    );
  }
  pendingFlows.delete(input.state);

  writeMcpOAuthRecordToStore(flow.serverName, {
    ...flow.record,
    tokens,
    updatedAt: new Date().toISOString(),
  });
  return { serverName: flow.serverName };
}

export function getMcpOAuthRecord(serverName: string): McpOAuthRecord | null {
  return readMcpOAuthRecordFromStore(serverName);
}

/**
 * Forget a server's credentials and cancel its pending logins. Returns whether
 * stored credentials existed. An in-flight refresh sees the record gone and
 * does not write it back.
 */
export function clearMcpOAuth(serverName: string): boolean {
  for (const [state, flow] of pendingFlows) {
    if (flow.serverName === serverName) pendingFlows.delete(state);
  }
  const secretName = mcpOAuthSecretName(serverName);
  if (!readStoredRuntimeSecret(secretName)) return false;
  saveNamedRuntimeSecrets({ [secretName]: null });
  return true;
}

export function getMcpOAuthStatus(
  serverName: string,
  config: Pick<McpServerConfig, 'auth' | 'url'>,
): McpOAuthStatus {
  if (config.auth !== 'oauth') return { method: 'none' };
  const record = readMcpOAuthRecordFromStore(serverName);
  if (!record || (config.url && record.serverUrl !== config.url.trim())) {
    return { method: 'oauth', state: 'unauthorized' };
  }
  if (
    record.refreshFailure &&
    (!record.tokens?.accessToken || tokenExpiresSoon(record.tokens))
  ) {
    return {
      method: 'oauth',
      state: 'refresh_failed',
      expiresAt: record.tokens?.expiresAt ?? null,
    };
  }
  if (!record.tokens?.accessToken) {
    return { method: 'oauth', state: 'unauthorized' };
  }
  const expiresAt = record.tokens.expiresAt ?? null;
  if (tokenExpiresSoon(record.tokens) && !record.tokens.refreshToken) {
    return { method: 'oauth', state: 'expired', expiresAt };
  }
  return {
    method: 'oauth',
    state: 'connected',
    expiresAt,
    scope: record.tokens.scope || record.scope,
  };
}

/**
 * Return a fresh access token for a server, refreshing via the stored refresh
 * token when the current one is missing or about to expire. Returns null when
 * the server has no usable credentials (the user must re-run the login flow).
 * Concurrent callers for one server share a single refresh request, since
 * providers that rotate refresh tokens revoke the grant on reuse.
 */
export async function ensureFreshMcpAccessToken(
  serverName: string,
): Promise<string | null> {
  let refresh = refreshInFlight.get(serverName);
  if (!refresh) {
    refresh = refreshMcpAccessToken(serverName).finally(() => {
      refreshInFlight.delete(serverName);
    });
    refreshInFlight.set(serverName, refresh);
  }
  const outcome = await refresh;
  if (outcome !== 'fresh' && outcome !== 'refreshed') return null;
  return readMcpOAuthRecordFromStore(serverName)?.tokens?.accessToken ?? null;
}

async function refreshMcpAccessToken(
  serverName: string,
): Promise<McpTokenRefreshOutcome> {
  const record = readMcpOAuthRecordFromStore(serverName);
  const tokens = record?.tokens;
  if (!record || !tokens?.accessToken) return 'unauthorized';

  if (!tokenExpiresSoon(tokens)) return 'fresh';
  const sentRefreshToken = tokens.refreshToken;
  if (!sentRefreshToken) return 'signed-out';

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: sentRefreshToken,
    client_id: record.clientId,
    resource: record.resource,
  });
  if (record.clientSecret) params.set('client_secret', record.clientSecret);

  let result:
    | { refreshed: OAuthTokenSet }
    | { failure: 'rejected' | 'unavailable' };
  try {
    result = { refreshed: await requestToken(record.tokenEndpoint, params) };
  } catch (err) {
    const failure =
      err instanceof OAuthTokenRequestError && err.code === 'invalid_grant'
        ? 'rejected'
        : 'unavailable';
    logger.warn(
      {
        serverName,
        reason: failure,
        err: err instanceof Error ? err.message : String(err),
      },
      'MCP OAuth token refresh failed',
    );
    result = { failure };
  }

  // Re-read after the await: a login, logout, or another process may have
  // replaced the record meanwhile, and its write wins over this one.
  const current = readMcpOAuthRecordFromStore(serverName);
  if (current?.tokens?.refreshToken !== sentRefreshToken) {
    return current?.tokens?.accessToken && !tokenExpiresSoon(current.tokens)
      ? 'refreshed'
      : 'unauthorized';
  }
  const updatedAt = new Date().toISOString();
  if ('refreshed' in result) {
    writeMcpOAuthRecordToStore(serverName, {
      ...current,
      tokens: {
        ...result.refreshed,
        refreshToken: result.refreshed.refreshToken || sentRefreshToken,
      },
      refreshFailure: undefined,
      updatedAt,
    });
    return 'refreshed';
  }
  const rejected = result.failure === 'rejected';
  writeMcpOAuthRecordToStore(serverName, {
    ...current,
    tokens: rejected ? undefined : current.tokens,
    refreshFailure: { reason: result.failure, at: updatedAt },
    updatedAt,
  });
  return rejected ? 'signed-out' : 'unavailable';
}

/**
 * Resolve the MCP server map handed to the container: for servers configured
 * with `auth: "oauth"`, inject a fresh `Authorization` header. Servers without
 * usable credentials are passed through unchanged and will surface as
 * unauthorized in `/mcp list` and the console.
 */
export async function resolveMcpServersForRuntime(
  servers: Record<string, McpServerConfig>,
): Promise<Record<string, McpServerConfig>> {
  const entries = await Promise.all(
    Object.entries(servers).map(
      async ([name, config]): Promise<[string, McpServerConfig]> => {
        if (
          config.auth !== 'oauth' ||
          config.enabled === false ||
          !supportsMcpOAuth(config.transport)
        ) {
          return [name, config];
        }
        const accessToken = await ensureFreshMcpAccessToken(name);
        if (!accessToken) return [name, config];
        return [
          name,
          {
            ...config,
            headers: {
              ...config.headers,
              Authorization: `Bearer ${accessToken}`,
            },
          },
        ];
      },
    ),
  );
  return Object.fromEntries(entries);
}
