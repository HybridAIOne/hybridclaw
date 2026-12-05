import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { errorMessage } from '@hybridclaw/shared/errors';
import { parseJsonObject } from '@hybridclaw/shared/json';
import {
  detectTwoFactorChallenge as detectSharedTwoFactorChallenge,
  TWO_FACTOR_MODALITIES,
  type TwoFactorDetectionInput,
  type TwoFactorDetectionResult,
  type TwoFactorModality,
} from '@hybridclaw/shared/two-factor-detection';
import { listAgents } from '../agents/agent-registry.js';
import {
  makeAuditRunId,
  type RecordAuditEventInput,
  recordAuditEvent,
} from '../audit/audit-events.js';
import {
  getRuntimeAssetRevisionState,
  listRuntimeAssetRevisionStates,
  syncRuntimeAssetRevisionState,
} from '../config/runtime-config-revisions.js';
import { enqueueProactiveMessage } from '../memory/db.js';
import {
  type EscalationTarget,
  escalationTargetEquals,
  normalizeEscalationTarget,
} from '../types/execution.js';
import { isSupportedProactiveChannelId } from './proactive-delivery.js';

export const INTERACTION_SESSION_DEFAULT_TTL_MS = 30 * 60_000;
export const INTERACTION_SESSION_MIN_TTL_MS = 60_000;
export const INTERACTION_SESSION_MAX_PENDING = 500;
export const INTERACTION_SCREENSHOT_ARTIFACT_MAX_BYTES = 12 * 1024 * 1024;

export const INTERACTION_MODALITIES = TWO_FACTOR_MODALITIES;

export type InteractionModality = TwoFactorModality;

export type OperatorReturnKind =
  | 'code'
  | 'approved'
  | 'scanned'
  | 'declined'
  | 'timeout';

export type OperatorReturn =
  | { kind: 'code'; value: string }
  | { kind: 'approved' }
  | { kind: 'scanned' }
  | { kind: 'declined'; reason?: string }
  | { kind: 'timeout' };

export interface SuspendedFrameSnapshot {
  url: string;
  title?: string | null;
  browserSessionKey?: string | null;
  screenshotRef?: string | null;
}

export interface SuspendedSessionArtifacts {
  screenshotBase64?: string | null;
}

export interface SuspendedSessionContext {
  host?: string | null;
  pageTitle?: string | null;
  url?: string | null;
  screenshotRef?: string | null;
}

export type SuspendedSessionStatus =
  | 'pending'
  | 'resumed'
  | 'declined'
  | 'timed_out'
  | 'expired';

export interface SuspendedSession {
  schemaVersion: 1;
  sessionId: string;
  approvalId: string;
  prompt: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number | null;
  status: SuspendedSessionStatus;
  modality: InteractionModality;
  expectedReturnKinds: OperatorReturnKind[];
  frameSnapshot: SuspendedFrameSnapshot;
  context: SuspendedSessionContext;
  agentId?: string | null;
  skillId?: string | null;
  escalationTarget?: EscalationTarget;
  response?: StoredOperatorReturn | null;
}

export type StoredOperatorReturn =
  | { kind: 'code'; valueRedacted: true }
  | { kind: 'approved' }
  | { kind: 'scanned' }
  | { kind: 'declined'; reason?: string }
  | { kind: 'timeout' };

export interface CreateSuspendedSessionInput {
  sessionId?: string;
  approvalId?: string;
  prompt: string;
  userId: string;
  modality: InteractionModality;
  frameSnapshot: SuspendedFrameSnapshot;
  context?: SuspendedSessionContext;
  agentId?: string | null;
  skillId?: string | null;
  escalationTarget?: EscalationTarget;
  expectedReturnKinds?: OperatorReturnKind[];
  expiresAt?: number | null;
  ttlMs?: number | null;
  artifacts?: SuspendedSessionArtifacts | null;
}

export type { TwoFactorDetectionInput, TwoFactorDetectionResult };

export interface InteractionRoutingPlan {
  modality: InteractionModality;
  target?: EscalationTarget;
  preferredChannels: string[];
  fallbackChannels: string[];
}

export interface ResumeWithTextResult {
  session: SuspendedSession;
  response: OperatorReturn;
}

export function parseOperatorReturnText(
  text: string,
  expectedReturnKinds: OperatorReturnKind[] = [
    'code',
    'approved',
    'scanned',
    'declined',
    'timeout',
  ],
): OperatorReturn | null {
  const normalized = text.trim();
  if (!normalized) return null;
  const expected = new Set(expectedReturnKinds);
  const lower = normalized.toLowerCase();

  if (
    expected.has('declined') &&
    /^(decline|declined|deny|denied|no|cancel|stop)\b/.test(lower)
  ) {
    const reason = normalized.replace(/^[^:\s]+:?\s*/i, '').trim();
    return reason && reason !== normalized
      ? { kind: 'declined', reason }
      : { kind: 'declined' };
  }
  if (expected.has('timeout') && /^(timeout|timed out|expired)\b/.test(lower)) {
    return { kind: 'timeout' };
  }
  if (
    expected.has('approved') &&
    /^(approve|approved|yes|ok|confirm|confirmed)\b/.test(lower)
  ) {
    return { kind: 'approved' };
  }
  if (
    expected.has('scanned') &&
    /^(scan|scanned|qr scanned|done)\b/.test(lower)
  ) {
    return { kind: 'scanned' };
  }
  if (expected.has('code')) {
    const digits = normalized.replace(/[\s-]/g, '');
    if (/^\d{4,12}$/.test(digits)) {
      return { kind: 'code', value: digits };
    }
  }
  return null;
}

const SUSPENDED_SESSION_ASSET_PREFIX = 'interactive-escalation/session/';
const OPERATOR_RETURN_TTL_MS = 30 * 60_000;
const OPERATOR_RETURN_MAX_PENDING = 500;
const operatorReturnBySession = new Map<
  string,
  { response: OperatorReturn; expiresAt: number }
>();
const PREFERRED_CHANNELS_BY_MODALITY: Record<InteractionModality, string[]> = {
  totp: ['mobile_admin', 'sms'],
  push: ['push', 'mobile_admin'],
  qr: ['mobile_admin', 'push'],
  sms: ['sms', 'mobile_admin'],
  recovery_code: ['mobile_admin', 'sms'],
};

function suspendedSessionAssetPath(sessionId: string): string {
  const normalized = encodeURIComponent(sessionId.trim());
  return `${SUSPENDED_SESSION_ASSET_PREFIX}${normalized || 'session'}.json`;
}

function suspendedSessionArtifactPath(
  sessionId: string,
  name: 'screenshot.png.base64',
): string {
  const normalized = encodeURIComponent(sessionId.trim());
  return `${SUSPENDED_SESSION_ASSET_PREFIX}${normalized || 'session'}/${name}`;
}

function isInteractionModality(value: unknown): value is InteractionModality {
  return (
    typeof value === 'string' &&
    INTERACTION_MODALITIES.includes(value as InteractionModality)
  );
}

function isOperatorReturnKind(value: unknown): value is OperatorReturnKind {
  return (
    value === 'code' ||
    value === 'approved' ||
    value === 'scanned' ||
    value === 'declined' ||
    value === 'timeout'
  );
}

function normalizeExpectedReturnKinds(
  modality: InteractionModality,
  kinds?: OperatorReturnKind[],
): OperatorReturnKind[] {
  if (kinds?.length) {
    return [...new Set(kinds.filter(isOperatorReturnKind))];
  }
  if (modality === 'push') return ['approved', 'declined', 'timeout'];
  if (modality === 'qr') return ['scanned', 'declined', 'timeout'];
  return ['code', 'declined', 'timeout'];
}

function normalizeSuspendedSession(value: unknown): SuspendedSession | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const sessionId =
    typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  const approvalId =
    typeof raw.approvalId === 'string' ? raw.approvalId.trim() : '';
  const prompt = typeof raw.prompt === 'string' ? raw.prompt : '';
  const userId = typeof raw.userId === 'string' ? raw.userId.trim() : '';
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : NaN;
  const expiresAt = typeof raw.expiresAt === 'number' ? raw.expiresAt : NaN;
  const modality = isInteractionModality(raw.modality) ? raw.modality : null;
  const frameSnapshot =
    raw.frameSnapshot &&
    typeof raw.frameSnapshot === 'object' &&
    !Array.isArray(raw.frameSnapshot)
      ? (raw.frameSnapshot as Record<string, unknown>)
      : null;
  const frameUrl =
    typeof frameSnapshot?.url === 'string' ? frameSnapshot.url.trim() : '';

  if (
    !sessionId ||
    !approvalId ||
    !prompt ||
    !userId ||
    !Number.isFinite(createdAt) ||
    !Number.isFinite(expiresAt) ||
    !modality ||
    !frameUrl
  ) {
    return null;
  }

  const expectedReturnKinds = Array.isArray(raw.expectedReturnKinds)
    ? raw.expectedReturnKinds.filter(isOperatorReturnKind)
    : normalizeExpectedReturnKinds(modality);
  const status =
    raw.status === 'resumed' ||
    raw.status === 'declined' ||
    raw.status === 'timed_out' ||
    raw.status === 'expired'
      ? raw.status
      : 'pending';
  const context =
    raw.context &&
    typeof raw.context === 'object' &&
    !Array.isArray(raw.context)
      ? (raw.context as SuspendedSessionContext)
      : {};

  return {
    schemaVersion: 1,
    sessionId,
    approvalId,
    prompt,
    userId,
    createdAt,
    expiresAt,
    resolvedAt:
      typeof raw.resolvedAt === 'number' && Number.isFinite(raw.resolvedAt)
        ? raw.resolvedAt
        : null,
    status,
    modality,
    expectedReturnKinds,
    frameSnapshot: {
      url: frameUrl,
      title:
        typeof frameSnapshot?.title === 'string' ? frameSnapshot.title : null,
      browserSessionKey:
        typeof frameSnapshot?.browserSessionKey === 'string'
          ? frameSnapshot.browserSessionKey
          : null,
      screenshotRef:
        typeof frameSnapshot?.screenshotRef === 'string'
          ? frameSnapshot.screenshotRef
          : null,
    },
    context,
    agentId: typeof raw.agentId === 'string' ? raw.agentId : null,
    skillId: typeof raw.skillId === 'string' ? raw.skillId : null,
    escalationTarget: normalizeEscalationTarget(raw.escalationTarget),
    response:
      raw.response && typeof raw.response === 'object'
        ? (raw.response as StoredOperatorReturn)
        : null,
  };
}

function persistSuspendedSession(session: SuspendedSession): void {
  syncRuntimeAssetRevisionState(
    'suspended_session',
    suspendedSessionAssetPath(session.sessionId),
    {
      route: 'interactive-escalation.session',
      source: 'gateway',
    },
    {
      exists: true,
      content: JSON.stringify(session),
    },
  );
}

function persistSuspendedSessionArtifacts(
  sessionId: string,
  artifacts?: SuspendedSessionArtifacts | null,
): Partial<SuspendedFrameSnapshot> {
  const refs: Partial<SuspendedFrameSnapshot> = {};
  const screenshotBase64 = normalizeScreenshotArtifact(
    artifacts?.screenshotBase64,
  );
  if (screenshotBase64) {
    const assetPath = suspendedSessionArtifactPath(
      sessionId,
      'screenshot.png.base64',
    );
    syncRuntimeAssetRevisionState(
      'suspended_session',
      assetPath,
      {
        route: 'interactive-escalation.screenshot',
        source: 'gateway',
      },
      {
        exists: true,
        content: screenshotBase64,
      },
    );
    refs.screenshotRef = `f4://${assetPath}`;
  }

  return refs;
}

function assertArtifactSize(
  value: string,
  maxBytes: number,
  label: string,
): void {
  const size = Buffer.byteLength(value, 'utf-8');
  if (size > maxBytes) {
    throw new Error(
      `${label} artifact exceeds ${maxBytes} bytes (${size} bytes).`,
    );
  }
}

function normalizeScreenshotArtifact(value: unknown): string {
  const screenshotBase64 = String(value || '').trim();
  if (!screenshotBase64) return '';
  assertArtifactSize(
    screenshotBase64,
    INTERACTION_SCREENSHOT_ARTIFACT_MAX_BYTES,
    'screenshot',
  );
  const validationSample =
    screenshotBase64.length > 8192
      ? `${screenshotBase64.slice(0, 4096)}${screenshotBase64.slice(-4096)}`
      : screenshotBase64;
  if (
    screenshotBase64.length % 4 !== 0 ||
    /[^A-Za-z0-9+/=]/.test(validationSample)
  ) {
    throw new Error('screenshot artifact must be valid base64.');
  }
  return screenshotBase64;
}

function storedOperatorReturn(response: OperatorReturn): StoredOperatorReturn {
  if (response.kind === 'code') return { kind: 'code', valueRedacted: true };
  if (response.kind === 'declined') {
    const reason = String(response.reason || '').trim();
    return reason
      ? { kind: 'declined', reason: reason.slice(0, 500) }
      : { kind: 'declined' };
  }
  return response;
}

function cleanupOperatorReturns(now = Date.now()): void {
  for (const [sessionId, entry] of operatorReturnBySession) {
    if (entry.expiresAt <= now) {
      operatorReturnBySession.delete(sessionId);
    }
  }
}

function storeOperatorReturn(
  sessionId: string,
  response: OperatorReturn,
  now = Date.now(),
): void {
  cleanupOperatorReturns(now);
  if (
    operatorReturnBySession.size >= OPERATOR_RETURN_MAX_PENDING &&
    !operatorReturnBySession.has(sessionId)
  ) {
    const oldestSessionId = operatorReturnBySession.keys().next().value;
    if (oldestSessionId) {
      operatorReturnBySession.delete(oldestSessionId);
    }
  }
  operatorReturnBySession.set(sessionId, {
    response,
    expiresAt: now + OPERATOR_RETURN_TTL_MS,
  });
}

function statusForResponse(response: OperatorReturn): SuspendedSessionStatus {
  if (response.kind === 'declined') return 'declined';
  if (response.kind === 'timeout') return 'timed_out';
  return 'resumed';
}

/**
 * A suspended session holds one pending operator prompt at a time. A second
 * prompt for the same session is refused rather than written over the first:
 * an operator answering the first would otherwise resolve the second (a code
 * typed for a browser TOTP handover approving an A2A retry, say).
 */
export class SuspendedSessionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SuspendedSessionConflictError';
  }
}

function assertSuspendedSessionCapacity(): void {
  const pendingCount = listSuspendedSessions().length;
  if (pendingCount >= INTERACTION_SESSION_MAX_PENDING) {
    throw new Error(
      `Too many pending suspended sessions (${pendingCount}); refusing to create another interactive escalation.`,
    );
  }
}

function timeoutEscalationMessage(session: SuspendedSession): string {
  const host =
    session.context.host || session.context.url || 'the current page';
  return [
    `Timeout escalation: ${session.modality} handover for ${host} did not receive an operator response.`,
    session.prompt,
    `Session: ${session.sessionId}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function resolveTimeoutEscalationTarget(
  session: SuspendedSession,
): EscalationTarget | null {
  const agentId = String(session.agentId || '').trim();
  if (!agentId) return null;
  try {
    const agents = listAgents();
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    const agent = byId.get(agentId);
    const managerId = String(agent?.reportsTo || '').trim();
    const managerTarget = managerId
      ? normalizeEscalationTarget(byId.get(managerId)?.escalationTarget)
      : null;
    if (
      managerTarget &&
      !escalationTargetEquals(managerTarget, session.escalationTarget)
    ) {
      return managerTarget;
    }
  } catch {
    return null;
  }
  return null;
}

function queueTimeoutEscalation(session: SuspendedSession): {
  result: 'not_configured' | 'blocked' | 'queued' | 'failed';
  target?: EscalationTarget;
  reason?: string;
  queued?: number;
  dropped?: number;
} {
  const target = resolveTimeoutEscalationTarget(session);
  if (!target) return { result: 'not_configured' };
  if (!isSupportedProactiveChannelId(target.channel)) {
    return {
      result: 'blocked',
      target,
      reason: 'unsupported_proactive_target',
    };
  }
  try {
    const queued = enqueueProactiveMessage(
      target.channel,
      timeoutEscalationMessage(session),
      'interactive-escalation:timeout',
      100,
    );
    return { result: 'queued', target, ...queued };
  } catch (error) {
    return {
      result: 'failed',
      target,
      reason: errorMessage(error),
    };
  }
}

function expireSuspendedSession(session: SuspendedSession, now: number): void {
  session.status = 'expired';
  session.resolvedAt = now;
  session.response = { kind: 'timeout' };
  persistSuspendedSession(session);
  const timeoutEscalation = queueTimeoutEscalation(session);
  recordAuditEvent({
    sessionId: session.sessionId,
    runId: makeAuditRunId('interaction-timeout'),
    event: {
      type: 'escalation.timeout',
      approvalId: session.approvalId,
      agentId: session.agentId || null,
      skillId: session.skillId || null,
      modality: session.modality,
      context: session.context,
      escalationTarget: session.escalationTarget || null,
      timeoutEscalation,
    },
  });
}

export function getSuspendedSession(
  sessionId: string,
): SuspendedSession | null {
  return loadSuspendedSession(sessionId, { failOnMalformed: false });
}

function loadSuspendedSession(
  sessionId: string,
  options: { failOnMalformed: boolean },
): SuspendedSession | null {
  const state = getRuntimeAssetRevisionState(
    'suspended_session',
    suspendedSessionAssetPath(sessionId),
  );
  if (!state) return null;
  const session = normalizeSuspendedSession(parseJsonObject(state.content));
  if (!session && options.failOnMalformed) {
    throw new Error(`Suspended session is malformed: ${sessionId}`);
  }
  return session;
}

export function listSuspendedSessions(options?: {
  includeResolved?: boolean;
}): SuspendedSession[] {
  const now = Date.now();
  const sessions = listRuntimeAssetRevisionStates('suspended_session')
    .filter((state) =>
      state.assetPath.startsWith(SUSPENDED_SESSION_ASSET_PREFIX),
    )
    .map((state) => normalizeSuspendedSession(parseJsonObject(state.content)))
    .filter((session): session is SuspendedSession => Boolean(session));

  for (const session of sessions) {
    if (session.status === 'pending' && session.expiresAt <= now) {
      expireSuspendedSession(session, now);
    }
  }

  return sessions
    .filter(
      (session) => options?.includeResolved || session.status === 'pending',
    )
    .sort((left, right) => right.createdAt - left.createdAt);
}

export function createSuspendedSession(
  input: CreateSuspendedSessionInput,
): SuspendedSession {
  const createdAt = Date.now();
  const sessionId = input.sessionId?.trim() || randomUUID();
  const approvalId = input.approvalId?.trim() || randomUUID();
  const existing = loadPendingSuspendedSession(sessionId, createdAt);
  if (existing) {
    // The same prompt raised again (a retried delivery) is the one on file.
    if (existing.approvalId === approvalId) return existing;
    throw new SuspendedSessionConflictError(
      `Suspended session ${sessionId} already has a pending interaction (${existing.approvalId}); resolve it or let it expire first.`,
    );
  }
  assertSuspendedSessionCapacity();
  // An answer left from this session's previous prompt is not this one's.
  operatorReturnBySession.delete(sessionId);
  const artifactRefs = persistSuspendedSessionArtifacts(
    sessionId,
    input.artifacts,
  );
  const frameSnapshot = {
    ...input.frameSnapshot,
    ...artifactRefs,
  };
  const context = { ...(input.context || {}) };
  if (artifactRefs.screenshotRef) {
    context.screenshotRef = artifactRefs.screenshotRef;
  }
  const expiresAt =
    typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt)
      ? Math.max(createdAt + INTERACTION_SESSION_MIN_TTL_MS, input.expiresAt)
      : createdAt +
        Math.max(
          INTERACTION_SESSION_MIN_TTL_MS,
          input.ttlMs || INTERACTION_SESSION_DEFAULT_TTL_MS,
        );
  const session: SuspendedSession = {
    schemaVersion: 1,
    sessionId,
    approvalId,
    prompt: input.prompt,
    userId: input.userId,
    createdAt,
    expiresAt,
    resolvedAt: null,
    status: 'pending',
    modality: input.modality,
    expectedReturnKinds: normalizeExpectedReturnKinds(
      input.modality,
      input.expectedReturnKinds,
    ),
    frameSnapshot,
    context,
    agentId: input.agentId || null,
    skillId: input.skillId || null,
    ...(input.escalationTarget
      ? { escalationTarget: input.escalationTarget }
      : {}),
    response: null,
  };
  persistSuspendedSession(session);
  return session;
}

/**
 * For a caller that raises a prompt on a chat's session as a side effect of
 * its own work (an A2A delivery failure): when the chat already waits on
 * another prompt, the refusal is audited and null comes back instead of the
 * caller's work failing.
 */
export function createSuspendedSessionIfFree(
  input: CreateSuspendedSessionInput,
): SuspendedSession | null {
  try {
    return createSuspendedSession(input);
  } catch (error) {
    if (!(error instanceof SuspendedSessionConflictError)) throw error;
    recordAuditEvent({
      sessionId: input.sessionId?.trim() || 'interactive-escalation',
      runId: makeAuditRunId('interaction-refused'),
      event: {
        type: 'escalation.interaction_refused',
        approvalId: input.approvalId || null,
        skillId: input.skillId || null,
        reason: error.message,
      },
    });
    return null;
  }
}

/** The session's pending record, expiring it first if its time is up. */
function loadPendingSuspendedSession(
  sessionId: string,
  now: number,
): SuspendedSession | null {
  const session = getSuspendedSession(sessionId);
  if (session?.status !== 'pending') return null;
  if (session.expiresAt <= now) {
    expireSuspendedSession(session, now);
    return null;
  }
  return session;
}

/**
 * Answer one prompt. `approvalId` names the prompt the operator saw, so an
 * answer never resolves a different prompt that later took the session's slot.
 */
export function resumeWith(
  sessionId: string,
  approvalId: string,
  response: OperatorReturn,
): SuspendedSession {
  const session = loadSuspendedSession(sessionId, { failOnMalformed: true });
  if (!session) {
    throw new Error(`Suspended session not found: ${sessionId}`);
  }
  if (session.approvalId !== approvalId.trim()) {
    throw new SuspendedSessionConflictError(
      `Suspended session ${sessionId} is waiting on a different interaction than ${approvalId || 'the one answered'}.`,
    );
  }
  if (session.status !== 'pending') {
    throw new Error(`Suspended session is already ${session.status}.`);
  }
  const now = Date.now();
  if (session.expiresAt <= now) {
    expireSuspendedSession(session, now);
    throw new Error('Suspended session has expired.');
  }
  if (!session.expectedReturnKinds.includes(response.kind)) {
    throw new Error(
      `Suspended session ${sessionId} does not accept ${response.kind} responses.`,
    );
  }

  session.status = statusForResponse(response);
  session.resolvedAt = now;
  session.response = storedOperatorReturn(response);
  storeOperatorReturn(session.sessionId, response, now);
  persistSuspendedSession(session);
  recordAuditEvent({
    sessionId: session.sessionId,
    runId: makeAuditRunId('interaction-response'),
    event: {
      type: 'escalation.interaction_response',
      approvalId: session.approvalId,
      responseKind: response.kind,
      status: session.status,
      codeRedacted: response.kind === 'code',
    },
  });
  return session;
}

export function consumeOperatorReturn(
  sessionId: string,
): OperatorReturn | null {
  const normalized = sessionId.trim();
  if (!normalized) return null;
  cleanupOperatorReturns();
  const entry = operatorReturnBySession.get(normalized) || null;
  if (entry) {
    operatorReturnBySession.delete(normalized);
  }
  return entry?.response || null;
}

export function peekOperatorReturn(sessionId: string): OperatorReturn | null {
  const normalized = sessionId.trim();
  if (!normalized) return null;
  cleanupOperatorReturns();
  return operatorReturnBySession.get(normalized)?.response || null;
}

export function clearOperatorReturn(sessionId: string): void {
  const normalized = sessionId.trim();
  if (!normalized) return;
  operatorReturnBySession.delete(normalized);
}

export function resumeWithText(
  sessionId: string,
  approvalId: string,
  text: string,
): ResumeWithTextResult {
  const session = loadSuspendedSession(sessionId, { failOnMalformed: true });
  if (!session) {
    throw new Error(`Suspended session not found: ${sessionId}`);
  }
  const response = parseOperatorReturnText(text, session.expectedReturnKinds);
  if (!response) {
    throw new Error(
      `Could not parse operator response for suspended session ${sessionId}.`,
    );
  }
  return {
    response,
    session: resumeWith(sessionId, approvalId, response),
  };
}

export function findPendingSuspendedSessionForOperator(params: {
  userId?: string | null;
  modality?: InteractionModality | null;
}): SuspendedSession | null {
  const normalizedUserId = String(params.userId || '').trim();
  const sessions = listSuspendedSessions();
  return (
    sessions.find((session) => {
      if (params.modality && session.modality !== params.modality) {
        return false;
      }
      if (!normalizedUserId) return true;
      return (
        session.userId === normalizedUserId ||
        session.escalationTarget?.recipient === normalizedUserId
      );
    }) || null
  );
}

export function detectTwoFactorChallenge(
  input: TwoFactorDetectionInput,
): TwoFactorDetectionResult {
  return detectSharedTwoFactorChallenge(input);
}

export function resolveInteractionRouting(
  modality: InteractionModality,
  target?: EscalationTarget,
): InteractionRoutingPlan {
  const preferredChannels = PREFERRED_CHANNELS_BY_MODALITY[modality];
  const fallbackChannels = [
    ...preferredChannels,
    ...['sms', 'email'].filter(
      (channel) => !preferredChannels.includes(channel),
    ),
  ];
  return {
    modality,
    ...(target ? { target } : {}),
    preferredChannels,
    fallbackChannels,
  };
}

export function formatInteractionRequest(session: SuspendedSession): string {
  const host =
    session.context.host || session.context.url || 'the current page';
  const expected = session.expectedReturnKinds.join(' / ');
  return [
    `Interaction needed: ${session.modality} for ${host}.`,
    session.prompt,
    `Session: ${session.sessionId}`,
    `Reply with: ${expected}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function emitInteractionNeededEvent(input: {
  session: SuspendedSession;
  runId?: string;
  parentRunId?: string;
  recordAudit?: (event: RecordAuditEventInput) => void;
}): void {
  const record = input.recordAudit || recordAuditEvent;
  const runId = input.runId || makeAuditRunId('interaction');
  record({
    sessionId: input.session.sessionId,
    runId,
    ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
    event: {
      type: 'browser.escalation_2fa',
      approvalId: input.session.approvalId,
      agentId: input.session.agentId || null,
      skillId: input.session.skillId || null,
      modality: input.session.modality,
      context: input.session.context,
      frameSnapshot: input.session.frameSnapshot,
      routing: resolveInteractionRouting(
        input.session.modality,
        input.session.escalationTarget,
      ),
    },
  });
  record({
    sessionId: input.session.sessionId,
    runId,
    ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
    event: {
      type: 'escalation.interaction_needed',
      approvalId: input.session.approvalId,
      agentId: input.session.agentId || null,
      skillId: input.session.skillId || null,
      modality: input.session.modality,
      expectedReturnKinds: input.session.expectedReturnKinds,
      context: input.session.context,
      frameSnapshot: input.session.frameSnapshot,
      urgency: 'interactive',
      routing: resolveInteractionRouting(
        input.session.modality,
        input.session.escalationTarget,
      ),
    },
  });
}
