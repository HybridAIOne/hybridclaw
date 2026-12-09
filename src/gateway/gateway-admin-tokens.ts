import { readString } from '@hybridclaw/shared/primitive-values';
import { getAgentById } from '../agents/agent-registry.js';
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import {
  ADMIN_RBAC_ACTIONS,
  ADMIN_TOKEN_RBAC_ACTIONS,
  type AdminRbacAction,
  AGENT_SCOPED_TOKEN_ACTIONS,
  collectAdminActionClaims,
  isAdminActionAllowed,
  isAgentScopedTokenAction,
  readAgentScopeClaim,
} from '../security/admin-rbac.js';
import {
  type ApiTokenMetadata,
  createApiToken,
  listApiTokens,
  normalizeApiTokenClaims,
  revokeApiToken,
} from '../security/api-tokens.js';
import { normalizeStoredExpiry } from '../security/stored-expiry.js';
import { isRecord } from '../utils/type-guards.js';

export interface GatewayAdminTokensResponse {
  tokens: ApiTokenMetadata[];
  total: number;
  actions: AdminRbacAction[];
}

export interface GatewayAdminTokenCreateResponse {
  token: string;
  apiToken: ApiTokenMetadata;
}

export interface GatewayAdminTokenRevokeResponse {
  apiToken: ApiTokenMetadata;
}

export interface AdminTokenAuditContext {
  sessionId?: string;
  actor?: string | null;
  sourceIp?: string | null;
}

// A token with this claim is the owner's: notifications and chats bound to the
// owner are its own (`web-notification-routes.ts`). Only a pass signed with the
// auth secret, or an unscoped admin who may create tokens, can mint one.
export const OWNER_DEVICE_CLAIM = 'owner';

export function isOwnerDeviceToken(
  claims: Record<string, unknown> | null | undefined,
): boolean {
  return claims?.[OWNER_DEVICE_CLAIM] === true;
}

function resolveAllowedAdminTokenActions(
  authPayload: Record<string, unknown> | null,
): AdminRbacAction[] {
  return ADMIN_TOKEN_RBAC_ACTIONS.filter((action) =>
    isAdminActionAllowed(authPayload, action),
  );
}

function resolveAuditSessionId(audit: AdminTokenAuditContext): string {
  return audit.sessionId || audit.actor || 'admin:anonymous';
}

function recordTokenAudit(params: {
  type: 'token.created' | 'token.revoked';
  audit: AdminTokenAuditContext;
  token: ApiTokenMetadata;
}): void {
  recordAuditEvent({
    sessionId: resolveAuditSessionId(params.audit),
    runId: makeAuditRunId(
      params.type === 'token.created' ? 'token-create' : 'token-revoke',
    ),
    event: {
      type: params.type,
      id: params.token.id,
      label: params.token.label,
      claims: params.token.claims,
      actor: params.audit.actor || null,
      sourceIp: params.audit.sourceIp || null,
    },
  });
}

function normalizeStringArrayClaim(
  value: unknown,
  field: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    return value
      .split(/[,\s]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  if (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'string')
  ) {
    return value.map((entry) => entry.trim()).filter(Boolean);
  }
  throw new GatewayRequestError(400, `\`${field}\` must be a string or array.`);
}

function buildClaimsFromBody(body: Record<string, unknown>) {
  if (isRecord(body.claims)) {
    return normalizeApiTokenClaims(body.claims);
  }

  const claims: Record<string, unknown> = {};
  const actions = normalizeStringArrayClaim(body.actions, 'actions');
  const scope = normalizeStringArrayClaim(body.scope, 'scope');
  const roles = normalizeStringArrayClaim(body.roles, 'roles');
  const agentIds = normalizeStringArrayClaim(body.agentIds, 'agentIds');
  const role =
    typeof body.role === 'string' && body.role.trim()
      ? body.role.trim()
      : undefined;

  if (actions !== undefined) claims.actions = actions;
  if (scope !== undefined) claims.scope = scope.join(' ');
  if (roles !== undefined) claims.roles = roles;
  if (role !== undefined) claims.role = role;
  if (agentIds !== undefined) claims.agentIds = agentIds;

  if (
    !Object.hasOwn(claims, 'actions') &&
    !Object.hasOwn(claims, 'scope') &&
    !Object.hasOwn(claims, 'role') &&
    !Object.hasOwn(claims, 'roles') &&
    !Object.hasOwn(claims, 'agentIds')
  ) {
    throw new GatewayRequestError(
      400,
      'API token claims are required. Provide `actions`, `scope`, `role`, `roles`, `agentIds`, or `claims`.',
    );
  }

  return normalizeApiTokenClaims(claims);
}

function normalizeCreateBody(body: unknown): {
  label: string;
  claims: Record<string, unknown>;
  expiresAt: string | null;
} {
  if (!isRecord(body)) {
    throw new GatewayRequestError(400, 'Request body must be an object.');
  }
  const label = readString(body.label);
  if (!label) {
    throw new GatewayRequestError(400, '`label` is required.');
  }
  let expiresAt: string | null = null;
  try {
    expiresAt = normalizeStoredExpiry(
      typeof body.expiresAt === 'string' && body.expiresAt.trim()
        ? body.expiresAt
        : null,
      '`expiresAt`',
    );
  } catch (error) {
    throw new GatewayRequestError(400, (error as Error).message);
  }
  const claims = buildClaimsFromBody(body);
  validateAgentScopeClaims(claims);
  return { label, claims, expiresAt };
}

/**
 * Validates an `agentIds` claim in place: known agents only, deduplicated,
 * no roles, and only agent-scopable actions (defaulting to all of them when
 * none are given). Shared by the admin API, nested `claims`, and the CLI.
 */
export function validateAgentScopeClaims(
  claims: Record<string, unknown>,
): void {
  if (!Object.hasOwn(claims, 'agentIds')) return;
  const raw = claims.agentIds;
  if (
    !Array.isArray(raw) ||
    !raw.every((entry) => typeof entry === 'string' && entry.trim())
  ) {
    throw new GatewayRequestError(
      400,
      '`agentIds` must be an array of non-empty agent ids.',
    );
  }
  const agentIds = readAgentScopeClaim(claims) ?? [];
  if (agentIds.length === 0) {
    throw new GatewayRequestError(
      400,
      '`agentIds` must name at least one agent.',
    );
  }
  const unknown = agentIds.filter((agentId) => !getAgentById(agentId));
  if (unknown.length > 0) {
    throw new GatewayRequestError(
      400,
      `Unknown agent id(s) in \`agentIds\`: ${unknown.join(', ')}.`,
    );
  }
  claims.agentIds = [...new Set(agentIds)];
  if (Object.hasOwn(claims, 'role') || Object.hasOwn(claims, 'roles')) {
    throw new GatewayRequestError(
      400,
      'Agent-scoped tokens do not accept `role` or `roles`; use `actions`.',
    );
  }
  const explicitActions = collectAdminActionClaims(claims);
  if (!explicitActions || explicitActions.size === 0) {
    claims.actions = [...AGENT_SCOPED_TOKEN_ACTIONS];
    delete claims.scope;
  }
  const actions = collectAdminActionClaims(claims) ?? new Set<string>();
  const disallowed = [...actions].filter(
    (action) => !isAgentScopedTokenAction(action),
  );
  if (disallowed.length > 0) {
    throw new GatewayRequestError(
      400,
      `Agent-scoped tokens only support the actions ${AGENT_SCOPED_TOKEN_ACTIONS.join(', ')}. Not allowed: ${disallowed.join(', ')}.`,
    );
  }
}

export function getGatewayAdminTokens(options: {
  authPayload: Record<string, unknown> | null;
}): GatewayAdminTokensResponse {
  const tokens = listApiTokens();
  return {
    tokens,
    total: tokens.length,
    actions: resolveAllowedAdminTokenActions(options.authPayload),
  };
}

/**
 * Claims in `minted` that `minter` does not hold itself: catalog actions it
 * may not perform, the full `*` wildcard (which also opens routes the catalog
 * does not map), and the owner claim. Empty for an unscoped minter.
 */
export function findClaimsBeyondMinter(
  minter: Record<string, unknown> | null,
  minted: Record<string, unknown>,
): string[] {
  const minterClaims = collectAdminActionClaims(minter);
  if (!minterClaims) return [];
  const excess: string[] = ADMIN_RBAC_ACTIONS.filter(
    (action) =>
      isAdminActionAllowed(minted, action) &&
      !isAdminActionAllowed(minter, action),
  );
  if (collectAdminActionClaims(minted)?.has('*') && !minterClaims.has('*')) {
    excess.push('*');
  }
  // Fail closed (2026-12-04, invariants audit S6): only an unscoped minter
  // gives a token the owner's chats; scoped admins never held them.
  if (isOwnerDeviceToken(minted)) excess.push(OWNER_DEVICE_CLAIM);
  return excess;
}

export function assertClaimsWithinMinter(
  minter: Record<string, unknown> | null,
  minted: Record<string, unknown>,
): void {
  const excess = findClaimsBeyondMinter(minter, minted);
  if (excess.length === 0) return;
  throw new GatewayRequestError(
    403,
    `A token cannot claim more than its creator holds. Not held: ${excess.join(', ')}.`,
  );
}

/**
 * Mints an `hck_` token. `minter` is the payload of the credential that
 * authorized the mint, or null for an unscoped one (master token, local
 * operator, a pass signed with the auth secret); the token never exceeds it.
 */
export function createGatewayAdminToken(options: {
  body: unknown;
  audit: AdminTokenAuditContext;
  minter: Record<string, unknown> | null;
}): GatewayAdminTokenCreateResponse {
  const body = normalizeCreateBody(options.body);
  assertClaimsWithinMinter(options.minter, body.claims);
  const result = createApiToken({
    label: body.label,
    claims: body.claims,
    expiresAt: body.expiresAt,
    createdBy: options.audit.actor || null,
  });
  recordTokenAudit({
    type: 'token.created',
    audit: options.audit,
    token: result.metadata,
  });
  return {
    token: result.token,
    apiToken: result.metadata,
  };
}

export function revokeGatewayAdminToken(options: {
  id: string;
  audit: AdminTokenAuditContext;
}): GatewayAdminTokenRevokeResponse {
  const token = revokeApiToken(options.id);
  if (!token) {
    throw new GatewayRequestError(404, 'API token not found.');
  }
  recordTokenAudit({
    type: 'token.revoked',
    audit: options.audit,
    token,
  });
  return { apiToken: token };
}
