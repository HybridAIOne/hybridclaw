import type { IncomingMessage, ServerResponse } from 'node:http';
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import { agentWorkspaceDir } from '../infra/ipc.js';
import {
  isOneTimeSignInSecretName,
  ONE_TIME_SIGN_IN_TTL_MS,
  resolveOneTimeBrowserSignInSecret,
} from '../security/browser-one-time-sign-ins.js';
import {
  isPaymentCardSecretName,
  resolveBrowserPaymentCardSecret,
} from '../security/browser-payment-cards.js';
import { browserSignInHostProblem } from '../security/browser-sign-ins.js';
import {
  isRuntimeSecretName,
  RUNTIME_MASTER_KEY_ENV,
  readStoredRuntimeSecret,
} from '../security/runtime-secrets.js';
import type { SecretSinkKind } from '../security/secret-handles.js';
import { rememberResolvedSecretForLeakScan } from '../security/secret-leak-corpus.js';
import {
  normalizeSecretSessionId,
  normalizeSecretString as normalizeString,
} from '../security/secret-normalization.js';
import {
  evaluateSecretPolicyAccess,
  readWorkspaceSecretPolicyState,
} from '../security/secret-policy.js';
import { parseSessionKey } from '../session/session-key.js';
import { readJsonBody, sendJson } from './gateway-http-utils.js';

type ApiSecretInjectBody = {
  secretName?: unknown;
  sessionId?: unknown;
  agentId?: unknown;
  skillName?: unknown;
  sinkKind?: unknown;
  host?: unknown;
  selector?: unknown;
};

// Credentials that authenticate to this gateway or unlock its secret store.
// Resolving one into any sink would hand an agent the operator's access, so
// no workspace policy rule can allow it.
const GATEWAY_CREDENTIAL_SECRET_NAMES: ReadonlySet<string> = new Set([
  'GATEWAY_API_TOKEN',
  'HYBRIDCLAW_AUTH_SECRET',
  RUNTIME_MASTER_KEY_ENV,
  'WEB_API_TOKEN',
]);

export function resolveSecretAgentId(params: {
  sessionId?: string;
  agentId?: string;
}): string {
  const explicit = normalizeString(params.agentId);
  if (explicit) return explicit;
  const parsed = parseSessionKey(normalizeString(params.sessionId));
  return parsed?.agentId || DEFAULT_AGENT_ID;
}

export function assertSecretResolveAllowed(params: {
  sessionId?: string;
  agentId?: string;
  skillName?: string;
  secretSource: 'store';
  secretId: string;
  sinkKind: SecretSinkKind;
  host?: string;
  selector?: string;
}): void {
  if (GATEWAY_CREDENTIAL_SECRET_NAMES.has(params.secretId.trim())) {
    throw new GatewayRequestError(
      403,
      `Stored secret ${params.secretId} is a gateway credential and is never resolved into a ${params.sinkKind} sink.`,
    );
  }
  const value = readStoredRuntimeSecret(params.secretId);
  if (!value) {
    throw new GatewayRequestError(
      400,
      `Stored secret ${params.secretId} is not set.`,
    );
  }
  // A website sign-in only ever reaches its own site; no policy rule widens it.
  const signInProblem = browserSignInHostProblem(params.secretId, params.host);
  if (signInProblem) throw new GatewayRequestError(403, signInProblem);

  const agentId = resolveSecretAgentId(params);
  const workspacePath = agentWorkspaceDir(agentId);
  const state = readWorkspaceSecretPolicyState(workspacePath);
  const evaluation = evaluateSecretPolicyAccess({
    state,
    context: {
      agentId,
      skillName: params.skillName,
      secretSource: params.secretSource,
      secretId: params.secretId,
      sinkKind: params.sinkKind,
      host: params.host,
      selector: params.selector,
    },
  });
  if (evaluation.decision === 'allow') return;
  throw new GatewayRequestError(
    403,
    `Secret ${params.secretSource}:${params.secretId} is blocked by secret resolution policy.`,
  );
}

export function recordSecretResolved(params: {
  sessionId?: string;
  runId?: string;
  skillName?: string;
  secretSource:
    | 'store'
    | 'one-time-sign-in'
    | 'payment-card'
    | 'google-oauth'
    | 'hubspot-oauth'
    | 'microsoft-oauth';
  secretId: string;
  sinkKind: SecretSinkKind;
  host?: string;
  selector?: string;
}): void {
  const sessionId = normalizeSecretSessionId(params.sessionId);
  recordAuditEvent({
    sessionId,
    runId: params.runId || makeAuditRunId('secret'),
    event: {
      type: 'secret.resolved',
      skill: normalizeString(params.skillName) || null,
      secretRef: {
        source: params.secretSource,
        id: params.secretId,
      },
      sinkKind: params.sinkKind,
      host: normalizeString(params.host) || null,
      selector: normalizeString(params.selector) || null,
    },
  });
}

export function recordSecretUnsafeEscaped(params: {
  sessionId?: string;
  runId?: string;
  skillName?: string;
  secretSource:
    | 'store'
    | 'payment-card'
    | 'google-oauth'
    | 'hubspot-oauth'
    | 'microsoft-oauth';
  secretId: string;
  sinkKind: SecretSinkKind;
  host?: string;
  selector?: string;
  reason: string;
}): void {
  const sessionId = normalizeSecretSessionId(params.sessionId);
  recordAuditEvent({
    sessionId,
    runId: params.runId || makeAuditRunId('secret-escape'),
    event: {
      type: 'secret.unsafe_escape',
      skill: normalizeString(params.skillName) || null,
      secretRef: {
        source: params.secretSource,
        id: params.secretId,
      },
      sinkKind: params.sinkKind,
      host: normalizeString(params.host) || null,
      selector: normalizeString(params.selector) || null,
      reason: params.reason,
    },
  });
}

type SecretInjectionParams = {
  secretName: string;
  sessionId?: string;
  agentId?: string;
  skillName?: string;
  host?: string;
  selector?: string;
};

function unavailableOneTimeSignIn(): GatewayRequestError {
  return new GatewayRequestError(
    403,
    'The one-time sign-in is unavailable for this page and chat. Ask for the sign-in again.',
  );
}

// Only browser fills can consume the transient credentials.
export function resolveDomSecretForInjection(
  params: SecretInjectionParams,
): string {
  const secretName = normalizeString(params.secretName);
  if (
    !isOneTimeSignInSecretName(secretName) ||
    !isRuntimeSecretName(secretName)
  ) {
    return resolveStoredSecretForInjection({
      ...params,
      secretName,
      sinkKind: 'dom',
    });
  }
  const value = resolveOneTimeBrowserSignInSecret({
    ...params,
    name: secretName,
  });
  if (value === null) throw unavailableOneTimeSignIn();
  recordSecretResolved({
    ...params,
    secretSource: 'one-time-sign-in',
    secretId: secretName,
    sinkKind: 'dom',
  });
  rememberResolvedSecretForLeakScan({
    sessionId: normalizeSecretSessionId(params.sessionId),
    secretId: secretName,
    value,
    ttlMs: ONE_TIME_SIGN_IN_TTL_MS,
  });
  return value;
}

export function resolveStoredSecretForInjection(
  params: SecretInjectionParams & { sinkKind: SecretSinkKind },
): string {
  const secretName = normalizeString(params.secretName);
  if (!isRuntimeSecretName(secretName)) {
    throw new GatewayRequestError(400, `Invalid secret name: ${secretName}`);
  }
  if (isPaymentCardSecretName(secretName)) {
    return resolvePaymentCardForInjection({ ...params, secretName });
  }
  if (isOneTimeSignInSecretName(secretName)) {
    throw unavailableOneTimeSignIn();
  }
  assertSecretResolveAllowed({
    sessionId: params.sessionId,
    agentId: params.agentId,
    skillName: params.skillName,
    secretSource: 'store',
    secretId: secretName,
    sinkKind: params.sinkKind,
    host: params.host,
    selector: params.selector,
  });
  const value = readStoredRuntimeSecret(secretName);
  if (!value) {
    throw new GatewayRequestError(
      400,
      `Stored secret ${secretName} is not set.`,
    );
  }
  recordSecretResolved({
    sessionId: params.sessionId,
    skillName: params.skillName,
    secretSource: 'store',
    secretId: secretName,
    sinkKind: params.sinkKind,
    host: params.host,
    selector: params.selector,
  });
  recordSecretUnsafeEscaped({
    sessionId: params.sessionId,
    skillName: params.skillName,
    secretSource: 'store',
    secretId: secretName,
    sinkKind: params.sinkKind,
    host: params.host,
    selector: params.selector,
    reason: `inject ${secretName} into ${params.sinkKind} sink`,
  });
  rememberResolvedSecretForLeakScan({
    sessionId: normalizeSecretSessionId(params.sessionId),
    secretId: secretName,
    value,
  });
  return value;
}

/**
 * A card the user entered in their card sheet (`security/browser-payment-cards.ts`):
 * held in memory and bound to its site, so no workspace policy applies.
 */
function resolvePaymentCardForInjection(params: {
  secretName: string;
  sessionId?: string;
  skillName?: string;
  sinkKind: SecretSinkKind;
  host?: string;
  selector?: string;
}): string {
  let value: string;
  try {
    value = resolveBrowserPaymentCardSecret(params.secretName, params.host);
  } catch (error) {
    throw new GatewayRequestError(
      403,
      error instanceof Error ? error.message : 'The card is not available.',
    );
  }
  recordSecretResolved({
    ...params,
    secretSource: 'payment-card',
    secretId: params.secretName,
  });
  rememberResolvedSecretForLeakScan({
    sessionId: normalizeSecretSessionId(params.sessionId),
    secretId: params.secretName,
    value,
  });
  return value;
}

export async function handleApiSecretInject(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = (await readJsonBody(req)) as ApiSecretInjectBody;
  const secretName = normalizeString(body.secretName);
  const sinkKindInput = normalizeString(body.sinkKind).toLowerCase();
  if (sinkKindInput && sinkKindInput !== 'dom') {
    throw new GatewayRequestError(
      400,
      '`/api/secret/inject` only supports DOM injection.',
    );
  }
  const value = resolveDomSecretForInjection({
    secretName,
    sessionId: normalizeString(body.sessionId),
    agentId: normalizeString(body.agentId),
    skillName: normalizeString(body.skillName),
    host: normalizeString(body.host),
    selector: normalizeString(body.selector),
  });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  // This gateway-token-only container endpoint intentionally carries cleartext.
  sendJson(res, 200, {
    ok: true,
    secretName,
    value,
  });
}
