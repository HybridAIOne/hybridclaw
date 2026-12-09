import { X509Certificate } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { errorMessage } from '@hybridclaw/shared/errors';
import { getAgentById } from '../agents/agent-registry.js';
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import { getRuntimeConfig } from '../config/runtime-config.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import { readRequestBody, sendJson } from '../gateway/gateway-http-utils.js';
import {
  normalizeHttpOrigin,
  resolveForwardedRequestOrigin,
} from '../gateway/gateway-url-utils.js';
import {
  AgentIdentityValidationError,
  parseAgentIdentity,
} from '../identity/agent-id.js';
import { logger } from '../logger.js';
import { decodeA2AJsonRpcRequest, type JsonRpcId } from './a2a-json-rpc.js';
import {
  A2A_AGENT_CARD_READ_SCOPE,
  A2A_MESSAGE_SEND_SCOPE,
  A2A_TASK_SEND_SCOPE,
} from './a2a-outbox-delivery.js';
import {
  A2ADelegationTokenError,
  A2ARevokedDelegationTokenError,
  decodeA2ADelegationTokenClaims,
  verifyA2ADelegationToken,
} from './delegation-token.js';
import {
  decryptA2AEnvelope,
  digestA2ATransportEnvelope,
  getA2ATrustedE2EEPeer,
} from './e2ee.js';
import {
  type A2AEnvelope,
  A2AEnvelopeDuplicateError,
  A2AEnvelopeValidationError,
  summarizeA2AEnvelopeForAudit,
  validateA2AEnvelope,
} from './envelope.js';
import { isLocalA2AAgentId, resolveLocalA2AAgentId } from './identity.js';
import { acceptA2AInboundEnvelope } from './inbound-pipeline.js';
import { getA2AEnvelope } from './store.js';
import {
  type A2AAgentCardTrustLevel,
  type A2ATrustedA2APeer,
  getSharedTrustedA2AJsonRpcPeerByPublicKeyPem,
  getSharedTrustedA2AJsonRpcPeerBySender,
  listA2ATrustedA2APeers,
  type SharedTrustedA2AJsonRpcPeer,
  type UpsertA2ATrustedA2APeerInput,
  upsertA2ATrustedA2APeer,
} from './trust-ledger.js';
import { isRecord } from './utils.js';

export const A2A_JSON_RPC_INBOUND_PATH = '/a2a';
export const A2A_HTTP_ENVELOPE_INBOUND_PATH = '/a2a/envelopes';
export const A2A_INBOUND_MAX_BODY_BYTES = 1_000_000;

export type A2AJsonRpcInboundSignatureOutcome =
  | 'passed'
  | 'failed'
  | 'missing_peer'
  | 'revoked';
export type A2AJsonRpcInboundDownstreamDisposition =
  | 'delivered'
  | 'validation_failed'
  | 'duplicate'
  | 'rejected'
  | 'error';
export type A2AAgentCardPeerTrustLevel = A2AAgentCardTrustLevel;
type A2AInboundAuthMode = 'signed_bearer' | 'peer_public_key';
type A2AAuthenticatedPeer = {
  peer: SharedTrustedA2AJsonRpcPeer;
  authMode: A2AInboundAuthMode;
};
type A2AInboundHandler = (params: {
  rawBody: string;
  authorization: string | null | undefined;
  audience: string;
  mtlsPublicKeyPem?: string | null;
}) => Promise<A2AInboundResult>;

export type { A2ATrustedA2APeer, UpsertA2ATrustedA2APeerInput };
export { listA2ATrustedA2APeers, upsertA2ATrustedA2APeer };

export interface A2AInboundResult {
  statusCode: number;
  body: Record<string, unknown>;
}

export interface A2AAgentCardPeerTrustResult {
  trustLevel: A2AAgentCardPeerTrustLevel;
  peerId?: string;
}

class A2AMissingTrustedPeerError extends A2ADelegationTokenError {
  constructor(message = 'No trusted A2A peer for token sender') {
    super(message);
    this.name = 'A2AMissingTrustedPeerError';
  }
}

function readHeader(
  headers: IncomingMessage['headers'],
  headerName: string,
): string {
  const raw = headers[headerName.toLowerCase()];
  if (Array.isArray(raw)) return raw[0] || '';
  return raw || '';
}

function normalizePemText(value: string): string {
  return value.trim().replace(/\r\n/g, '\n');
}

function publicKeysMatch(leftPem: string, rightPem: string): boolean {
  return normalizePemText(leftPem) === normalizePemText(rightPem);
}

export function extractA2AMtlsPublicKeyPem(
  req: IncomingMessage,
): string | null {
  const socket = req.socket as {
    authorized?: boolean;
    getPeerCertificate?: (detailed?: boolean) => { raw?: Buffer } | null;
  };
  if (
    socket.authorized !== true ||
    typeof socket.getPeerCertificate !== 'function'
  ) {
    return null;
  }
  const certificate = socket.getPeerCertificate(true);
  if (!certificate?.raw || certificate.raw.length === 0) {
    return null;
  }
  try {
    return new X509Certificate(certificate.raw).publicKey
      .export({ format: 'pem', type: 'spki' })
      .toString();
  } catch {
    return null;
  }
}

function extractBearerToken(authorization: string | null | undefined): string {
  const normalized = String(authorization || '').trim();
  const separator = [...normalized].findIndex((character) =>
    /\s/u.test(character),
  );
  const scheme =
    separator < 0 ? normalized : normalized.slice(0, separator).trim();
  const token = separator < 0 ? '' : normalized.slice(separator).trim();
  if (scheme.toLowerCase() !== 'bearer' || !token) {
    throw new A2ADelegationTokenError('Authorization bearer token is required');
  }
  return token;
}

function normalizeAudience(url: URL): string {
  return new URL(url.pathname, url.origin).toString();
}

/**
 * Resolve the delegation-token audience expected for an inbound A2A request.
 *
 * The HTTP router builds `url` from a fixed `http://localhost` base, but
 * senders sign the token audience against our advertised Agent Card URL. Behind
 * a TLS-terminating tunnel that URL uses the public `https://<host>` origin, so
 * we must reconstruct the same origin the Agent Card advertises
 * (`deployment.public_url` when set, otherwise the forwarded request origin)
 * instead of trusting the localhost base. Otherwise the audience never matches
 * and every inbound message is rejected with `JWT audience does not match`.
 */
function resolveInboundAudience(req: IncomingMessage, url: URL): string {
  const configuredOrigin = normalizeHttpOrigin(
    getRuntimeConfig().deployment.public_url,
  );
  const origin = configuredOrigin ?? resolveForwardedRequestOrigin(req);
  return normalizeAudience(new URL(url.pathname, origin));
}

function localRecipientResolves(recipientAgentId: string): boolean {
  if (!recipientAgentId.includes('@')) {
    return Boolean(getAgentById(recipientAgentId));
  }
  return resolveLocalA2AAgentId(recipientAgentId) !== null;
}

function parseJsonRpcPayload(rawBody: string): unknown {
  return JSON.parse(rawBody) as unknown;
}

function parseHttpEnvelopePayload(rawBody: string): A2AEnvelope {
  try {
    return validateA2AEnvelope(JSON.parse(rawBody) as unknown);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new A2AEnvelopeValidationError([error.message]);
    }
    throw error;
  }
}

function jsonRpcRequestMeta(parsed: unknown): {
  method: 'message/send' | 'tasks/send';
  id: JsonRpcId;
} {
  if (!isRecord(parsed) || parsed.jsonrpc !== '2.0') {
    throw new A2AEnvelopeValidationError([
      'A2A JSON-RPC payload must use jsonrpc "2.0"',
    ]);
  }
  if (parsed.method !== 'message/send' && parsed.method !== 'tasks/send') {
    throw new A2AEnvelopeValidationError([
      'A2A JSON-RPC method must be message/send or tasks/send',
    ]);
  }
  const id =
    typeof parsed.id === 'string' ||
    typeof parsed.id === 'number' ||
    parsed.id === null
      ? parsed.id
      : null;
  return { method: parsed.method, id };
}

function extractErrorReason(error: unknown): string {
  if (error instanceof A2AEnvelopeValidationError) {
    return error.issues.join('; ');
  }
  return errorMessage(error);
}

function peerInstanceIdFromEnvelope(
  envelope: A2AEnvelope | null,
): string | null {
  const parts = envelope?.sender_agent_id.split('@') ?? [];
  return parts.length === 3 && parts[2] ? parts[2] : null;
}

function peerInstanceId(peer: SharedTrustedA2AJsonRpcPeer): string {
  return parseAgentIdentity(peer.senderAgentId).instanceId;
}

function parseCanonicalEnvelopeAgentId(
  field: 'sender_agent_id' | 'recipient_agent_id',
  value: string,
) {
  try {
    return parseAgentIdentity(value);
  } catch (error) {
    if (error instanceof AgentIdentityValidationError) {
      throw new A2AEnvelopeValidationError([
        `${field} must be canonical (agent-slug@user@instance-id)`,
      ]);
    }
    throw error;
  }
}

function assertEnvelopeSenderMatchesPeer(
  envelope: A2AEnvelope,
  peer: SharedTrustedA2AJsonRpcPeer,
): void {
  if (envelope.sender_agent_id !== peer.senderAgentId) {
    throw new A2AEnvelopeValidationError([
      'sender_agent_id does not match authenticated A2A peer',
    ]);
  }
  const authenticatedPeerInstanceId = peerInstanceId(peer);
  if (envelope.sender_instance_id !== authenticatedPeerInstanceId) {
    throw new A2AEnvelopeValidationError([
      'sender_instance_id does not match authenticated A2A peer',
    ]);
  }
}

function assertCanonicalLocalRecipient(envelope: A2AEnvelope): void {
  const recipient = parseCanonicalEnvelopeAgentId(
    'recipient_agent_id',
    envelope.recipient_agent_id,
  );
  if (!isLocalA2AAgentId(recipient.id)) {
    throw new A2AEnvelopeValidationError([
      'recipient_agent_id instance-id does not match this instance',
    ]);
  }
  if (!localRecipientResolves(envelope.recipient_agent_id)) {
    throw new A2AEnvelopeValidationError([
      'recipient_agent_id does not resolve to a local agent',
    ]);
  }
}

function recordInboundAudit(params: {
  runId: string;
  peerId: string | null;
  peerInstanceId: string | null;
  authMode: A2AInboundAuthMode | null;
  method: 'message/send' | 'tasks/send' | null;
  agentId: string | null;
  signatureOutcome: A2AJsonRpcInboundSignatureOutcome;
  intent: string | null;
  downstreamDisposition: A2AJsonRpcInboundDownstreamDisposition;
  envelope: A2AEnvelope | null;
  statusCode: number;
  reason?: string;
}): void {
  const peerId = params.peerId || 'unknown';
  recordAuditEvent({
    sessionId: `a2a:inbound:${peerId}`,
    runId: params.runId,
    event: {
      type: 'a2a.inbound_post',
      peerId,
      peerInstanceId: params.peerInstanceId,
      authMode: params.authMode,
      method: params.method,
      agentId: params.agentId,
      signatureOutcome: params.signatureOutcome,
      intent: params.intent,
      downstreamDisposition: params.downstreamDisposition,
      statusCode: params.statusCode,
      ...(params.reason ? { reason: params.reason } : {}),
      ...(params.envelope
        ? { envelope: summarizeA2AEnvelopeForAudit(params.envelope) }
        : {}),
    },
  });
}

function jsonRpcErrorBody(params: {
  id: JsonRpcId;
  code: number;
  message: string;
  reason?: string;
}): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    error: {
      code: params.code,
      message: params.message,
      ...(params.reason ? { data: { reason: params.reason } } : {}),
    },
    id: params.id,
  };
}

function jsonRpcErrorCode(error: unknown): number {
  // A2A reserves -32001..-32099 for its own errors and defines no auth code,
  // so auth failures use the generic JSON-RPC server error.
  if (error instanceof A2ADelegationTokenError) return -32000;
  if (error instanceof A2AEnvelopeValidationError) return -32602;
  return -32603;
}

function jsonRpcErrorMessage(error: unknown): string {
  if (error instanceof A2ADelegationTokenError) return 'Unauthorized';
  if (error instanceof A2AEnvelopeValidationError) return 'Invalid params';
  return 'Internal error';
}

function resolveTrustedPeerForToken(params: {
  token: string;
}): SharedTrustedA2AJsonRpcPeer {
  const unverifiedClaims = decodeA2ADelegationTokenClaims(params.token);
  const peer = getSharedTrustedA2AJsonRpcPeerBySender(
    unverifiedClaims.sender_agent_id,
  );
  if (!peer) {
    throw new A2AMissingTrustedPeerError();
  }
  return peer;
}

function resolveTrustedPeerForMtlsPublicKey(
  mtlsPublicKeyPem: string,
): SharedTrustedA2AJsonRpcPeer | null {
  // Agent Card reads may not include a sender agent id, so trust is resolved
  // from the presented certificate key alone.
  return getSharedTrustedA2AJsonRpcPeerByPublicKeyPem(mtlsPublicKeyPem);
}

function verifySignedRequest(params: {
  token: string;
  envelope: A2AEnvelope;
  method?: 'message/send' | 'tasks/send';
  audience: string;
  now?: Date;
  peer: SharedTrustedA2AJsonRpcPeer;
}): void {
  verifyA2ADelegationToken({
    token: params.token,
    publicKeyPem: params.peer.a2a.publicKeyPem,
    audience: params.audience,
    requiredScope:
      params.method === 'tasks/send'
        ? A2A_TASK_SEND_SCOPE
        : A2A_MESSAGE_SEND_SCOPE,
    senderAgentId: params.envelope.sender_agent_id,
    targetAgentId: params.envelope.recipient_agent_id,
    ...(params.envelope.encryption
      ? { envelopeDigest: digestA2ATransportEnvelope(params.envelope) }
      : {}),
    now: params.now,
  });
}

function signatureOutcomeForError(
  error: unknown,
): A2AJsonRpcInboundSignatureOutcome {
  if (error instanceof A2AMissingTrustedPeerError) return 'missing_peer';
  if (error instanceof A2ARevokedDelegationTokenError) return 'revoked';
  return 'failed';
}

function resolveAuthenticatedPeer(params: {
  rawAuthorization: string | null | undefined;
  mtlsPublicKeyPem?: string | null;
  envelope: A2AEnvelope;
  audience: string;
  method?: 'message/send' | 'tasks/send';
  // Test-only clock hook for direct unit tests; HTTP handlers always use wall time.
  now?: Date;
  onPeerResolved?: (peer: SharedTrustedA2AJsonRpcPeer) => void;
}): A2AAuthenticatedPeer {
  const authorization = String(params.rawAuthorization || '').trim();
  if (authorization) {
    const token = extractBearerToken(params.rawAuthorization);
    const peer = resolveTrustedPeerForToken({ token });
    params.onPeerResolved?.(peer);
    verifySignedRequest({
      token,
      envelope: params.envelope,
      method: params.method,
      audience: params.audience,
      now: params.now,
      peer,
    });
    return { peer, authMode: 'signed_bearer' };
  }
  if (params.mtlsPublicKeyPem) {
    const peer = getSharedTrustedA2AJsonRpcPeerBySender(
      params.envelope.sender_agent_id,
    );
    if (!peer) {
      throw new A2AMissingTrustedPeerError(
        'No trusted A2A peer for mTLS sender',
      );
    }
    params.onPeerResolved?.(peer);
    if (!publicKeysMatch(params.mtlsPublicKeyPem, peer.a2a.publicKeyPem)) {
      throw new A2ADelegationTokenError(
        'mTLS certificate public key does not match trusted A2A peer',
      );
    }
    return { peer, authMode: 'peer_public_key' };
  }
  throw new A2ADelegationTokenError(
    'Authorization bearer token or mTLS client certificate is required',
  );
}

function httpEnvelopeErrorStatusCode(error: unknown): number {
  if (error instanceof A2ADelegationTokenError) return 401;
  if (error instanceof A2AEnvelopeDuplicateError) return 200;
  if (error instanceof A2AEnvelopeValidationError) return 400;
  return 500;
}

function isHttpEnvelopeAuthOrValidationError(error: unknown): boolean {
  return (
    error instanceof A2ADelegationTokenError ||
    error instanceof A2AEnvelopeValidationError
  );
}

function httpEnvelopeErrorResponse(error: unknown): Record<string, unknown> {
  if (error instanceof A2ADelegationTokenError) {
    return { error: 'Unauthorized', reason: extractErrorReason(error) };
  }
  if (error instanceof A2AEnvelopeValidationError) {
    return { error: extractErrorReason(error) };
  }
  return { error: 'Internal server error' };
}

function alreadyDeliveredBody(envelope: A2AEnvelope): Record<string, unknown> {
  return {
    delivered: true,
    already_delivered: true,
    message_id: envelope.id,
    thread_id: envelope.thread_id,
    recipient_agent_id: envelope.recipient_agent_id,
  };
}

function duplicateDeliveryBody(
  envelope: A2AEnvelope,
  senderInstanceId: string,
): Record<string, unknown> {
  const stored = getA2AEnvelope(
    envelope.thread_id,
    envelope.id,
    senderInstanceId,
  );
  if (!stored) {
    logger.warn(
      {
        messageId: envelope.id,
        threadId: envelope.thread_id,
        senderInstanceId,
      },
      'A2A duplicate envelope is missing from the store; answering from the request envelope',
    );
  }
  return alreadyDeliveredBody(stored ?? envelope);
}

export async function acceptA2AHttpEnvelopeInboundRequest(params: {
  rawBody: string;
  authorization: string | null | undefined;
  audience: string;
  mtlsPublicKeyPem?: string | null;
  // Test-only clock hook for direct unit tests; HTTP handlers always use wall time.
  now?: Date;
}): Promise<A2AInboundResult> {
  const runId = makeAuditRunId('a2a-http-inbound');
  let envelope: A2AEnvelope | null = null;
  let peer: SharedTrustedA2AJsonRpcPeer | null = null;
  let authMode: A2AInboundAuthMode | null = null;

  try {
    envelope = parseHttpEnvelopePayload(params.rawBody);
    const authenticated = resolveAuthenticatedPeer({
      rawAuthorization: params.authorization,
      mtlsPublicKeyPem: params.mtlsPublicKeyPem,
      envelope,
      audience: params.audience,
      now: params.now,
      onPeerResolved: (resolvedPeer) => {
        peer = resolvedPeer;
      },
    });
    peer = authenticated.peer;
    authMode = authenticated.authMode;
    assertEnvelopeSenderMatchesPeer(envelope, peer);
    const authenticatedPeerInstanceId = peerInstanceId(peer);
    envelope = await decryptA2AEnvelope(envelope, {
      required:
        getRuntimeConfig().deployment.a2a_e2ee_required ||
        getA2ATrustedE2EEPeer(authenticatedPeerInstanceId) !== null,
    });
    assertEnvelopeSenderMatchesPeer(envelope, peer);
    assertCanonicalLocalRecipient(envelope);
  } catch (error) {
    const reason = extractErrorReason(error);
    const isExpectedError = isHttpEnvelopeAuthOrValidationError(error);
    const statusCode = isExpectedError
      ? httpEnvelopeErrorStatusCode(error)
      : 500;
    recordInboundAudit({
      runId,
      peerId: peer?.peerId || null,
      peerInstanceId: peer
        ? peerInstanceId(peer)
        : peerInstanceIdFromEnvelope(envelope),
      authMode,
      method: null,
      agentId: envelope?.recipient_agent_id || null,
      signatureOutcome: signatureOutcomeForError(error),
      intent: envelope?.intent || null,
      downstreamDisposition:
        error instanceof A2ADelegationTokenError
          ? 'rejected'
          : isExpectedError
            ? 'validation_failed'
            : 'error',
      envelope,
      statusCode,
      reason,
    });
    return {
      statusCode,
      body: httpEnvelopeErrorResponse(error),
    };
  }

  const authenticatedPeer = peer;
  const authenticatedPeerInstanceId = peerInstanceId(authenticatedPeer);
  const existing = getA2AEnvelope(
    envelope.thread_id,
    envelope.id,
    authenticatedPeerInstanceId,
  );
  if (existing) {
    recordInboundAudit({
      runId,
      peerId: authenticatedPeer.peerId,
      peerInstanceId: authenticatedPeerInstanceId,
      authMode,
      method: null,
      agentId: envelope.recipient_agent_id,
      signatureOutcome: 'passed',
      intent: envelope.intent,
      downstreamDisposition: 'duplicate',
      envelope,
      statusCode: 200,
      reason: 'already delivered',
    });
    return {
      statusCode: 200,
      body: alreadyDeliveredBody(existing),
    };
  }

  try {
    const confirmation = acceptA2AInboundEnvelope(envelope, {
      source: 'a2a',
      actor: authenticatedPeerInstanceId,
      sessionId: `a2a:inbound:${authenticatedPeer.peerId}`,
      auditRunId: runId,
    });
    const statusCode =
      'statusCode' in confirmation &&
      typeof confirmation.statusCode === 'number'
        ? confirmation.statusCode
        : 202;
    recordInboundAudit({
      runId,
      peerId: authenticatedPeer.peerId,
      peerInstanceId: authenticatedPeerInstanceId,
      authMode,
      method: null,
      agentId: envelope.recipient_agent_id,
      signatureOutcome: 'passed',
      intent: envelope.intent,
      downstreamDisposition: statusCode === 202 ? 'delivered' : 'rejected',
      envelope,
      statusCode,
    });
    return {
      statusCode,
      body: { ...confirmation },
    };
  } catch (error) {
    const isDuplicate = error instanceof A2AEnvelopeDuplicateError;
    const statusCode = isDuplicate ? 200 : httpEnvelopeErrorStatusCode(error);
    const reason = extractErrorReason(error);
    recordInboundAudit({
      runId,
      peerId: authenticatedPeer.peerId,
      peerInstanceId: authenticatedPeerInstanceId,
      authMode,
      method: null,
      agentId: envelope.recipient_agent_id,
      signatureOutcome: 'passed',
      intent: envelope.intent,
      downstreamDisposition: isDuplicate ? 'duplicate' : 'error',
      envelope,
      statusCode,
      reason,
    });
    if (isDuplicate) {
      return {
        statusCode,
        body: duplicateDeliveryBody(envelope, authenticatedPeerInstanceId),
      };
    }
    return {
      statusCode,
      body: httpEnvelopeErrorResponse(error),
    };
  }
}

export async function acceptA2AJsonRpcInboundRequest(params: {
  rawBody: string;
  authorization: string | null | undefined;
  audience: string;
  mtlsPublicKeyPem?: string | null;
  // Test-only clock hook for direct unit tests; HTTP handlers always use wall time.
  now?: Date;
}): Promise<A2AInboundResult> {
  const runId = makeAuditRunId('a2a-inbound');
  let envelope: A2AEnvelope | null = null;
  let peer: SharedTrustedA2AJsonRpcPeer | null = null;
  let method: 'message/send' | 'tasks/send' | null = null;
  let requestId: JsonRpcId = null;
  let authMode: A2AInboundAuthMode | null = null;

  try {
    const parsed = parseJsonRpcPayload(params.rawBody);
    const meta = jsonRpcRequestMeta(parsed);
    method = meta.method;
    requestId = meta.id;
    envelope = decodeA2AJsonRpcRequest(parsed);
    const authenticated = resolveAuthenticatedPeer({
      rawAuthorization: params.authorization,
      mtlsPublicKeyPem: params.mtlsPublicKeyPem,
      envelope,
      audience: params.audience,
      method,
      now: params.now,
      onPeerResolved: (resolvedPeer) => {
        peer = resolvedPeer;
      },
    });
    peer = authenticated.peer;
    authMode = authenticated.authMode;
    const authenticatedPeerInstanceId = peerInstanceId(peer);
    envelope = await decryptA2AEnvelope(envelope, {
      required:
        getRuntimeConfig().deployment.a2a_e2ee_required ||
        getA2ATrustedE2EEPeer(authenticatedPeerInstanceId) !== null,
    });
    assertEnvelopeSenderMatchesPeer(envelope, peer);
    if (!localRecipientResolves(envelope.recipient_agent_id)) {
      throw new A2AEnvelopeValidationError([
        'recipient_agent_id does not resolve to a local agent',
      ]);
    }
  } catch (error) {
    const reason = extractErrorReason(error);
    const statusCode = error instanceof A2ADelegationTokenError ? 401 : 400;
    recordInboundAudit({
      runId,
      peerId: peer?.peerId || null,
      peerInstanceId: peerInstanceIdFromEnvelope(envelope),
      authMode,
      method,
      agentId: envelope?.recipient_agent_id || null,
      signatureOutcome: signatureOutcomeForError(error),
      intent: envelope?.intent || null,
      downstreamDisposition:
        error instanceof A2ADelegationTokenError
          ? 'rejected'
          : 'validation_failed',
      envelope,
      statusCode,
      reason,
    });
    return {
      statusCode,
      body: jsonRpcErrorBody({
        id: requestId,
        code: jsonRpcErrorCode(error),
        message: jsonRpcErrorMessage(error),
        reason,
      }),
    };
  }

  try {
    const confirmation = acceptA2AInboundEnvelope(envelope, {
      source: 'a2a',
      actor: peer.peerId,
      sessionId: `a2a:inbound:${peer.peerId}`,
      auditRunId: runId,
    });
    recordInboundAudit({
      runId,
      peerId: peer.peerId,
      peerInstanceId: peerInstanceIdFromEnvelope(envelope),
      authMode,
      method,
      agentId: envelope.recipient_agent_id,
      signatureOutcome: 'passed',
      intent: envelope.intent,
      downstreamDisposition: 'delivered',
      envelope,
      statusCode: 202,
    });
    return {
      statusCode: 202,
      body: {
        jsonrpc: '2.0',
        result: { ...confirmation },
        id: requestId,
      },
    };
  } catch (error) {
    const isDuplicate = error instanceof A2AEnvelopeDuplicateError;
    const statusCode = isDuplicate ? 200 : 500;
    const reason = extractErrorReason(error);
    recordInboundAudit({
      runId,
      peerId: peer.peerId,
      peerInstanceId: peerInstanceIdFromEnvelope(envelope),
      authMode,
      method,
      agentId: envelope.recipient_agent_id,
      signatureOutcome: 'passed',
      intent: envelope.intent,
      downstreamDisposition: isDuplicate ? 'duplicate' : 'error',
      envelope,
      statusCode,
      reason,
    });
    if (isDuplicate) {
      return {
        statusCode,
        body: {
          jsonrpc: '2.0',
          result: duplicateDeliveryBody(envelope, peerInstanceId(peer)),
          id: requestId,
        },
      };
    }
    return {
      statusCode,
      body: jsonRpcErrorBody({
        id: requestId,
        code: jsonRpcErrorCode(error),
        message: jsonRpcErrorMessage(error),
        reason,
      }),
    };
  }
}

export function resolveA2AAgentCardPeerTrust(params: {
  authorization: string | null | undefined;
  audience: string;
  mtlsPublicKeyPem?: string | null;
  // Test-only clock hook for direct unit tests; HTTP handlers always use wall time.
  now?: Date;
}): A2AAgentCardPeerTrustResult {
  if (String(params.authorization || '').trim()) {
    try {
      const token = extractBearerToken(params.authorization);
      const peer = resolveTrustedPeerForToken({ token });
      verifyA2ADelegationToken({
        token,
        publicKeyPem: peer.a2a.publicKeyPem,
        audience: params.audience,
        requiredScope: A2A_AGENT_CARD_READ_SCOPE,
        now: params.now,
      });
      return { trustLevel: 'trusted', peerId: peer.peerId };
    } catch (error) {
      logger.debug(
        {
          err: error,
          authMode: 'signed_bearer',
          trustLevel: 'public',
        },
        'A2A Agent Card trust degraded to public after bearer auth failure',
      );
      return { trustLevel: 'public' };
    }
  }
  if (params.mtlsPublicKeyPem) {
    const peer = resolveTrustedPeerForMtlsPublicKey(params.mtlsPublicKeyPem);
    if (peer) return { trustLevel: 'trusted', peerId: peer.peerId };
    logger.debug(
      { authMode: 'peer_public_key', trustLevel: 'public' },
      'A2A Agent Card trust degraded to public after unmatched mTLS key',
    );
  }
  return { trustLevel: 'public' };
}

async function handleA2AInbound(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  accept: A2AInboundHandler,
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  try {
    const rawBody = (
      await readRequestBody(req, A2A_INBOUND_MAX_BODY_BYTES)
    ).toString('utf-8');
    const result = await accept({
      rawBody,
      authorization: readHeader(req.headers, 'authorization'),
      audience: resolveInboundAudience(req, url),
      mtlsPublicKeyPem: extractA2AMtlsPublicKeyPem(req),
    });
    sendJson(res, result.statusCode, result.body);
  } catch (error) {
    if (error instanceof GatewayRequestError) {
      sendJson(res, error.statusCode, { error: error.message });
      return;
    }
    sendJson(res, 500, { error: 'Internal server error' });
  }
}

export async function handleA2AJsonRpcInbound(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  await handleA2AInbound(req, res, url, acceptA2AJsonRpcInboundRequest);
}

export async function handleA2AHttpEnvelopeInbound(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  await handleA2AInbound(req, res, url, acceptA2AHttpEnvelopeInboundRequest);
}
