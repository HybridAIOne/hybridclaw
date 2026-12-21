/**
 * Gateway turns hold each resolved session queue through persisted replies and routing evidence.
 * Memory activity reflects actual recall or an included summary; eligibility,
 * session scope, and confidence policy belong to the memory service.
 * The unified policy owns tier selection and privacy eligibility for model calls.
 * Shadow work runs beside execution and settles before final usage accounting.
 * Transports own authorization; transcript evidence never authorizes execution.
 */

import path from 'node:path';
import { errorMessage } from '@hybridclaw/shared/errors';
import { parseJsonObject } from '@hybridclaw/shared/json';
import { readString } from '@hybridclaw/shared/primitive-values';
import { estimateMessageTokens } from '@hybridclaw/shared/token-estimate';
import { createA2AEnvelope } from '../a2a/envelope.js';
import {
  isA2ALocalModeEnabled,
  isA2ALocalModeExternalChannelSource,
} from '../a2a/local-mode.js';
import { sendMessage as sendA2AMessage } from '../a2a/runtime.js';
import { runAgent } from '../agent/agent.js';
import {
  buildConversationContext,
  feedEditionInput,
} from '../agent/conversation.js';
import { resolveExecutorMode } from '../agent/executor.js';
import type { MiddlewareEvent } from '../agent/middleware.js';
import type { PromptMode } from '../agent/prompt-hooks.js';
import {
  type PromptPartName,
  parsePromptPartList,
} from '../agent/prompt-parts.js';
import {
  formatSideEffectNotice,
  processSideEffects,
} from '../agent/side-effects.js';
import { isSilentReply } from '../agent/silent-reply.js';
import {
  resolveAgentConfig,
  resolveAgentEscalationTarget,
  resolveAgentForRequest,
  resolveAgentModel,
} from '../agents/agent-registry.js';
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import {
  emitToolExecutionAuditEvents,
  makeAuditRunId,
  recordAuditEvent,
  turnToolSummary,
} from '../audit/audit-events.js';
import { resolveChannelTargetKind } from '../channels/channel-descriptors.js';
import {
  getChannel,
  getChannelByContextId,
} from '../channels/channel-registry.js';
import {
  FULLAUTO_NEVER_APPROVE_TOOLS,
  HYBRIDAI_MODEL,
  HYBRIDAI_ONBOARDING_MODEL,
  PROACTIVE_DELEGATION_MAX_DEPTH,
  PROACTIVE_DELEGATION_MAX_PER_TURN,
} from '../config/config.js';
import { getRuntimeConfig } from '../config/runtime-config.js';
import { preprocessContextReferences } from '../context-references/index.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import {
  clearScheduledGoalContinuation,
  isGoalContinuationSource,
  maybeContinueGoalAfterTurn,
  pauseActiveGoalForSession,
} from '../goals/goal-runtime.js';
import { agentWorkspaceDir } from '../infra/ipc.js';
import { SteerInbox } from '../infra/steer-inbox.js';
import { logger } from '../logger.js';
import { buildMcpAppPromptContext } from '../mcp/app-context.js';
import { prependAudioTranscriptionsToUserContent } from '../media/audio-transcription.js';
import {
  buildEarlierAttachmentsPrompt,
  collectEarlierAttachments,
} from '../media/earlier-attachments.js';
import { extractMemoryCitations } from '../memory/citation-extractor.js';
import {
  createFreshSessionInstance,
  logAudit,
  resolveTurnSessionId,
  storeSemanticMemory,
  updateSessionRag,
} from '../memory/db.js';
import {
  type BuildMemoryPromptResult,
  memoryService,
} from '../memory/memory-service.js';
import {
  formatMemoryAccessActivityPreview,
  MEMORY_RECALL_ACTIVITY_TOOL_NAME,
} from '../memory/recall-presentation.js';
import {
  captureActiveContext,
  recordCompletedSpan,
  withSpan,
} from '../observability/otel.js';
import { captureSentryException } from '../observability/sentry.js';
import { loadPolicyFullAutoNeverApprove } from '../policy/remote-policy-authority.js';
import { resolveModelProvider } from '../providers/factory.js';
import { getModelCatalogMetadata } from '../providers/model-catalog.js';
import {
  collectModelLookupCandidates,
  matchesModelFamily,
} from '../providers/model-lookup.js';
import { isGpt5ModelId } from '../providers/model-metadata.js';
import {
  modelRoutingZoneAllows,
  type ResolvedLadder,
  resolveLadder,
} from '../providers/model-routing.js';
import { recordWorkerRoutingLatency } from '../routing/latency.js';
import { selectRoutingPolicy } from '../routing/policy.js';
import { outOfCredit, outOfCreditReply } from '../scheduler/out-of-credit.js';
import { getLinkedConnectorDirectory } from '../scopes/scope-connectors.js';
import {
  isScopeRunError,
  resolveScopeRun,
  scopeRunAgentParams,
} from '../scopes/scope-run.js';
import {
  buildSessionContext,
  chatTypeFromSessionKey,
} from '../session/session-context.js';
import { startSessionTitle } from '../session/session-title.js';
import { buildEligibleSkillCatalog } from '../skills/skill-catalog.js';
import {
  expandResolvedSkillInvocation,
  promoteWorkspaceSkills,
  resolveObservedSkillName,
} from '../skills/skills.js';
import {
  deriveSkillExecutionOutcome,
  recordSkillExecution,
} from '../skills/skills-observation.js';
import type { ContainerOutput } from '../types/container.js';
import {
  type ArtifactMetadata,
  normalizeEscalationTarget,
  type PendingApproval,
  type ToolExecution,
  type ToolProgressEvent,
} from '../types/execution.js';
import type { MemoryAccess } from '../types/memory.js';
import type { CanonicalSessionContext } from '../types/session.js';
import { buildMediaGenerationUsageEvents } from '../usage/media-generation-usage.js';
import {
  explicitUsageCostSource,
  extractExplicitUsageCostUsd,
  resolveUsageCostUsdAfterMetadataRefresh,
} from '../usage/model-cost.js';
import {
  finishRoutingTraceAttempt,
  recordRoutingEvaluation,
  setRoutingTraceMode,
  startRoutingTraceAttempt,
} from '../usage/routing-trace.js';
import { takeTaskCostEstimate } from '../usage/task-cost.js';
import {
  enqueueTokenUsage,
  readCacheTokenUsage,
} from '../usage/token-usage-buffer.js';
import { recordWorkerAuxiliaryUsage } from '../usage/worker-model-usage.js';
import {
  ensureBootstrapFiles,
  readUserTimezone,
  resolveStartupBootstrapFile,
} from '../workspace.js';
import {
  getActiveThreadAgentId,
  resolveAgentAddressing,
  setActiveThreadAgentId,
} from './agent-addressing.js';
import { enforceAgentBudgetHardStop } from './agent-budget-hard-stop.js';
import {
  ASK_QUESTIONS_TOOL,
  DRAFT_TRANSFER_TOOL,
  SHOW_DASHBOARD_TOOL,
  SHOW_WIDGET_TOOL,
} from './app-widgets.js';
import { coordinateGatewayApproval } from './approval-coordination.js';
import { resolveSessionApprovalMode } from './approval-mode.js';
import { approvalReplyContext, recordApprovalReply } from './chat-approval.js';
import { rememberChatApprovalDecision } from './chat-approval-review.js';
import { prepareChatApps } from './chat-apps.js';
import { normalizeSilentMessageSendReply } from './chat-result.js';
import { withChatRoutingTrace } from './chat-routing-trace.js';
import {
  rememberConnectorApproval,
  resolveConnectorApprovalReply,
} from './connector-approval-reply.js';
import {
  extractDelegationDepth,
  normalizeDelegationEffect,
} from './delegation-plan.js';
import { DELEGATION_RESULTS_SOURCE } from './delegation-results-message.js';
import {
  beginDeviceDataTurn,
  blockDeviceDataToolUnlessShared,
} from './device-data.js';
import { emitDiagramRuntimeEventsForToolExecutions } from './diagram-runtime-events.js';
import {
  replyWithEmailDraft,
  storeEmailDraft,
  turnEmailDraft,
} from './email-draft.js';
import { resolveFlavourRoute } from './flavour-routing.js';
import {
  clearScheduledFullAutoContinuation,
  isFullAutoEnabled,
  maybeScheduleFullAutoAfterSuccess,
  noteFullAutoSupervisedIntervention,
  preemptRunningFullAutoTurn,
  resolveSessionRalphIterations,
  syncFullAutoRuntimeContext,
} from './fullauto-runtime.js';
import { buildFullAutoOperatingContract } from './fullauto-workspace.js';
import { enqueueDelegationBatchFromSideEffects } from './gateway-delegation.js';
import {
  GATEWAY_SYSTEM_PROMPT_MODE_ENV,
  GATEWAY_SYSTEM_PROMPT_PARTS_ENV,
  GATEWAY_TOOLS_MODE_ENV,
} from './gateway-lifecycle.js';
import { tryEnsurePluginManagerInitializedForGateway } from './gateway-plugin-runtime.js';
import { registerActiveGatewayRequest } from './gateway-request-runtime.js';
import {
  buildMediaPromptContext,
  buildStoredTurnMessages,
  buildStoredUserTurnContent,
  buildTokenUsageAuditPayload,
  type ErrorTurnToolRecord,
  errorTurnToolsFromExecutions,
  formatCanonicalContextPrompt,
  formatPluginPromptContext,
  getGatewayAssistantPresentationForMessageAgent,
  isGatewayRequestLoggingEnabled,
  maybeRecordGatewayRequestLog,
  normalizeMediaContextItems,
  prepareSessionAutoReset,
  readDynamicContextMessage,
  readSystemPromptMessage,
  recordErrorTurn,
  recordSuccessfulTurn,
  resolveCanonicalContextScope,
  resolveChannelType,
  resolveOnboardingTurnModel,
  resolveSessionAutoResetPolicy,
  resolveTurnBrowserProvider,
  shouldForceNewTuiSession,
  trackObservedToolCall,
} from './gateway-service.js';
import type { GatewayChatRequest, GatewayChatResult } from './gateway-types.js';
import { firstNumber } from './gateway-utils.js';
import {
  type BootstrapHatchingTurnResult,
  recordBootstrapHatchingTerminalAudit,
  recordBootstrapHatchingTurnResult,
  recordBootstrapOnboardingAbort,
  recordBootstrapOnboardingAssistantMessage,
  recordBootstrapOnboardingStart,
  recordBootstrapOnboardingUserReply,
} from './hatching-completion.js';
import { isGatewayShuttingDown, trackInFlightTurn } from './in-flight-turns.js';
import { dropInterruptedDelegations } from './interrupted-delegations.js';
import {
  executeModelRouting,
  type ModelRoutingAttempt,
} from './model-routing-execution.js';
import {
  consumeStickyModelRoutingTier,
  peekStickyModelRoutingTier,
  setStickyModelRoutingTier,
} from './model-routing-state.js';
import { isSupportedProactiveChannelId } from './proactive-delivery.js';
import { forwardGatewayMessageToProxyAgent } from './proxy-agent.js';
import { ReplyFetchGuard } from './reply-fetch-guard.js';
import { recoverGeneratedMediaArtifactsFromResultText } from './result-text-artifacts.js';
import { withScheduledApprovalAnswers } from './scheduled-approval-answer.js';
import { listManageableScheduledTasks } from './scheduled-task-access.js';
import {
  detectCliSecretSetCommand,
  renderCliSecretSetCommandWarning,
} from './secret-command-guard.js';
import {
  type BindSessionQueue,
  gatewaySessionQueue,
} from './session-worker-release.js';
import {
  normalizeSessionShowMode,
  sessionShowModeShowsThinking,
  sessionShowModeShowsTools,
} from './show-mode.js';
import {
  beginTurnCheckpoint,
  recoverTurnCheckpoint,
} from './turn-checkpoint.js';
import { turnReceiptFromExecutions } from './turn-receipt.js';
import { TurnTailTimer } from './turn-tail-timing.js';
import { classifyRouting } from './unified-routing.js';
import { userTurnSource } from './user-turn-source.js';

// 500 rows (owner call, 2026-09-21): a safety cap for sessions whose memory
// plugin replaces built-in compaction; the token budget bounds the prompt.
const HISTORY_FETCH_LIMIT = 500;

function persistSpeechTranscriptsToScopedMemory(params: {
  sessionId: string;
  skillName: string | null;
  toolExecutions: Array<{ name: string; result: string; isError?: boolean }>;
}): void {
  const scope = params.skillName?.startsWith('speech.')
    ? `skill:${params.skillName}`
    : 'skill:speech-to-text';
  for (const execution of params.toolExecutions) {
    if (execution.name !== 'audio_transcribe' || execution.isError) continue;
    const payload = parseJsonObject(execution.result);
    if (payload?.success !== true) continue;
    if (typeof payload.action === 'string' && payload.action !== 'transcribe') {
      continue;
    }
    const text = readString(payload.text);
    if (!text) continue;
    storeSemanticMemory({
      sessionId: params.sessionId,
      role: 'assistant',
      source: 'audio_transcribe',
      scope,
      content: text,
      confidence: 0.95,
      metadata: {
        provider: payload.provider,
        model: payload.model,
        language: payload.language,
        duration_sec: payload.duration_sec,
        cost_usd: payload.cost_usd,
        segments: payload.segments,
        artifacts: payload.artifacts,
      },
    });
  }
}

function formatEscalationRouteNotice(
  approval: PendingApproval,
  target: NonNullable<PendingApproval['escalationTarget']>,
): string {
  return `Escalation for ${target.recipient} on ${target.channel}.\n\n${approval.prompt}`;
}

async function routeEscalationApproval(params: {
  approval: PendingApproval | undefined;
  agentId: string;
  currentChannelId: string;
  sessionId: string;
  runId: string;
  onProactiveMessage: GatewayChatRequest['onProactiveMessage'];
}): Promise<void> {
  if (!params.approval) return;
  const target = normalizeEscalationTarget(params.approval.escalationTarget);
  if (!target) return;
  const targetChannel = target.channel;
  if (targetChannel === params.currentChannelId) return;
  const auditBase = {
    type: 'escalation.route',
    approvalId: params.approval.approvalId,
    agentId: params.agentId,
    currentChannelId: params.currentChannelId,
    targetChannel,
    targetRecipient: target.recipient,
  };
  if (!isSupportedProactiveChannelId(targetChannel)) {
    logger.warn(
      {
        approvalId: params.approval.approvalId,
        sourceAgentId: params.agentId,
        targetChannel,
      },
      'Blocked escalation approval route to unsupported proactive target',
    );
    recordAuditEvent({
      sessionId: params.sessionId,
      runId: params.runId,
      event: {
        ...auditBase,
        result: 'blocked',
        reason: 'unsupported_proactive_target',
      },
    });
    return;
  }
  if (!params.onProactiveMessage) {
    logger.warn(
      {
        approvalId: params.approval.approvalId,
        sourceAgentId: params.agentId,
        targetChannel,
      },
      'Unable to route escalation approval notification because onProactiveMessage is unavailable',
    );
    recordAuditEvent({
      sessionId: params.sessionId,
      runId: params.runId,
      event: {
        ...auditBase,
        result: 'not_sent',
        reason: 'missing_proactive_callback',
      },
    });
    return;
  }
  try {
    await params.onProactiveMessage({
      channelId: targetChannel,
      text: formatEscalationRouteNotice(params.approval, target),
    });
    logger.info(
      {
        approvalId: params.approval.approvalId,
        sourceAgentId: params.agentId,
        targetChannel,
      },
      'Routed escalation approval notification',
    );
    recordAuditEvent({
      sessionId: params.sessionId,
      runId: params.runId,
      event: {
        ...auditBase,
        result: 'sent',
      },
    });
  } catch (error) {
    logger.warn(
      {
        approvalId: params.approval.approvalId,
        sourceAgentId: params.agentId,
        targetChannel,
        error,
      },
      'Failed to route escalation approval notification',
    );
    recordAuditEvent({
      sessionId: params.sessionId,
      runId: params.runId,
      event: {
        ...auditBase,
        result: 'failed',
        reason: errorMessage(error),
      },
    });
  }
}

// What the turn read, sent and changed, for the client to show beside the
// reply (`turn-receipt.ts`).
function receiptOf(
  toolExecutions: ToolExecution[],
): Pick<GatewayChatResult, 'receipt'> {
  return { receipt: turnReceiptFromExecutions(toolExecutions) };
}

// Streamed tool progress stands in for executions a failed turn never returned.
function errorTurnToolSummary(
  toolExecutions: readonly ToolExecution[],
  observed: readonly ErrorTurnToolRecord[],
): ReturnType<typeof turnToolSummary> {
  return turnToolSummary(
    toolExecutions.length > 0
      ? toolExecutions
      : observed.map(({ name, outcome }) => ({
          name,
          isError: outcome === 'failed',
          blocked: outcome === 'blocked',
        })),
  );
}

/**
 * `show_slide_samples`, `show_widget`, `draft_transfer`, `ask_questions`,
 * `estimate_cost` and `show_dashboard` need a client that draws them: a card
 * of slide pictures to pick from, a live widget under the reply, a transfer
 * card with a GiroCode, a card of questions, a cost estimate card, or a
 * dashboard. Only the Hy app (`client: "mobile"`) does. Elsewhere the agent
 * answers in words.
 */
function blockAppOnlyToolsUnlessApp(
  blockedTools: string[] | undefined,
  client: GatewayChatRequest['client'],
): string[] | undefined {
  if (client === 'mobile') return blockedTools;
  return [
    ...(blockedTools ?? []),
    'show_slide_samples',
    SHOW_WIDGET_TOOL,
    DRAFT_TRANSFER_TOOL,
    ASK_QUESTIONS_TOOL,
    'estimate_cost',
    SHOW_DASHBOARD_TOOL,
  ];
}

function readGatewayPromptModeDefault(): PromptMode | undefined {
  const raw = String(process.env[GATEWAY_SYSTEM_PROMPT_MODE_ENV] || '')
    .trim()
    .toLowerCase();
  if (!raw) return undefined;
  if (raw === 'full' || raw === 'minimal' || raw === 'none') return raw;
  throw new Error(
    `Invalid value for ${GATEWAY_SYSTEM_PROMPT_MODE_ENV}: ${raw}. Use full, minimal, or none.`,
  );
}

function readGatewayToolsDisabledDefault(): boolean {
  const raw = String(process.env[GATEWAY_TOOLS_MODE_ENV] || '')
    .trim()
    .toLowerCase();
  if (!raw || raw === 'full') return false;
  if (raw === 'none') return true;
  throw new Error(
    `Invalid value for ${GATEWAY_TOOLS_MODE_ENV}: ${raw}. Use full or none.`,
  );
}

function readGatewayPromptPartDefault(
  envName: string,
  flagName: string,
): PromptPartName[] | undefined {
  const raw = String(process.env[envName] || '').trim();
  if (!raw) return undefined;
  try {
    return parsePromptPartList(raw, flagName);
  } catch (error) {
    const message = errorMessage(error);
    throw new Error(`Invalid value for ${envName}: ${message}`);
  }
}

export function validateGatewayPromptEnvDefaults(): void {
  readGatewayPromptModeDefault();
  readGatewayToolsDisabledDefault();
  readGatewayPromptPartDefault(
    GATEWAY_SYSTEM_PROMPT_PARTS_ENV,
    '--system-prompt',
  );
}

export function buildEmptyAgentResponseFallback(
  artifacts?: ArtifactMetadata[],
): string {
  const artifactList = Array.isArray(artifacts) ? artifacts : [];
  if (artifactList.length === 0) return 'No response from agent.';
  return '';
}

function resolveGatewayPromptPartDefaults(req: GatewayChatRequest): {
  promptMode?: PromptMode;
  includePromptParts?: PromptPartName[];
  omitPromptParts?: PromptPartName[];
  toolsDisabled: boolean;
} {
  const promptMode = req.promptMode ?? readGatewayPromptModeDefault();
  const toolsDisabled = readGatewayToolsDisabledDefault();
  const includePromptParts =
    req.includePromptParts ??
    readGatewayPromptPartDefault(
      GATEWAY_SYSTEM_PROMPT_PARTS_ENV,
      '--system-prompt',
    );
  return {
    ...(promptMode ? { promptMode } : {}),
    ...(includePromptParts && includePromptParts.length > 0
      ? { includePromptParts }
      : {}),
    ...(req.omitPromptParts && req.omitPromptParts.length > 0
      ? { omitPromptParts: req.omitPromptParts }
      : {}),
    toolsDisabled,
  };
}

interface TierRouterMetadata {
  taxonomy?: string;
  startTier?: string;
  model?: string;
  reason?: string;
}

function getTierRouterMetadata(
  event: MiddlewareEvent | undefined,
): TierRouterMetadata | null {
  const raw = event?.metadata?.tierRouter;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as TierRouterMetadata;
}

// Not runtime faults: the user stopped the turn, or the provider throttled it or ran out of quota.
function isExpectedChatError(message: string, interrupted: boolean): boolean {
  return interrupted || message.startsWith('Provider API error 429:');
}

function captureGatewayChatResultError(params: {
  message: string;
  errorType: 'agent' | 'configuration' | 'gateway';
  sessionId: string;
  channelId: string;
  agentId: string;
  model: string;
  provider: string;
  runId: string;
  turnIndex: number;
  source?: string;
  stage?: string;
  durationMs?: number;
  toolCallCount?: number;
}): void {
  const tags: Record<string, string> = {
    agent_id: params.agentId,
    channel_id: params.channelId,
    error_type: params.errorType,
    session_id: params.sessionId,
  };
  if (params.stage) tags.stage = params.stage;
  captureSentryException(new Error(params.message), {
    mechanism: 'gateway.chat_result',
    tags,
    extra: {
      agentId: params.agentId,
      channelId: params.channelId,
      durationMs: params.durationMs,
      errorType: params.errorType,
      model: params.model,
      provider: params.provider,
      runId: params.runId,
      sessionId: params.sessionId,
      source: params.source,
      stage: params.stage,
      toolCallCount: params.toolCallCount,
      turnIndex: params.turnIndex,
    },
  });
}

function isGpt5OnboardingModelId(modelId: string): boolean {
  return collectModelLookupCandidates(modelId).some(
    (candidate) =>
      isGpt5ModelId(candidate) || matchesModelFamily(candidate, 'gpt-5'),
  );
}

function buildGpt5OnboardingPromptInjection(): string[] {
  return [
    'If USER.md or the conversation contains the user email and enough profile or goal details to personalize the welcome, send the welcome email in this turn with the message tool. Missing non-email answers must not block sending; mention the user can add more context later.',
    'Do not say the email is being sent, has been sent, or will be sent until after the message tool call has succeeded. If you are ready to send it, call message with action="send", to=<email>, subject=<specific subject>, and useful email content before writing the chat reply.',
    'Follow the Welcome Email section in BOOTSTRAP.md: 3 concrete first tasks, 2 or 3 copy-paste prompt ideas, and a clear note that web chat already works. Do not ask for separate confirmation.',
  ];
}

function buildBootstrapChatTurnPrompt(params: { model: string }): string {
  const lines = [
    'Continue the in-progress BOOTSTRAP.md conversation using the full chat history above.',
    'Do not restart, reintroduce yourself, or repeat questions you already asked.',
    "Acknowledge the user's latest reply and keep going naturally.",
    'If the user has not answered yet, briefly point back to the pending email or context request instead of asking a fresh set.',
    'Do not ask a generic "what can I do for you?" question.',
  ];
  if (isGpt5OnboardingModelId(params.model)) {
    lines.push('', ...buildGpt5OnboardingPromptInjection());
  }
  return lines.join('\n');
}

function shouldInjectBootstrapChatTurnPrompt(params: {
  userContent: string;
  promptMode?: PromptMode;
  startupBootstrapFile: 'BOOTSTRAP.md' | null;
}): boolean {
  if (params.startupBootstrapFile !== 'BOOTSTRAP.md') return false;
  if (params.promptMode === 'none') return false;
  if (params.userContent.trim().startsWith('/')) return false;
  return true;
}

function buildA2AChatThreadId(session: {
  id: string;
  session_key?: string | null;
  main_session_key?: string | null;
}): string {
  return session.main_session_key || session.session_key || session.id;
}

export const GATEWAY_RESTARTING_ERROR =
  'The gateway is restarting. Please resend your message in a moment.';

export const handleGatewayMessage = withScheduledApprovalAnswers(
  coordinateGatewayApproval(handleGatewayMessageQueued),
);

async function handleGatewayMessageQueued(
  req: GatewayChatRequest,
  accept: () => void,
): Promise<GatewayChatResult> {
  if (isGatewayShuttingDown()) {
    return {
      status: 'error',
      result: null,
      toolsUsed: [],
      error: GATEWAY_RESTARTING_ERROR,
    };
  }
  accept();
  const source = req.source?.trim() || 'gateway.chat';
  if (source !== 'fullauto') {
    preemptRunningFullAutoTurn(req.sessionId, source);
  }
  return trackInFlightTurn(() =>
    gatewaySessionQueue.run(req.sessionId, (bindSession) =>
      withSpan(
        'hybridclaw.gateway.handle_message',
        {
          'hybridclaw.session_id': req.sessionId,
          'hybridclaw.agent_id': req.agentId || '',
          'hybridclaw.channel_id': req.channelId || '',
          'hybridclaw.model': req.model || '',
        },
        async () =>
          withChatRoutingTrace(req, () =>
            handleGatewayMessageInner(req, bindSession),
          ),
      ),
    ),
  );
}

async function handleGatewayMessageInner(
  req: GatewayChatRequest,
  bindSession: BindSessionQueue,
): Promise<GatewayChatResult> {
  const startedAt = Date.now();
  // An estimate left by a turn that failed is not this turn's.
  takeTaskCostEstimate(req.sessionId);
  // Tool progress arrives over IPC from the agent process, outside this
  // turn's async context; keep the turn span so tool spans nest under it.
  const turnTraceContext = captureActiveContext();
  const source = req.source?.trim() || 'gateway.chat';
  const usageAttribution =
    req.msteamsTenantId &&
    (source === 'msteams' || source.startsWith('msteams.'))
      ? {
          userId: req.userId,
          channelKind: 'msteams',
          tenantId: req.msteamsTenantId,
        }
      : {};
  if (
    isA2ALocalModeEnabled(getRuntimeConfig()) &&
    isA2ALocalModeExternalChannelSource(source)
  ) {
    throw new Error(
      'External channel turns are disabled while A2A local mode is enabled.',
    );
  }
  const { pluginManager } = await tryEnsurePluginManagerInitializedForGateway({
    sessionId: req.sessionId,
    channelId: req.channelId,
    agentId: req.agentId,
    surface: 'chat',
  });
  let pluginMemoryBehavior = pluginManager
    ? await pluginManager.getMemoryLayerBehavior()
    : { replacesBuiltInMemory: false };
  const runId = makeAuditRunId('turn');
  const sessionResetPolicy = resolveSessionAutoResetPolicy(
    req.channelId,
    req.client,
  );
  if (req.sessionMode !== 'resume') {
    req.sessionId = resolveTurnSessionId(req.sessionId, sessionResetPolicy);
  }
  const expiryEvaluation = await prepareSessionAutoReset({
    sessionId: req.sessionId,
    channelId: req.channelId,
    agentId: req.agentId,
    chatbotId: req.chatbotId,
    model: req.model,
    enableRag: req.enableRag,
    policy: sessionResetPolicy,
  });
  const autoResetSession = memoryService.resetSessionIfExpired(req.sessionId, {
    policy: sessionResetPolicy,
    expiryEvaluation,
  });
  if (autoResetSession) {
    const previousSessionId = req.sessionId;
    req.sessionId = autoResetSession.id;
    await bindSession(autoResetSession.id);
    if (pluginManager) {
      await pluginManager.handleSessionReset({
        previousSessionId,
        sessionId: req.sessionId,
        userId: req.userId,
        agentId:
          req.agentId?.trim() || autoResetSession.agent_id || DEFAULT_AGENT_ID,
        channelId: req.channelId,
        reason: 'auto-reset',
      });
    }
  }
  let session = memoryService.getOrCreateSession(
    req.sessionId,
    req.guildId,
    req.channelId,
    req.agentId ?? undefined,
    { forceNewCurrent: shouldForceNewTuiSession(req) },
  );
  await bindSession(session.id);
  if (session.id !== req.sessionId) {
    req.sessionId = session.id;
  }
  // Phone chats never ask HybridAI for RAG: it would search again before every
  // model call, and Hy keeps its own memory. Later runs in the chat skip it too.
  if (req.client === 'mobile' && session.enable_rag !== 0) {
    updateSessionRag(session.id, false);
    session = { ...session, enable_rag: 0 };
  }
  const attachSessionIdentity = (
    result: GatewayChatResult,
  ): GatewayChatResult => ({
    ...result,
    sessionId: req.sessionId,
    sessionKey: session.session_key,
    mainSessionKey: session.main_session_key,
    ...(session.scope ? { scope: session.scope } : {}),
  });
  const fanoutSource = source.includes('.fanout');
  const shouldUpdateActiveAgent =
    source !== 'fullauto' &&
    !fanoutSource &&
    !isGoalContinuationSource(source) &&
    resolveChannelTargetKind(req.channelId) !== 'scheduler' &&
    resolveChannelTargetKind(req.channelId) !== 'heartbeat';
  const allowedAgentIds = req.allowedAgentIds;
  // Thrown (not returned) so HTTP callers answer 403 rather than 500.
  const agentScopeError = (agentId: string): never => {
    throw new GatewayRequestError(
      403,
      `Agent \`${agentId}\` is not available to this token.`,
    );
  };
  if (
    allowedAgentIds &&
    session.agent_id &&
    !allowedAgentIds.includes(session.agent_id)
  ) {
    return agentScopeError(session.agent_id);
  }
  const addressed = req.dryRun
    ? ({ kind: 'none', content: req.content } as const)
    : resolveAgentAddressing({
        content: req.content,
        currentAgentId: session.agent_id || req.agentId || DEFAULT_AGENT_ID,
        fromAgentId: session.agent_id || DEFAULT_AGENT_ID,
      });
  if (allowedAgentIds) {
    if (addressed.kind === 'fanout') {
      return agentScopeError(`@${addressed.alias}`);
    }
    if (addressed.kind === 'remote') {
      return agentScopeError(addressed.canonicalId);
    }
    if (
      addressed.kind === 'agent' &&
      !allowedAgentIds.includes(addressed.agentId)
    ) {
      return agentScopeError(addressed.agentId);
    }
  }
  if (addressed.kind === 'error') {
    return attachSessionIdentity({
      status: 'error',
      result: null,
      toolsUsed: [],
      error: addressed.message,
    });
  }
  if (addressed.kind === 'fanout') {
    if (addressed.agentIds.length === 0) {
      return attachSessionIdentity({
        status: 'error',
        result: null,
        toolsUsed: [],
        error: `No agents are available for @${addressed.alias}.`,
        addressEnvelope: addressed.envelope,
      });
    }
    const outputs: string[] = [];
    try {
      for (const targetAgentId of addressed.agentIds) {
        const childEnvelope = {
          ...addressed.envelope,
          to: targetAgentId,
        };
        let childText: string;
        try {
          const childResult = await handleGatewayMessageInner(
            {
              ...req,
              content: addressed.content,
              agentId: targetAgentId,
              addressEnvelope: childEnvelope,
              source: `${source}.fanout`,
              onTextDelta: undefined,
              onThinkingDelta: undefined,
              onToolProgress: undefined,
              onApprovalProgress: undefined,
            },
            bindSession,
          );
          childText =
            childResult.result ||
            childResult.error ||
            (childResult.status === 'success' ? '(no reply)' : 'failed');
        } catch (error) {
          // One unhealthy agent must not abort the rest of the fanout.
          childText = `failed: ${errorMessage(error)}`;
        }
        outputs.push(`@${targetAgentId}: ${childText}`);
      }
    } finally {
      session = memoryService.getOrCreateSession(
        req.sessionId,
        req.guildId,
        req.channelId,
        session.agent_id || DEFAULT_AGENT_ID,
        { forceNewCurrent: shouldForceNewTuiSession(req) },
      );
      await bindSession(session.id);
    }
    return attachSessionIdentity({
      status: 'success',
      result: outputs.join('\n\n'),
      toolsUsed: [],
      agentId: session.agent_id || DEFAULT_AGENT_ID,
      addressEnvelope: addressed.envelope,
      assistantPresentation: getGatewayAssistantPresentationForMessageAgent(
        session.agent_id || DEFAULT_AGENT_ID,
      ),
    });
  }
  if (addressed.kind === 'remote') {
    const content = addressed.content.trim();
    if (!content) {
      return attachSessionIdentity({
        status: 'error',
        result: null,
        toolsUsed: [],
        error: `Usage: @${addressed.canonicalId} <message>`,
        messageRole: 'command',
        addressEnvelope: addressed.envelope,
      });
    }

    const senderAgentId =
      typeof addressed.envelope.from === 'string' &&
      addressed.envelope.from.trim()
        ? addressed.envelope.from.trim()
        : DEFAULT_AGENT_ID;
    const envelope = createA2AEnvelope({
      sender_agent_id: senderAgentId,
      recipient_agent_id: addressed.canonicalId,
      thread_id: buildA2AChatThreadId(session),
      intent: 'chat',
      content,
    });
    const confirmation = sendA2AMessage(envelope, {
      actor: req.userId || req.username || 'web-user',
      sessionId: req.sessionId,
      auditRunId: runId,
      peerDescriptor: {
        transport: 'a2a',
        canonicalId: addressed.canonicalId,
      },
      escalationTarget: resolveAgentEscalationTarget(senderAgentId),
    });

    if (confirmation.delivered === false) {
      return attachSessionIdentity({
        status: 'error',
        result: null,
        toolsUsed: [],
        error: confirmation.failure_reason,
        messageRole: 'command',
        addressEnvelope: addressed.envelope,
      });
    }

    const delivery =
      confirmation.delivered === true ? 'Delivered' : 'Queued for delivery';
    const resultText = [
      `${delivery} to \`${confirmation.recipient_agent_id}\`.`,
      `Message: \`${confirmation.message_id}\``,
      `Thread: \`${confirmation.thread_id}\``,
    ].join('\n');
    const userMessageId = memoryService.storeMessage({
      sessionId: req.sessionId,
      userId: req.userId,
      username: req.username,
      role: 'user',
      content: req.content,
    });
    const assistantMessageId = memoryService.storeMessage({
      sessionId: req.sessionId,
      userId: 'assistant',
      username: null,
      role: 'assistant',
      content: resultText,
      agentId: senderAgentId,
    });
    return attachSessionIdentity({
      status: 'success',
      result: resultText,
      toolsUsed: [],
      messageRole: 'command',
      addressEnvelope: addressed.envelope,
      a2aDelivery: {
        messageId: confirmation.message_id,
        threadId: confirmation.thread_id,
        recipientAgentId: confirmation.recipient_agent_id,
        status: confirmation.delivered === true ? 'delivered' : 'pending',
      },
      userMessageId,
      assistantMessageId,
    });
  }
  if (addressed.kind === 'agent') {
    req.content = addressed.content;
    req.agentId = addressed.agentId;
    req.addressEnvelope = addressed.envelope;
    if (shouldUpdateActiveAgent) {
      setActiveThreadAgentId(session, addressed.agentId);
    }
  } else if (req.agentId?.trim()) {
    if (shouldUpdateActiveAgent) {
      setActiveThreadAgentId(session, req.agentId.trim());
    }
    req.addressEnvelope ??= {
      to: req.agentId.trim(),
      from: session.agent_id || DEFAULT_AGENT_ID,
    };
  } else {
    const activeAgentId = getActiveThreadAgentId(session);
    if (activeAgentId) {
      req.agentId = activeAgentId;
      req.addressEnvelope = {
        to: activeAgentId,
        from: session.agent_id || DEFAULT_AGENT_ID,
      };
    }
  }
  if (allowedAgentIds) {
    const scopedAgentId = resolveAgentForRequest({
      agentId: req.agentId,
      session,
      model: req.model,
      chatbotId: req.chatbotId,
    }).agentId;
    if (!allowedAgentIds.includes(scopedAgentId)) {
      return agentScopeError(scopedAgentId);
    }
  }
  const cliSecretSetCommand = detectCliSecretSetCommand(req.content);
  if (cliSecretSetCommand) {
    return attachSessionIdentity({
      status: 'success',
      result: renderCliSecretSetCommandWarning(cliSecretSetCommand),
      toolsUsed: [],
      messageRole: 'command',
    });
  }
  if (source !== 'fullauto') {
    clearScheduledFullAutoContinuation(req.sessionId);
    if (isFullAutoEnabled(session)) {
      noteFullAutoSupervisedIntervention({
        session,
        content: req.content,
        source,
      });
    }
  }
  // The user may add to a turn they started while it runs; automatic turns
  // (full-auto, goals, schedules, heartbeats, fan-out) take no notes.
  const steerInbox = shouldUpdateActiveAgent ? new SteerInbox() : undefined;
  const activeGatewayRequest = registerActiveGatewayRequest({
    sessionId: req.sessionId,
    executionSessionId: req.executionSessionId,
    workspaceOverrides: req,
    executionDeadlineAtMs: req.executionDeadlineAtMs,
    maxWallClockMs: req.maxWallClockMs,
    abortSignal: req.abortSignal,
    steerInbox,
    onToolProgress: (event) => emitGatewayToolProgress(event),
  });
  const resolvedRequest = resolveAgentForRequest({
    agentId: req.agentId,
    session,
    model: req.model,
    chatbotId: req.chatbotId,
  });
  const {
    agentId,
    model: resolvedModel,
    chatbotId: resolvedChatbotId,
  } = resolvedRequest;
  const resolvedAgent = resolveAgentConfig(agentId);
  let model = resolvedModel;
  let chatbotId = resolvedChatbotId;
  const channelType =
    resolveChannelType(req) || resolveChannelTargetKind(req.channelId);
  const channel =
    (channelType ? getChannel(channelType) : undefined) ||
    getChannelByContextId(req.channelId) ||
    undefined;
  const continueGoalAfterResult = async (
    result: GatewayChatResult,
  ): Promise<void> => {
    try {
      await maybeContinueGoalAfterTurn({ session, req, channelType, result });
    } catch (error) {
      logger.warn(
        { runId, sessionId: session.id, error },
        'Goal continuation after turn failed',
      );
    }
  };
  if (
    source !== 'fullauto' &&
    !isGoalContinuationSource(source) &&
    channelType !== 'scheduler' &&
    channelType !== 'heartbeat'
  ) {
    clearScheduledGoalContinuation(req.sessionId);
    pauseActiveGoalForSession({
      session,
      reason: 'user-message',
      verdict: 'preempted',
    });
  }
  // Before the session rebind below, so a refused turn skips the reset work.
  let budgetHardStopError: string | null;
  try {
    budgetHardStopError = enforceAgentBudgetHardStop({
      session,
      runId,
      agentId,
      source,
    });
  } catch (error) {
    activeGatewayRequest.release();
    throw error;
  }
  if (budgetHardStopError) {
    activeGatewayRequest.release();
    return attachSessionIdentity({
      status: 'error',
      result: null,
      toolsUsed: [],
      agentId,
      error: budgetHardStopError,
    });
  }
  const autoApproveTools = req.autoApproveTools === true;
  if (session.agent_id !== agentId) {
    const reboundExpiryEvaluation = await prepareSessionAutoReset({
      sessionId: req.sessionId,
      channelId: req.channelId,
      agentId,
      chatbotId,
      model,
      enableRag: req.enableRag ?? session.enable_rag === 1,
      policy: sessionResetPolicy,
    });
    const reboundSession = memoryService.resetSessionIfExpired(req.sessionId, {
      policy: sessionResetPolicy,
      expiryEvaluation: reboundExpiryEvaluation,
    });
    if (reboundSession) {
      const previousSessionId = req.sessionId;
      req.sessionId = reboundSession.id;
      await bindSession(reboundSession.id);
      if (pluginManager) {
        await pluginManager.handleSessionReset({
          previousSessionId,
          sessionId: req.sessionId,
          userId: req.userId,
          agentId,
          channelId: req.channelId,
          reason: 'auto-reset',
        });
      }
    }
    session = memoryService.getOrCreateSession(
      req.sessionId,
      req.guildId,
      req.channelId,
      agentId,
      { forceNewCurrent: shouldForceNewTuiSession(req) },
    );
    await bindSession(session.id);
    if (session.id !== req.sessionId) {
      req.sessionId = session.id;
    }
  }
  const proxy = resolvedAgent.proxy;
  if (proxy) {
    try {
      const result = await forwardGatewayMessageToProxyAgent({
        req,
        agent: { ...resolvedAgent, proxy },
        runId,
        abortSignal: activeGatewayRequest.signal,
      });
      // Proxied turns skip the local agent loop, but the exchange still has
      // to exist in this session so channel ratings (/thumbs, reactions) can
      // find the answer and forward feedback to the upstream chatbot.
      const userMessageId = memoryService.storeMessage({
        sessionId: req.sessionId,
        userId: req.userId,
        username: req.username,
        role: 'user',
        content: req.content,
      });
      const assistantMessageId = result.result?.trim()
        ? memoryService.storeMessage({
            sessionId: req.sessionId,
            userId: 'assistant',
            username: null,
            role: 'assistant',
            content: result.result,
            agentId,
          })
        : undefined;
      return attachSessionIdentity({
        ...result,
        userMessageId,
        assistantMessageId,
        assistantPresentation:
          getGatewayAssistantPresentationForMessageAgent(agentId),
      });
    } finally {
      activeGatewayRequest.release();
    }
  }
  // A scoped chat runs in its scope's workspace with its connector limits,
  // and never reaches memory kept for the user as a whole.
  // Which mail accounts the agent may send from; read beside the rest.
  const connectorDirectory = getLinkedConnectorDirectory();
  let scopeRun: Awaited<ReturnType<typeof resolveScopeRun>>;
  try {
    scopeRun = await resolveScopeRun(
      session,
      agentId,
      session.scope ? pluginManager?.getMemoryLayerToolNames() : undefined,
    );
  } catch (error) {
    activeGatewayRequest.release();
    throw error;
  }
  if (isScopeRunError(scopeRun)) {
    activeGatewayRequest.release();
    return attachSessionIdentity({
      status: 'error',
      result: null,
      toolsUsed: [],
      agentId,
      ...scopeRun,
    });
  }
  if (scopeRun) pluginMemoryBehavior = { replacesBuiltInMemory: false };
  const memoryPluginManager = scopeRun ? null : pluginManager;
  const workspacePathOverride =
    scopeRun?.workspaceDir ?? req.workspacePathOverride;
  const media = normalizeMediaContextItems(req.media);
  const workspacePath = path.resolve(
    workspacePathOverride || agentWorkspaceDir(agentId),
  );
  const approvalMode = resolveSessionApprovalMode(session, autoApproveTools);
  recoverTurnCheckpoint(req.sessionId);
  const neverAutoApproveTools = Array.isArray(req.neverAutoApproveTools)
    ? req.neverAutoApproveTools
    : approvalMode === 'full'
      ? [
          ...FULLAUTO_NEVER_APPROVE_TOOLS,
          ...loadPolicyFullAutoNeverApprove(workspacePath),
        ]
      : FULLAUTO_NEVER_APPROVE_TOOLS;
  const workspaceDisplayPath =
    req.workspaceDisplayRootOverride?.trim() || workspacePath;
  const skillWorkspacePath = path.resolve(
    scopeRun?.workspaceDir ?? agentWorkspaceDir(agentId),
  );
  const workspaceBootstrap = workspacePathOverride
    ? {
        workspacePath,
        workspaceInitialized: false,
        onboardingTransition: undefined,
      }
    : ensureBootstrapFiles(agentId);
  const startupBootstrapFile = workspacePathOverride
    ? null
    : resolveStartupBootstrapFile(agentId);
  if (
    workspaceBootstrap.workspaceInitialized &&
    (session.message_count > 0 || Boolean(session.session_summary))
  ) {
    const rotated = createFreshSessionInstance(req.sessionId);
    req.sessionId = rotated.session.id;
    session = rotated.session;
    await bindSession(session.id);
    if (pluginManager) {
      await pluginManager.handleSessionReset({
        previousSessionId: rotated.previousSession.id,
        sessionId: rotated.session.id,
        userId: req.userId,
        agentId,
        channelId: req.channelId,
        reason: 'workspace-reset',
      });
    }
    logger.info(
      {
        sessionId: req.sessionId,
        previousSessionId: rotated.previousSession.id,
        sessionKey: session.session_key,
        agentId,
        workspacePath: workspaceBootstrap.workspacePath,
        clearedMessages: rotated.deletedMessages,
      },
      'Cleared session history after workspace reset',
    );
  }
  model = resolveOnboardingTurnModel({
    bootstrapFile: startupBootstrapFile,
    model,
  });
  const onboardingModelPinned =
    startupBootstrapFile === 'BOOTSTRAP.md' &&
    Boolean(HYBRIDAI_ONBOARDING_MODEL.trim());
  let provider = resolveModelProvider(model);
  const sessionContext = buildSessionContext({
    source: {
      channelKind: channelType || channel?.kind,
      chatId: req.channelId,
      chatType:
        channelType === 'heartbeat' || channelType === 'scheduler'
          ? 'system'
          : (chatTypeFromSessionKey(session.session_key) ??
            (req.guildId ? 'channel' : 'dm')),
      userId: req.userId,
      userName: req.username ?? undefined,
      guildId: req.guildId,
    },
    agentId,
    sessionId: session.id,
    sessionKey: session.session_key,
    mainSessionKey: session.main_session_key,
  });
  const showMode = normalizeSessionShowMode(session.show_mode);
  const shouldEmitTools = sessionShowModeShowsTools(showMode);
  const shouldEmitThinking = sessionShowModeShowsThinking(showMode);
  const enableRag = req.enableRag ?? session.enable_rag === 1;
  const audioPrelude = await prependAudioTranscriptionsToUserContent({
    content: req.content,
    media,
    workspaceRoot: workspacePath,
    abortSignal: activeGatewayRequest.signal,
  });
  const userTurnContent = audioPrelude.content;
  const contextReferenceOptions = {
    cwd: workspacePath,
    contextLength: 128_000,
    allowedRoot: workspacePath,
  };
  const contextRefResult = await preprocessContextReferences({
    message: userTurnContent,
    ...contextReferenceOptions,
  });
  const effectiveUserTurnContent = userTurnContent;
  let effectiveUserTurnContentExpanded = contextRefResult.message;
  const effectiveUserTurnContentStripped = contextRefResult.strippedMessage;
  // Canonical memory spans the user's chats; a scoped chat keeps out of it.
  const canonicalContextScope = scopeRun
    ? ''
    : resolveCanonicalContextScope(session);
  if (isFullAutoEnabled(session)) {
    syncFullAutoRuntimeContext(req.sessionId, {
      guildId: req.guildId,
      userId: req.userId,
      username: req.username ?? null,
      chatbotId,
      model,
      enableRag,
      onProactiveMessage: req.onProactiveMessage ?? null,
    });
  }
  const turnIndex = session.message_count + 1;
  if (turnIndex === 1 && !req.dryRun) {
    if (pluginManager) {
      await pluginManager.notifySessionStart({
        sessionId: req.sessionId,
        userId: req.userId,
        agentId,
        channelId: req.channelId,
        workspacePath,
      });
    }
  }
  const isInteractiveSource =
    source !== 'fullauto' &&
    channelType !== 'scheduler' &&
    channelType !== 'heartbeat';
  // The title only needs the user's message. It is requested once routing
  // has accepted the turn (a privacy rejection sends nothing), runs alongside
  // the reply, and is stored only by a success path: one request per turn.
  const startTitle = (userContent: string) =>
    startSessionTitle({
      sessionId: req.sessionId,
      agentId,
      chatbotId,
      model,
      userContent,
      isFirstTurn: turnIndex === 1 && !session.title && !req.dryRun,
    });
  const explicitModelPinned = Boolean(
    req.model?.trim() || session.model?.trim() || onboardingModelPinned,
  );
  if (explicitModelPinned) setRoutingTraceMode('direct', 'explicit-model');
  const policyStickyTier = peekStickyModelRoutingTier(req.sessionId);
  let tierRoutingLadder: ResolvedLadder | null = null;
  let manuallyEscalatedRouting = false;
  if (pluginManager?.hasMiddleware('routing')) {
    const stickyTier = isInteractiveSource
      ? peekStickyModelRoutingTier(req.sessionId)
      : undefined;
    const routingOutcome = await pluginManager.applyMiddleware('routing', {
      sessionId: req.sessionId,
      userId: req.userId,
      agentId,
      channelId: req.channelId,
      source,
      channelType,
      model: model || undefined,
      currentModel: model,
      agentModel: resolveAgentModel(resolvedAgent) || undefined,
      stickyTier,
      chatbotId,
      isInteractiveSource,
      explicitModelPinned,
      workspacePath,
      messages: [{ role: 'user', content: effectiveUserTurnContentExpanded }],
      requestContent: req.content,
      userContent: effectiveUserTurnContentExpanded,
      media,
    });
    const tierRoutingEvent = routingOutcome.events.find((event) =>
      Boolean(event.metadata?.tierRouter),
    );
    const tierRoutingMetadata = getTierRouterMetadata(tierRoutingEvent);
    for (const event of routingOutcome.events) {
      if (event.action === 'allow') continue;
      logger.info(
        {
          sessionId: req.sessionId,
          agentId,
          middlewareId: event.skillId,
          action: event.action,
          reason: event.reason,
        },
        'Plugin routing middleware adjusted turn',
      );
    }
    if (routingOutcome.blocked) {
      const blockedMedia = normalizeMediaContextItems(media);
      const blockedUserContent =
        routingOutcome.userContent ?? effectiveUserTurnContentExpanded;
      const routingUserContent = buildStoredUserTurnContent(
        blockedUserContent,
        blockedMedia,
      );
      const resultText =
        routingOutcome.resultText || 'Message blocked by routing middleware.';
      const storedTurn = recordSuccessfulTurn({
        sessionId: req.sessionId,
        agentId,
        chatbotId,
        enableRag,
        model,
        channelId: req.channelId,
        promptMode: req.promptMode,
        runId,
        turnIndex,
        userId: req.userId,
        username: req.username,
        canonicalScopeId: canonicalContextScope,
        userContent: routingUserContent,
        userMedia: blockedMedia,
        userSource: userTurnSource(req),
        resultText,
        toolExecutions: [],
        startedAt,
        replaceBuiltInMemory: pluginMemoryBehavior.replacesBuiltInMemory,
        dryRun: req.dryRun,
      });
      startTitle(routingUserContent)?.persist();
      const result: GatewayChatResult = {
        status: 'success',
        result: resultText,
        messageRole: 'assistant',
        agentId,
        model,
        provider,
        toolsUsed: [],
        assistantPresentation:
          getGatewayAssistantPresentationForMessageAgent(agentId),
        userMessageId: storedTurn.userMessageId,
        assistantMessageId: storedTurn.assistantMessageId,
      };
      await continueGoalAfterResult(result);
      return attachSessionIdentity(result);
    }
    effectiveUserTurnContentExpanded = routingOutcome.userContent;
    if (tierRoutingMetadata?.startTier) {
      manuallyEscalatedRouting =
        tierRoutingMetadata.reason === 'manual-escalate';
      tierRoutingLadder = resolveLadder(getRuntimeConfig().routing, {
        startTier: tierRoutingMetadata.startTier,
      });
      if (!tierRoutingLadder.exhausted && tierRoutingLadder.startTier) {
        if (isInteractiveSource) {
          consumeStickyModelRoutingTier(req.sessionId);
        }
        model =
          tierRoutingLadder.tiers[tierRoutingLadder.startIndex]?.models[0] ||
          model;
        provider = resolveModelProvider(model);
      }
    }
  }
  const routingConfig = getRuntimeConfig().routing;
  let unifiedRoutingReason: string | undefined;
  let shadowCompletion: Promise<void> | undefined;
  const classifierInput = {
    text: req.content,
    sessionId: req.sessionId,
    agentId,
    hasPrivateContext: Boolean(
      media.length ||
        contextRefResult.message !== userTurnContent ||
        audioPrelude.content !== req.content,
    ),
    signal: activeGatewayRequest.signal,
  };
  if (routingConfig.enabled) {
    const policyConfig = {
      ...routingConfig,
      defaultStart:
        ((!routingConfig.concierge.model || !isInteractiveSource) &&
          tierRoutingLadder?.startTier) ||
        routingConfig.defaultStart,
    };
    const minimumTier = manuallyEscalatedRouting
      ? (tierRoutingLadder?.startTier ?? undefined)
      : policyStickyTier;
    const liveClassification = classifyRouting({
      ...classifierInput,
      ...(explicitModelPinned || !isInteractiveSource ? { model: '' } : {}),
    });
    const shadowClassification =
      !explicitModelPinned &&
      isInteractiveSource &&
      routingConfig.concierge.comparisonModel &&
      routingConfig.concierge.comparisonModel !== routingConfig.concierge.model
        ? classifyRouting({
            ...classifierInput,
            model: routingConfig.concierge.comparisonModel,
            comparison: true,
            configuredComparison: true,
          })
        : Promise.resolve(null);
    shadowCompletion = shadowClassification
      .then((shadow) => {
        if (shadow) {
          const shadowDecision = selectRoutingPolicy({
            config: policyConfig,
            ...shadow,
            metadata: getModelCatalogMetadata,
            minimumTier,
          });
          recordRoutingEvaluation(
            {
              ...shadow.evaluation,
              recommendedTier:
                shadow.evaluation.status === 'evaluated'
                  ? shadowDecision.ladder.startTier
                  : null,
              selectedModel:
                shadow.evaluation.status === 'evaluated'
                  ? (shadowDecision.ladder.tiers[
                      shadowDecision.ladder.startIndex
                    ]?.models[0] ?? null)
                  : null,
              reason:
                shadow.evaluation.status === 'evaluated'
                  ? shadowDecision.reason
                  : shadow.evaluation.reason,
              applied: false,
            },
            true,
          );
        }
      })
      .catch(() => {
        logger.warn(
          'Shadow routing evaluation failed; live routing is unchanged',
        );
      });
    const classification = await liveClassification;
    const decision = selectRoutingPolicy({
      config: policyConfig,
      ...classification,
      minimumTier: manuallyEscalatedRouting
        ? (tierRoutingLadder?.startTier ?? undefined)
        : policyStickyTier,
      metadata: getModelCatalogMetadata,
    });
    if (
      (explicitModelPinned &&
        !modelRoutingZoneAllows(
          classification.localOnly ? 'local' : policyConfig.maximumZone,
          getModelCatalogMetadata(model).zone,
        )) ||
      (!explicitModelPinned && decision.ladder.exhausted)
    ) {
      recordRoutingEvaluation({
        ...classification.evaluation,
        recommendedTier: null,
        reason: 'no-eligible-models',
        applied: false,
      });
      return attachSessionIdentity({
        status: 'error',
        result: decision.privateRoute
          ? 'No eligible local model. Add a local model to the required routing tier.'
          : 'No eligible model in the routing tiers.',
        toolsUsed: [],
      });
    }
    if (!explicitModelPinned) {
      tierRoutingLadder = decision.ladder;
      model =
        tierRoutingLadder.tiers[tierRoutingLadder.startIndex]?.models[0] ||
        model;
      provider = resolveModelProvider(model);
      unifiedRoutingReason = decision.reason;
      recordRoutingEvaluation({
        ...classification.evaluation,
        selectedModel: model,
        recommendedTier: tierRoutingLadder.startTier,
        reason:
          classification.evaluation.status === 'evaluated'
            ? decision.reason
            : classification.evaluation.reason,
        applied: classification.evaluation.status === 'evaluated',
      });
    }
  } else {
    tierRoutingLadder = await resolveFlavourRoute({
      ...classifierInput,
      model,
      sessionKey: session.session_key,
      pinned: explicitModelPinned || Boolean(req.reasoningEffort),
    });
    if (tierRoutingLadder?.exhausted)
      return attachSessionIdentity({
        status: 'error',
        result: 'No eligible model in the routing tiers.',
        toolsUsed: [],
      });
    if (tierRoutingLadder) {
      model = tierRoutingLadder.tiers[tierRoutingLadder.startIndex].models[0];
      provider = resolveModelProvider(model);
      unifiedRoutingReason = 'flavour';
      setRoutingTraceMode('concierge', unifiedRoutingReason);
    }
  }
  const postRoutingModel = resolveOnboardingTurnModel({
    bootstrapFile: startupBootstrapFile,
    model,
  });
  if (
    !tierRoutingLadder &&
    !routingConfig.enabled &&
    postRoutingModel !== model
  ) {
    model = postRoutingModel;
    provider = resolveModelProvider(model);
  }
  const debugMeta = {
    sessionId: req.sessionId,
    guildId: req.guildId,
    channelId: req.channelId,
    userId: req.userId,
    model,
    provider,
    turnIndex,
    mediaCount: media.length,
    audioTranscriptCount: audioPrelude.transcripts.length,
    contentLength: effectiveUserTurnContentExpanded.length,
    streamingRequested: Boolean(
      req.onTextDelta ||
        req.onThinkingDelta ||
        req.onToolProgress ||
        req.onApprovalProgress,
    ),
  };
  const outputGuardActive = pluginManager?.hasOutputGuards() === true;

  logger.debug(debugMeta, 'Gateway chat request received');

  const emitGatewayToolProgress = (
    event: ToolProgressEvent,
    options?: { alwaysVisible?: boolean },
  ): void => {
    logger.debug(
      {
        ...debugMeta,
        toolName: event.toolName,
        phase: event.phase,
        toolDurationMs: event.durationMs ?? null,
        sinceStartMs: Date.now() - startedAt,
      },
      'Gateway tool progress',
    );
    if (event.phase === 'finish' && typeof event.durationMs === 'number') {
      const endTime = Date.now();
      recordCompletedSpan(
        'hybridclaw.tool.execute',
        {
          'hybridclaw.session_id': req.sessionId,
          'hybridclaw.agent_id': req.agentId || '',
          'hybridclaw.channel_id': req.channelId || '',
          'hybridclaw.tool_name': event.toolName,
          // OTel GenAI semantic convention + Langfuse's OTLP type hint so the
          // span lands as a TOOL observation in Langfuse-style backends.
          'gen_ai.tool.name': event.toolName,
          'langfuse.observation.type': 'tool',
        },
        { startTime: endTime - Math.max(0, event.durationMs), endTime },
        turnTraceContext,
      );
    }
    // Always-visible memory access (user call, 2026-09-01): recall transparency
    // deliberately survives `/show none`; other tool activity still obeys it.
    if (!options?.alwaysVisible && !shouldEmitTools) return;
    req.onToolProgress?.(event);
  };

  recordAuditEvent({
    sessionId: req.sessionId,
    runId,
    event: {
      type: 'session.start',
      executingAgentId: agentId,
      userId: req.userId,
      channel: req.channelId,
      cwd: workspacePath,
      model,
      source,
    },
  });
  recordAuditEvent({
    sessionId: req.sessionId,
    runId,
    event: {
      type: 'turn.start',
      turnIndex,
      userInput: userTurnContent,
      ...(req.approvalUserText != null
        ? { approvalUserText: req.approvalUserText }
        : {}),
      ...(userTurnContent !== req.content ? { rawUserInput: req.content } : {}),
      username: req.username,
      mediaCount: media.length,
      source,
      ...(req.dryRun ? { dryRun: true } : {}),
    },
  });
  const onboardingAuditContext =
    startupBootstrapFile === 'BOOTSTRAP.md' && !req.dryRun
      ? {
          sessionId: req.sessionId,
          runId,
          agentId,
          source,
          bootstrapFile: startupBootstrapFile,
          channelId: req.channelId,
          workspacePath,
        }
      : null;
  if (workspaceBootstrap.onboardingTransition) {
    recordBootstrapOnboardingAbort(
      {
        sessionId: req.sessionId,
        runId,
        agentId,
        source,
        bootstrapFile: workspaceBootstrap.onboardingTransition.bootstrapFile,
        channelId: req.channelId,
        workspacePath,
      },
      workspaceBootstrap.onboardingTransition,
    );
  }
  if (onboardingAuditContext) {
    recordBootstrapOnboardingStart(onboardingAuditContext);
    recordBootstrapOnboardingUserReply(onboardingAuditContext, {
      turnIndex,
      messageChars: userTurnContent.length,
      mediaCount: media.length,
    });
  }

  const titleRequest = startTitle(
    buildStoredUserTurnContent(userTurnContent, media),
  );
  const fetchedHistory = memoryService.getConversationHistory(
    req.sessionId,
    HISTORY_FETCH_LIMIT,
  );
  const historyTruncated = fetchedHistory.length >= HISTORY_FETCH_LIMIT;
  const history = fetchedHistory.filter(
    (message) => !isSilentReply(message.content),
  );
  let pluginsUsed: string[] = [];
  let canonicalContext: CanonicalSessionContext = {
    summary: null,
    recent_messages: [],
  };
  if (canonicalContextScope && !pluginMemoryBehavior.replacesBuiltInMemory) {
    try {
      canonicalContext = memoryService.getCanonicalContext({
        agentId,
        userId: canonicalContextScope,
        windowSize: 12,
        excludeSessionId: req.sessionId,
      });
      canonicalContext = {
        ...canonicalContext,
        recent_messages: canonicalContext.recent_messages.filter(
          (message) => !isSilentReply(message.content),
        ),
      };
    } catch (err) {
      logger.debug(
        { sessionId: req.sessionId, canonicalContextScope, err },
        'Failed to load canonical session context',
      );
    }
  }
  const canonicalPromptSummary = pluginMemoryBehavior.replacesBuiltInMemory
    ? ''
    : formatCanonicalContextPrompt({
        summary: canonicalContext.summary,
        recentMessages: canonicalContext.recent_messages,
      });
  const pluginRecentMessages = [...history].reverse();
  pluginRecentMessages.push({
    id: 0,
    session_id: req.sessionId,
    user_id: req.userId,
    username: req.username || null,
    role: 'user',
    content: contextRefResult.originalMessage,
    created_at: new Date(startedAt).toISOString(),
  });
  const pluginPromptDetails = memoryPluginManager
    ? await memoryPluginManager.collectPromptContextDetails({
        sessionId: req.sessionId,
        userId: req.userId,
        agentId,
        channelId: req.channelId,
        workspacePath,
        recentMessages: pluginRecentMessages,
      })
    : { sections: [], pluginIds: [] };
  pluginsUsed = pluginPromptDetails.pluginIds;
  const pluginPromptSummary = formatPluginPromptContext(
    pluginPromptDetails.sections,
  );
  const memoryAccessStartedAt = Date.now();
  const memoryContext: BuildMemoryPromptResult =
    pluginMemoryBehavior.replacesBuiltInMemory
      ? {
          semanticRecallAttempted: false,
          promptSummary: null,
          summaryConfidence: null,
          semanticMemories: [],
          citationIndex: [],
        }
      : memoryService.buildPromptMemoryContext({
          session,
          query: effectiveUserTurnContentStripped,
          includeSemanticRecall: !isGoalContinuationSource(source),
          onMemoryAccess: (kind) =>
            emitGatewayToolProgress(
              {
                sessionId: req.sessionId,
                toolName: MEMORY_RECALL_ACTIVITY_TOOL_NAME,
                phase: 'start',
                preview:
                  kind === 'semantic'
                    ? 'Searching semantic memory'
                    : 'Checking memory context',
              },
              { alwaysVisible: true },
            ),
        });
  const sessionSummary = String(session.session_summary || '').trim();
  const summaryIncluded = Boolean(
    sessionSummary && memoryContext.promptSummary?.includes(sessionSummary),
  );
  const { semanticRecallAttempted } = memoryContext;
  const memoryAccess: MemoryAccess | undefined =
    semanticRecallAttempted || summaryIncluded
      ? {
          semanticRecallAttempted,
          summaryIncluded,
          recalledMemories: memoryContext.citationIndex,
        }
      : undefined;
  if (memoryAccess) {
    emitGatewayToolProgress(
      {
        sessionId: req.sessionId,
        toolName: MEMORY_RECALL_ACTIVITY_TOOL_NAME,
        phase: 'finish',
        preview: formatMemoryAccessActivityPreview(memoryAccess),
        durationMs: Date.now() - memoryAccessStartedAt,
      },
      { alwaysVisible: true },
    );
  }
  const mergedSessionSummary = pluginMemoryBehavior.replacesBuiltInMemory
    ? pluginPromptSummary || null
    : [canonicalPromptSummary, memoryContext.promptSummary]
        .filter(
          (value): value is string =>
            typeof value === 'string' && value.trim().length > 0,
        )
        .join('\n\n')
        .trim() || null;
  const fullAutoOperatingContract = isFullAutoEnabled(session)
    ? buildFullAutoOperatingContract(
        session,
        source === 'fullauto' ? 'background' : 'supervised',
      )
    : undefined;
  // Blocks follow the user and client, never the message (owner call,
  // 2026-10-02): a per-turn block changes the tool list and system prompt at
  // the front of the cached prefix. Photo questions dropped their
  // browser_vision block; [MediaContext] steers them to vision_analyze.
  const feed = feedEditionInput(
    session,
    agentId,
    req.userId,
    scopeRun?.blockedTools,
  );
  const blockedTools = blockAppOnlyToolsUnlessApp(
    blockDeviceDataToolUnlessShared(
      feed.blockedTools,
      req.userId,
      req.client === 'mobile',
    ),
    req.client,
  );
  const promptPartDefaults = resolveGatewayPromptPartDefaults(req);
  const earlierAttachments = await buildEarlierAttachmentsPrompt({
    history,
    workspaceRoot: workspacePath,
  });
  const {
    messages,
    skills,
    historyStats,
    promptOverheadTokens,
    explicitSkillInvocation,
    dynamicContext,
  } = buildConversationContext({
    agentId,
    feedHistory: feed.feedHistory,
    ...(scopeRun ? { workspaceDir: scopeRun.workspaceDir } : {}),
    sessionSummary: mergedSessionSummary,
    retrievedContext: pluginMemoryBehavior.replacesBuiltInMemory
      ? null
      : pluginPromptSummary,
    earlierAttachments,
    history,
    historyTruncated,
    currentUserContent: effectiveUserTurnContent,
    promptMode: promptPartDefaults.promptMode,
    includePromptParts: promptPartDefaults.includePromptParts,
    omitPromptParts: promptPartDefaults.omitPromptParts,
    extraSafetyText:
      [
        fullAutoOperatingContract,
        req.instructions?.trim() &&
          `## Operator Instructions\n${req.instructions.trim()}`,
      ]
        .filter(Boolean)
        .join('\n\n') || undefined,
    runtimeInfo: {
      chatbotId,
      ...(req.client ? { client: req.client } : {}),
      ...(req.toolStatus ? { toolStatus: true } : {}),
      model,
      defaultModel: HYBRIDAI_MODEL,
      channel,
      channelType,
      channelId: req.channelId,
      sessionContext,
      workspacePath: workspaceDisplayPath,
      skillWorkspacePath:
        resolveExecutorMode(req.executorModeOverride) === 'host' &&
        workspacePath !== skillWorkspacePath
          ? skillWorkspacePath
          : undefined,
    },
    allowedTools: promptPartDefaults.toolsDisabled ? [] : req.allowedTools,
    blockedTools,
    connectorDirectory: await connectorDirectory,
  });
  let historyStart = 0;
  while (messages[historyStart]?.role === 'system') historyStart += 1;
  recordAuditEvent({
    sessionId: req.sessionId,
    runId,
    event: {
      type: 'context.optimization',
      historyMessagesOriginal: historyStats.originalCount,
      historyMessagesIncluded: historyStats.includedCount,
      historyMessagesDropped: historyStats.droppedCount,
      historyTurnsDropped: historyStats.droppedTurns,
      ...(historyStats.compactedTurns
        ? { historyTurnsWithReducedReplay: historyStats.compactedTurns }
        : {}),
      historyTokensOriginal: historyStats.originalTokens,
      historyTokensIncluded: historyStats.includedTokens,
      historyTokensDropped: historyStats.droppedTokens,
      historyBudgetTokens: historyStats.budgetTokens,
      historyTruncated,
      promptOverheadTokens,
      historyEstimatedTokens: estimateMessageTokens(
        messages.slice(historyStart),
      ),
      canonicalSummaryIncluded:
        !pluginMemoryBehavior.replacesBuiltInMemory &&
        Boolean(canonicalPromptSummary),
      canonicalRecentMessagesIncluded:
        pluginMemoryBehavior.replacesBuiltInMemory
          ? 0
          : canonicalContext.recent_messages.length,
      pluginMemoryReplacement: pluginMemoryBehavior.replacesBuiltInMemory,
      pluginContextSectionsIncluded: pluginPromptDetails.sections.length,
    },
  });
  const skillArgsContext = explicitSkillInvocation
    ? await preprocessContextReferences({
        message: explicitSkillInvocation.args,
        ...contextReferenceOptions,
      })
    : null;
  const expandedUserContent = explicitSkillInvocation
    ? expandResolvedSkillInvocation(
        explicitSkillInvocation,
        skillArgsContext?.message ?? '',
      )
    : effectiveUserTurnContentExpanded;
  const explicitSkillName = explicitSkillInvocation?.skill.name || null;
  const activeSkill = explicitSkillInvocation
    ? {
        name: explicitSkillInvocation.skill.name,
        middleware: explicitSkillInvocation.skill.manifest.middleware,
      }
    : undefined;
  const gallery = workspacePathOverride
    ? undefined
    : prepareChatApps(req, agentId, workspacePath);
  const mediaContext = buildMediaPromptContext(media);
  const views = buildMcpAppPromptContext(req.mcpAppContext);
  const blocks = [expandedUserContent, mediaContext, views, gallery?.prompt];
  let agentUserContent = blocks.filter(Boolean).join('\n\n');
  if (
    shouldInjectBootstrapChatTurnPrompt({
      userContent: agentUserContent,
      promptMode: promptPartDefaults.promptMode,
      startupBootstrapFile:
        startupBootstrapFile === 'BOOTSTRAP.md' ? startupBootstrapFile : null,
    })
  ) {
    agentUserContent = `${buildBootstrapChatTurnPrompt({
      model,
    })}\n\nUser message:\n${agentUserContent}`;
  }
  if (pluginManager?.hasMiddleware('pre_send')) {
    const preSendOutcome = await pluginManager.applyMiddleware('pre_send', {
      sessionId: req.sessionId,
      userId: req.userId,
      agentId,
      channelId: req.channelId,
      model: model || undefined,
      workspacePath,
      messages: [
        ...messages,
        {
          role: 'user',
          content: agentUserContent,
        },
      ],
      userContent: agentUserContent,
      skill: activeSkill,
    });
    for (const event of preSendOutcome.events) {
      if (event.action === 'allow') continue;
      logger.info(
        {
          sessionId: req.sessionId,
          agentId,
          middlewareId: event.skillId,
          action: event.action,
          reason: event.reason,
        },
        'Plugin pre-send middleware adjusted turn',
      );
    }
    if (preSendOutcome.blocked) {
      const storedUserContent = buildStoredUserTurnContent(
        userTurnContent,
        media,
      );
      const resultText =
        preSendOutcome.resultText || 'Message blocked by pre-send middleware.';
      const storedTurn = recordSuccessfulTurn({
        sessionId: req.sessionId,
        agentId,
        chatbotId,
        enableRag,
        model,
        channelId: req.channelId,
        promptMode: req.promptMode,
        runId,
        turnIndex,
        userId: req.userId,
        username: req.username,
        canonicalScopeId: canonicalContextScope,
        userContent: storedUserContent,
        userMedia: media,
        userSource: userTurnSource(req),
        resultText,
        toolExecutions: [],
        startedAt,
        replaceBuiltInMemory: pluginMemoryBehavior.replacesBuiltInMemory,
        dryRun: req.dryRun,
      });
      const result: GatewayChatResult = {
        status: 'success',
        result: resultText,
        messageRole: 'assistant',
        toolsUsed: [],
        pluginsUsed,
        agentId,
        model,
        provider,
        assistantPresentation:
          getGatewayAssistantPresentationForMessageAgent(agentId),
        userMessageId: storedTurn.userMessageId,
        assistantMessageId: storedTurn.assistantMessageId,
      };
      await continueGoalAfterResult(result);
      return attachSessionIdentity(result);
    }
    agentUserContent = preSendOutcome.userContent;
  }
  logger.debug(
    {
      ...debugMeta,
      durationMs: Date.now() - startedAt,
      historyMessages: history.length,
      promptMessages: messages.length + 1,
      skillsLoaded: skills.length,
      blockedTools: blockedTools || [],
      scheduledTaskHistoryCount: historyStats.includedCount,
    },
    'Gateway chat context prepared',
  );
  messages.push({
    role: 'user',
    content: agentUserContent,
  });
  const requestMessages = isGatewayRequestLoggingEnabled()
    ? messages.slice()
    : null;

  let agentStage:
    | 'pre-agent'
    | 'awaiting-agent-output'
    | 'processing-agent-output' = 'pre-agent';
  let hatchingCompletion: BootstrapHatchingTurnResult | null = null;
  const observedToolCalls: ErrorTurnToolRecord[] = [];
  let delegationAcknowledgement: string | null = null;
  let turnPersisted = false;
  const recordPendingHatchingTerminalAudit = (): void => {
    recordBootstrapHatchingTerminalAudit({
      audit: onboardingAuditContext,
      result: hatchingCompletion,
    });
    hatchingCompletion = null;
  };

  // The agent's `device_data` call names the session the agent runs in: the
  // one this turn resolved to, not always the one the request named.
  const endDeviceDataTurn = beginDeviceDataTurn(
    req.executionSessionId || req.sessionId,
    req.userId,
    undefined,
    req.operatorId,
  );
  try {
    const scheduledTaskCount =
      listManageableScheduledTasks(session).tasks.length;
    beginTurnCheckpoint({
      ...req,
      ...scopeRunAgentParams(scopeRun),
      agentId,
      runId,
      workspacePath,
      workerSessionId: req.executionSessionId || req.sessionId,
      userContent: buildStoredUserTurnContent(userTurnContent, media),
      userMedia: media,
      userDynamicContext: dynamicContext,
      userSource: userTurnSource(req),
    });
    let firstTextDeltaMs: number | null = null;
    const tail = new TurnTailTimer();
    const replyFetches = new ReplyFetchGuard(messages, (text) =>
      req.onTextDelta?.(text),
    );
    const onTextDelta = (delta: string): void => {
      if (delta) tail.noteTextDelta();
      if (firstTextDeltaMs == null && delta) {
        firstTextDeltaMs = Date.now() - startedAt;
        logger.debug(
          {
            ...debugMeta,
            firstTextDeltaMs,
            firstDeltaChars: delta.length,
          },
          'Gateway chat emitted first text delta',
        );
      }
      if (!outputGuardActive) replyFetches.push(delta);
    };
    const emitTextDeltas =
      req.onTextDelta && !outputGuardActive ? onTextDelta : undefined;
    // Gate thinking by the session show mode, mirroring `shouldEmitTools`, so a
    // session that hides thinking neither streams nor persists it into the
    // activity trace (the web streaming handler only records what it receives).
    const emitThinkingDeltas =
      req.onThinkingDelta && shouldEmitThinking
        ? (delta: string): void => req.onThinkingDelta?.(delta)
        : undefined;
    const onToolProgress = (event: ToolProgressEvent): void => {
      trackObservedToolCall(observedToolCalls, event);
      replyFetches.noteToolProgress(event);
      emitGatewayToolProgress(event);
    };
    const onApprovalProgress = (approval: PendingApproval): void => {
      logger.debug(
        {
          ...debugMeta,
          approvalId: approval.approvalId,
          approvalIntent: approval.intent,
          approvalReason: approval.reason,
          sinceStartMs: Date.now() - startedAt,
        },
        'Gateway approval progress',
      );
      req.onApprovalProgress?.(approval);
    };
    logger.debug(
      {
        ...debugMeta,
        scheduledTaskCount,
      },
      'Gateway chat invoking agent',
    );
    recordAuditEvent({
      sessionId: req.sessionId,
      runId,
      event: {
        type: 'agent.start',
        provider,
        model,
        scheduledTaskCount,
        promptMessages: messages.length,
        systemPrompt: readSystemPromptMessage(messages),
        dynamicContext: readDynamicContextMessage(messages),
      },
    });
    if (pluginManager) {
      await pluginManager.notifyBeforeAgentStart({
        sessionId: req.sessionId,
        userId: req.userId,
        agentId,
        channelId: req.channelId,
        model: model || undefined,
      });
    }
    const connectorReply = await resolveConnectorApprovalReply(
      req,
      messages,
      model || '',
      agentId,
      runId,
      activeGatewayRequest.signal,
    );
    agentStage = 'awaiting-agent-output';
    const invokeAgent = (params: {
      model: string;
      chatbotId: string;
      onTextDelta?: (delta: string) => void;
      onThinkingDelta?: (delta: string) => void;
      onToolProgress?: (event: ToolProgressEvent) => void;
      onApprovalProgress?: (approval: PendingApproval) => void;
    }) =>
      runAgent({
        sessionId: req.executionSessionId || req.sessionId,
        ...(req.promptCacheKey ? { promptCacheKey: req.promptCacheKey } : {}),
        runId,
        messages,
        chatbotId: params.chatbotId,
        enableRag,
        executorModeOverride: req.executorModeOverride,
        routedModel: Boolean(tierRoutingLadder?.enabled || explicitModelPinned),
        model: params.model,
        reasoningEffort: req.reasoningEffort,
        agentId,
        addressEnvelope: req.addressEnvelope,
        workspacePathOverride,
        workspaceDisplayRootOverride: req.workspaceDisplayRootOverride,
        runtimeScope: scopeRunAgentParams(scopeRun).runtimeScope,
        skipContainerSystemPrompt: promptPartDefaults.promptMode === 'none',
        maxTokens: req.maxTokens,
        maxWallClockMs: req.maxWallClockMs,
        executionDeadlineAtMs: activeGatewayRequest.executionDeadlineAtMs,
        inactivityTimeoutMs: req.inactivityTimeoutMs,
        bashProxy: req.bashProxy,
        channelId: req.channelId,
        client: req.client,
        mcpApps: req.mcpApps,
        browserProvider: resolveTurnBrowserProvider(req.client),
        ralphMaxIterations: resolveSessionRalphIterations(session),
        approvalMode,
        dryRun: req.dryRun,
        ...approvalReplyContext(req, userTurnContent),
        approvalReplyDecision: connectorReply,
        fullAutoNeverApproveTools: neverAutoApproveTools,
        scheduleSideEffectsEnabled: !isGoalContinuationSource(source),
        background: isGoalContinuationSource(source),
        skillCatalog: buildEligibleSkillCatalog(skills),
        allowedTools: promptPartDefaults.toolsDisabled ? [] : req.allowedTools,
        toolCallLimits: req.toolCallLimits,
        blockedTools,
        onTextDelta: params.onTextDelta,
        onThinkingDelta: params.onThinkingDelta,
        onToolProgress: params.onToolProgress,
        onApprovalProgress: params.onApprovalProgress,
        abortSignal: activeGatewayRequest.signal,
        media,
        readableMediaPaths: collectEarlierAttachments(history).map(
          (item) => item.path,
        ),
        audioTranscriptsPrepended: audioPrelude.transcripts.length > 0,
        pluginTools:
          pluginManager?.getToolDefinitions(
            req.executionSessionId || req.sessionId,
          ) ?? [],
        escalationTarget: resolveAgentEscalationTarget(resolvedAgent.id),
        steerInbox,
      });
    let routingAttempts: ModelRoutingAttempt[] | null = null;
    const executionStartedAt = Date.now();
    let output: ContainerOutput;
    // The full model can stream immediately. A backup can only take over
    // until the first live delta or tool, before anything has been shown.
    const streamFullModel =
      unifiedRoutingReason === 'flavour' &&
      tierRoutingLadder?.startIndex ===
        (tierRoutingLadder?.tiers.length ?? 0) - 1;
    if (
      tierRoutingLadder?.enabled &&
      !tierRoutingLadder.exhausted &&
      (!streamFullModel ||
        tierRoutingLadder.tiers[tierRoutingLadder.startIndex].models.length > 1)
    ) {
      const bufferedEvents = new WeakMap<
        ContainerOutput,
        {
          text: string[];
          thinking: string[];
          approvals: PendingApproval[];
          chatbotId: string;
        }
      >();
      setRoutingTraceMode(
        unifiedRoutingReason === 'flavour' || routingConfig.concierge.model
          ? 'concierge'
          : 'tiered',
        unifiedRoutingReason,
      );
      const routed = await executeModelRouting({
        ladder: tierRoutingLadder,
        agentId,
        chatbotId,
        onEscalation: (event) => {
          recordAuditEvent({
            sessionId: req.sessionId,
            runId,
            event: { type: 'route.escalated', ...event },
          });
        },
        invoke: async (runtime, routedModel, markCommitted) => {
          startRoutingTraceAttempt(routedModel);
          const buffered = {
            text: [] as string[],
            thinking: [] as string[],
            approvals: [] as PendingApproval[],
            chatbotId: runtime.chatbotId || chatbotId,
          };
          const attemptOutput = await invokeAgent({
            model: routedModel,
            chatbotId: runtime.chatbotId || chatbotId,
            onTextDelta: (delta) => {
              if (streamFullModel && emitTextDeltas) {
                if (delta) markCommitted();
                emitTextDeltas(delta);
              } else buffered.text.push(delta);
            },
            onThinkingDelta: (delta) => {
              if (streamFullModel && emitThinkingDeltas) {
                if (delta) markCommitted();
                emitThinkingDeltas(delta);
              } else buffered.thinking.push(delta);
            },
            // Reporting a tool makes this attempt final, so tools stream live.
            onToolProgress: (event) => {
              markCommitted();
              onToolProgress(event);
            },
            onApprovalProgress: (approval) => buffered.approvals.push(approval),
          });
          bufferedEvents.set(attemptOutput, buffered);
          return attemptOutput;
        },
      });
      output = routed.output;
      model = routed.model;
      provider = resolveModelProvider(model);
      routingAttempts = routed.attempts;
      const finalEvents = bufferedEvents.get(output);
      chatbotId = finalEvents?.chatbotId || chatbotId;
      for (const delta of finalEvents?.text || []) emitTextDeltas?.(delta);
      for (const delta of finalEvents?.thinking || []) {
        emitThinkingDeltas?.(delta);
      }
      for (const approval of finalEvents?.approvals || []) {
        onApprovalProgress(approval);
      }
      if (
        (routed.escalated ||
          (manuallyEscalatedRouting && output.status === 'success')) &&
        routingConfig.enabled &&
        routingConfig.escalationStickyTurns
      ) {
        setStickyModelRoutingTier(
          req.sessionId,
          routed.tier,
          getRuntimeConfig().routing.escalationStickyTurns,
        );
      }
    } else {
      startRoutingTraceAttempt(model);
      output = await invokeAgent({
        model,
        chatbotId,
        onTextDelta: emitTextDeltas,
        onThinkingDelta: emitThinkingDeltas,
        onToolProgress,
        onApprovalProgress,
      });
    }
    replyFetches.finish(output.toolExecutions);
    const executionDurationMs = Date.now() - executionStartedAt;
    tail.mark('agentReturn');
    // The shadow call runs alongside execution, never before dispatch. Settle it
    // before final accounting so comparison usage stays attached to this turn.
    await shadowCompletion;
    tail.mark('shadowCall');
    agentStage = 'processing-agent-output';
    // A reply that beat the stop still starts its delegations.
    const interrupted =
      output.status === 'error' && activeGatewayRequest.signal.aborted;
    if (interrupted) output = dropInterruptedDelegations(output);
    const storedUserContent = buildStoredUserTurnContent(
      userTurnContent,
      media,
    );
    const steerNotes = steerInbox?.shownNotes(output.steerNoteIds) ?? [];
    const toolExecutions = output.toolExecutions || [];
    hatchingCompletion = recordBootstrapHatchingTurnResult({
      agentId,
      bootstrapFile: req.dryRun ? null : startupBootstrapFile,
      toolExecutions,
      turnSucceeded: output.status === 'success',
    });
    if (hatchingCompletion) {
      logger.info(
        {
          sessionId: req.sessionId,
          agentId,
          completed: hatchingCompletion.completed,
          updated: hatchingCompletion.updated,
          reason: hatchingCompletion.reason,
          turnsWithoutMessage: hatchingCompletion.turnsWithoutMessage,
        },
        'Processed hatching completion signal',
      );
    }
    await rememberConnectorApproval(req, output);
    recordApprovalReply(req.sessionId, runId, output);
    await rememberChatApprovalDecision(
      req.sessionId,
      req.userId,
      output.approvalReply,
    );
    await routeEscalationApproval({
      approval: output.pendingApproval,
      agentId: resolvedAgent.id,
      currentChannelId: req.channelId,
      sessionId: req.sessionId,
      runId,
      onProactiveMessage: req.onProactiveMessage,
    });
    tail.mark('escalationRouting');
    const observedSkillName = resolveObservedSkillName({
      explicitSkillName,
      toolExecutions,
      skills,
    });
    persistSpeechTranscriptsToScopedMemory({
      sessionId: req.sessionId,
      skillName: observedSkillName,
      toolExecutions,
    });
    emitDiagramRuntimeEventsForToolExecutions({
      sessionId: req.sessionId,
      runId,
      toolExecutions,
    });
    emitToolExecutionAuditEvents({
      sessionId: req.sessionId,
      runId,
      toolExecutions,
    });
    let costUsd = 0;
    if (!routingAttempts) {
      const usagePayload = buildTokenUsageAuditPayload(
        messages,
        output.result,
        output.tokenUsage,
      );
      recordAuditEvent({
        sessionId: req.sessionId,
        runId,
        event: {
          type: 'model.usage',
          provider,
          model,
          durationMs: Date.now() - startedAt,
          toolCallCount: toolExecutions.length,
          ...usagePayload,
        },
      });
      costUsd = await resolveUsageCostUsdAfterMetadataRefresh({
        model,
        tokenUsage: output.tokenUsage,
        usage: usagePayload,
      });
      recordWorkerRoutingLatency(model, executionDurationMs, output);
      finishRoutingTraceAttempt({
        model,
        status: output.status === 'success' ? 'success' : 'error',
        durationMs: executionDurationMs,
        inputTokens: firstNumber([usagePayload.promptTokens]) ?? undefined,
        outputTokens: firstNumber([usagePayload.completionTokens]) ?? undefined,
        totalTokens: firstNumber([usagePayload.totalTokens]) ?? undefined,
        ...readCacheTokenUsage(output.tokenUsage),
        tokensEstimated: !output.tokenUsage?.apiUsageAvailable,
        costUsd: extractExplicitUsageCostUsd(output.tokenUsage) ?? undefined,
        costSource: explicitUsageCostSource(output.tokenUsage),
        modelCalls: firstNumber([usagePayload.modelCalls]) ?? undefined,
      });
      enqueueTokenUsage({
        ...usageAttribution,
        sessionId: req.sessionId,
        agentId,
        model,
        inputTokens: firstNumber([usagePayload.promptTokens]) || 0,
        outputTokens: firstNumber([usagePayload.completionTokens]) || 0,
        totalTokens: firstNumber([usagePayload.totalTokens]) || 0,
        ...readCacheTokenUsage(output.tokenUsage),
        toolCalls: toolExecutions.length,
        costUsd,
        auditRunId: runId,
      });
    } else {
      for (let index = 0; index < routingAttempts.length; index += 1) {
        const attempt = routingAttempts[index];
        const attemptToolExecutions = attempt.output.toolExecutions || [];
        recordWorkerRoutingLatency(
          attempt.model,
          attempt.durationMs,
          attempt.output,
        );
        const usagePayload = buildTokenUsageAuditPayload(
          messages,
          attempt.output.result,
          attempt.output.tokenUsage,
        );
        const routeZone = getModelCatalogMetadata(attempt.model).zone;
        recordAuditEvent({
          sessionId: req.sessionId,
          runId,
          event: {
            type: 'model.usage',
            provider: resolveModelProvider(attempt.model),
            model: attempt.model,
            durationMs: attempt.durationMs,
            toolCallCount: attemptToolExecutions.length,
            routeTier: attempt.tier,
            routeZone,
            routeReason: attempt.routeReason,
            escalated: attempt.escalated,
            ...usagePayload,
          },
        });
        const attemptCostUsd = await resolveUsageCostUsdAfterMetadataRefresh({
          model: attempt.model,
          tokenUsage: attempt.output.tokenUsage,
          usage: usagePayload,
        });
        if (index === routingAttempts.length - 1) costUsd = attemptCostUsd;
        finishRoutingTraceAttempt({
          model: attempt.model,
          status: attempt.output.status === 'success' ? 'success' : 'error',
          durationMs: attempt.durationMs,
          reason: attempt.routeReason,
          tier: attempt.tier,
          inputTokens: firstNumber([usagePayload.promptTokens]) ?? undefined,
          outputTokens:
            firstNumber([usagePayload.completionTokens]) ?? undefined,
          totalTokens: firstNumber([usagePayload.totalTokens]) ?? undefined,
          ...readCacheTokenUsage(attempt.output.tokenUsage),
          tokensEstimated: !attempt.output.tokenUsage?.apiUsageAvailable,
          costUsd:
            extractExplicitUsageCostUsd(attempt.output.tokenUsage) ?? undefined,
          costSource: explicitUsageCostSource(attempt.output.tokenUsage),
          modelCalls: firstNumber([usagePayload.modelCalls]) ?? undefined,
        });
        enqueueTokenUsage({
          ...usageAttribution,
          sessionId: req.sessionId,
          agentId,
          model: attempt.model,
          inputTokens: firstNumber([usagePayload.promptTokens]) || 0,
          outputTokens: firstNumber([usagePayload.completionTokens]) || 0,
          totalTokens: firstNumber([usagePayload.totalTokens]) || 0,
          ...readCacheTokenUsage(attempt.output.tokenUsage),
          toolCalls: attemptToolExecutions.length,
          costUsd: attemptCostUsd,
          auditRunId: runId,
          routeTier: attempt.tier,
          routeZone,
          routeReason: attempt.routeReason,
          escalated: attempt.escalated,
        });
      }
    }
    await recordWorkerAuxiliaryUsage({
      ...usageAttribution,
      sessionId: req.sessionId,
      agentId,
      auditRunId: runId,
      usages: (routingAttempts ?? [{ output }]).map(
        (attempt) => attempt.output.tokenUsage,
      ),
    });
    tail.mark('usageAccounting');
    for (const event of buildMediaGenerationUsageEvents({
      sessionId: req.sessionId,
      agentId,
      auditRunId: runId,
      toolExecutions,
    })) {
      enqueueTokenUsage({ ...event, ...usageAttribution });
    }
    if (observedSkillName && !req.dryRun) {
      try {
        recordSkillExecution({
          skillName: observedSkillName,
          sessionId: req.sessionId,
          runId,
          toolExecutions,
          outcome: deriveSkillExecutionOutcome({
            outputStatus: output.status,
            toolExecutions,
          }),
          durationMs: Date.now() - startedAt,
          model,
          tokenUsage: output.tokenUsage,
          costUsd,
          agentId,
          input: storedUserContent,
          output: {
            status: output.status,
            result: output.result,
          },
          errorDetail: output.error,
        });
      } catch (error) {
        logger.warn(
          { sessionId: req.sessionId, skillName: observedSkillName, error },
          'Failed to record skill execution observation',
        );
      }
    }

    tail.mark('skillObservation');
    const parentDepth = extractDelegationDepth(req.sessionId);
    let acceptedDelegations = 0;
    const acceptedDelegationPlans: NonNullable<
      ReturnType<typeof normalizeDelegationEffect>['plan']
    >[] = [];
    const sideEffectNotices: string[] = [];
    // Delegate runs are ordinary turns, so a dry run starts none.
    if (req.dryRun) delete output.sideEffects;
    processSideEffects(output, req.sessionId, req.channelId, {
      onDelegation: (effect) => {
        const normalized = normalizeDelegationEffect(effect, model);
        if (!normalized.plan) {
          logger.warn(
            {
              sessionId: req.sessionId,
              error: normalized.error || 'unknown',
              effect,
            },
            'Delegation skipped — invalid payload',
          );
          sideEffectNotices.push(
            `Delegation was not started: ${normalized.error || 'invalid payload'}.`,
          );
          return;
        }

        const childDepth = parentDepth + 1;
        if (childDepth > PROACTIVE_DELEGATION_MAX_DEPTH) {
          logger.info(
            {
              sessionId: req.sessionId,
              childDepth,
              maxDepth: PROACTIVE_DELEGATION_MAX_DEPTH,
            },
            'Delegation skipped — depth limit reached',
          );
          sideEffectNotices.push(
            `Delegation was not started: nesting depth limit (${PROACTIVE_DELEGATION_MAX_DEPTH}) reached.`,
          );
          return;
        }

        const requestedRuns = normalized.plan.tasks.length;
        if (
          acceptedDelegations + requestedRuns >
          PROACTIVE_DELEGATION_MAX_PER_TURN
        ) {
          logger.info(
            {
              sessionId: req.sessionId,
              limit: PROACTIVE_DELEGATION_MAX_PER_TURN,
              requestedRuns,
              acceptedDelegations,
            },
            'Delegation skipped — per-turn limit reached',
          );
          sideEffectNotices.push(
            `Delegation of ${requestedRuns} task${requestedRuns === 1 ? '' : 's'} was not started: per-turn limit of ${PROACTIVE_DELEGATION_MAX_PER_TURN} delegate runs reached.`,
          );
          return;
        }
        acceptedDelegations += requestedRuns;
        acceptedDelegationPlans.push(normalized.plan);
      },
      onError: (message) => {
        sideEffectNotices.push(message);
      },
    });
    const sideEffectNotice = formatSideEffectNotice(sideEffectNotices);
    const ackText =
      acceptedDelegations > 0
        ? `Started ${acceptedDelegations} delegate ${acceptedDelegations === 1 ? 'job' : 'jobs'}. I'll follow up when they finish.${sideEffectNotice ? ` ${sideEffectNotice}` : ''}`
        : null;
    const delegationDescriptor =
      acceptedDelegationPlans.length > 0
        ? enqueueDelegationBatchFromSideEffects({
            plans: acceptedDelegationPlans,
            executionDeadlineAtMs: activeGatewayRequest.executionDeadlineAtMs,
            fileWriteGuardSessionId:
              output.fileWriteGuardSessionId ??
              req.executionSessionId ??
              req.sessionId,
            fileWriteGuardUserPrompt: output.fileWriteGuardUserPrompt,
            parentSessionId: req.sessionId,
            channelId: req.channelId,
            chatbotId,
            enableRag,
            agentId,
            parentModel: model,
            workspaceOverrides: {
              workspacePathOverride,
              workspaceDisplayRootOverride: req.workspaceDisplayRootOverride,
            },
            onProactiveMessage: req.onProactiveMessage,
            parentDepth,
            runParentTurn: ({ content, onTextDelta, executionDeadlineAtMs }) =>
              handleGatewayMessage({
                sessionId: req.sessionId,
                guildId: req.guildId,
                channelId: req.channelId,
                userId: req.userId,
                username: req.username,
                content,
                agentId,
                chatbotId,
                model,
                enableRag,
                onTextDelta,
                onProactiveMessage: req.onProactiveMessage,
                source: DELEGATION_RESULTS_SOURCE,
                executionDeadlineAtMs,
                workspacePathOverride,
                workspaceDisplayRootOverride: req.workspaceDisplayRootOverride,
              }),
            publicId: req.delegationPublicId,
            ackText: ackText || '',
          })
        : null;
    delegationAcknowledgement = delegationDescriptor ? ackText : null;
    tail.mark('sideEffects');

    promoteWorkspaceSkills(workspacePath);
    tail.mark('promoteWorkspaceSkills');

    if (output.status === 'error') {
      const agentErrorText = output.error || 'Unknown agent error.';
      // The chat is told in plain words; the records keep the provider's.
      const credit =
        provider === 'hybridai' ? outOfCredit(agentErrorText) : null;
      const durationMs = Date.now() - startedAt;
      logger.warn(
        {
          ...debugMeta,
          durationMs,
          toolCallCount: toolExecutions.length,
          firstTextDeltaMs,
          artifactCount: output.artifacts?.length || 0,
          agentError: agentErrorText,
        },
        'Gateway chat completed with agent error',
      );
      recordAuditEvent({
        sessionId: req.sessionId,
        runId,
        event: {
          type: 'error',
          errorType: 'agent',
          message: agentErrorText,
          recoverable: true,
          stage: agentStage,
        },
      });
      recordPendingHatchingTerminalAudit();
      const storedErrorTurn = recordErrorTurn({
        runId,
        sessionId: req.sessionId,
        agentId,
        channelId: req.channelId,
        userId: req.userId,
        username: req.username,
        canonicalScopeId: canonicalContextScope,
        userContent: storedUserContent,
        userMedia: media,
        userSource: userTurnSource(req),
        userDynamicContext: dynamicContext,
        steerNotes,
        error: agentErrorText,
        toolHistory: output.toolHistory,
        toolHistoryForReplay: output.toolHistoryForReplay,
        tools:
          toolExecutions.length > 0
            ? errorTurnToolsFromExecutions(toolExecutions)
            : observedToolCalls,
        delegationAcknowledgement,
        replaceBuiltInMemory: pluginMemoryBehavior.replacesBuiltInMemory,
        dryRun: req.dryRun,
      });
      turnPersisted = true;
      recordAuditEvent({
        sessionId: req.sessionId,
        runId,
        event: {
          type: 'turn.end',
          turnIndex,
          finishReason: 'error',
          assistantMessageId: storedErrorTurn.assistantMessageId,
          ...errorTurnToolSummary(toolExecutions, observedToolCalls),
        },
      });
      recordAuditEvent({
        sessionId: req.sessionId,
        runId,
        event: {
          type: 'session.end',
          reason: 'error',
          stats: {
            userMessages: 1,
            assistantMessages: 1,
            toolCalls: toolExecutions.length,
            durationMs,
          },
        },
      });
      if (requestMessages !== null) {
        maybeRecordGatewayRequestLog({
          sessionId: req.sessionId,
          model,
          chatbotId,
          messages: requestMessages,
          status: 'error',
          error: agentErrorText,
          toolExecutions,
          toolsUsed: output.toolsUsed || [],
          durationMs,
        });
      }
      const result: GatewayChatResult = {
        status: 'error',
        result: null,
        toolsUsed: output.toolsUsed || [],
        pluginsUsed,
        skillUsed: observedSkillName ?? undefined,
        agentId,
        model,
        provider,
        memoryAccess,
        artifacts: output.artifacts,
        toolExecutions,
        tokenUsage: output.tokenUsage,
        error: credit
          ? outOfCreditReply(credit, readUserTimezone(agentId))
          : agentErrorText,
        errorCode: output.errorCode,
        userMessageId: storedErrorTurn.userMessageId,
        assistantMessageId: storedErrorTurn.assistantMessageId,
        ...receiptOf(toolExecutions),
      };
      if (!isExpectedChatError(agentErrorText, interrupted)) {
        captureGatewayChatResultError({
          message: agentErrorText,
          errorType: 'agent',
          sessionId: req.sessionId,
          channelId: req.channelId,
          agentId,
          model,
          provider,
          runId,
          turnIndex,
          source,
          stage: agentStage,
          durationMs,
          toolCallCount: toolExecutions.length,
        });
      }
      await continueGoalAfterResult(result);
      return attachSessionIdentity(result);
    }

    const emailDraft = turnEmailDraft(toolExecutions);
    const estimated = takeTaskCostEstimate(req.sessionId);
    const costEstimate = toolExecutions.some(
      (execution) =>
        execution.name === 'estimate_cost' &&
        !execution.isError &&
        !execution.blocked,
    )
      ? estimated
      : undefined;
    const agentResultText =
      output.result ||
      (emailDraft ? '' : buildEmptyAgentResponseFallback(output.artifacts));
    const rawResultText =
      delegationAcknowledgement ||
      (sideEffectNotice
        ? `${agentResultText}\n\n${sideEffectNotice}`
        : agentResultText);
    const unnormalizedResultText = rawResultText;
    const normalizedResult = normalizeSilentMessageSendReply(
      {
        status: 'success',
        result: unnormalizedResultText,
        toolsUsed: output.toolsUsed || [],
        outputPresentation: output.outputPresentation,
        toolExecutions,
      },
      { allowSilentReply: req.allowSilentReply },
    );
    let resultText = String(normalizedResult.result || unnormalizedResultText);
    if (pluginManager?.hasOutputGuards()) {
      try {
        const guardOutcome = await pluginManager.applyOutputGuards({
          sessionId: req.sessionId,
          userId: req.userId,
          agentId,
          channelId: req.channelId,
          model: model || undefined,
          workspacePath,
          messages: [...messages, { role: 'assistant', content: resultText }],
          userContent: storedUserContent,
          resultText,
          toolExecutions,
          skill: activeSkill,
        });
        if (guardOutcome.events.length > 0) {
          for (const event of guardOutcome.events) {
            if (event.action === 'allow') continue;
            logger.info(
              {
                sessionId: req.sessionId,
                agentId,
                pluginId: event.pluginId,
                guardId: event.guardId,
                action: event.action,
                reason: event.reason,
              },
              'Plugin output guard adjusted response',
            );
          }
          resultText = guardOutcome.resultText || resultText;
        }
      } catch (error) {
        logger.warn(
          { sessionId: req.sessionId, agentId, error },
          'Plugin output guard pipeline failed; allowing original output',
        );
      }
    }
    resultText = replyFetches.rewrite(resultText);
    tail.mark('outputGuards');
    const memoryCitations = extractMemoryCitations(
      resultText,
      memoryContext.citationIndex,
    );
    if (memoryCitations.length > 0) {
      output.memoryCitations = memoryCitations;
    }
    output.artifacts = recoverGeneratedMediaArtifactsFromResultText({
      resultText,
      workspacePath,
      artifacts: output.artifacts,
      toolExecutions,
    });
    const captured = gallery?.finish?.(resultText, output);
    if (captured) resultText = captured.text;
    const durationMs = Date.now() - startedAt;
    logger.debug(
      {
        ...debugMeta,
        durationMs,
        toolCallCount: toolExecutions.length,
        firstTextDeltaMs,
        artifactCount: output.artifacts?.length || 0,
      },
      'Gateway chat completed successfully',
    );
    const shown = isSilentReply(resultText)
      ? { content: resultText }
      : replyWithEmailDraft(resultText, emailDraft);
    resultText = shown.content;
    const storedTurn = recordSuccessfulTurn({
      sessionId: req.sessionId,
      agentId,
      chatbotId,
      enableRag,
      model,
      channelId: req.channelId,
      promptMode: req.promptMode,
      runId,
      turnIndex,
      userId: req.userId,
      username: req.username,
      canonicalScopeId: canonicalContextScope,
      userContent: storedUserContent,
      userMedia: media,
      userSource: userTurnSource(req),
      userDynamicContext: dynamicContext,
      steerNotes,
      resultText,
      artifacts: output.artifacts,
      toolHistory: output.toolHistory,
      toolHistoryForReplay: output.toolHistoryForReplay,
      toolExecutions,
      startedAt,
      replaceBuiltInMemory: pluginMemoryBehavior.replacesBuiltInMemory,
      dryRun: req.dryRun,
      promptOverheadTokens,
    });
    turnPersisted = true;
    if (shown.emailDraft && !req.dryRun) {
      storeEmailDraft(
        req.sessionId,
        storedTurn.assistantMessageId,
        shown.emailDraft,
      );
    }
    tail.mark('storeTurn');
    if (onboardingAuditContext) {
      recordBootstrapOnboardingAssistantMessage(onboardingAuditContext, {
        turnIndex,
        assistantMessageId: storedTurn.assistantMessageId,
        messageChars: resultText.length,
        toolCallCount: toolExecutions.length,
        messageRole: output.pendingApproval ? 'approval' : 'assistant',
      });
      recordPendingHatchingTerminalAudit();
    }
    const storedTurnMessages = buildStoredTurnMessages({
      sessionId: req.sessionId,
      userId: req.userId,
      username: req.username,
      userContent: storedUserContent,
      resultText,
    });
    if (memoryPluginManager && !req.dryRun) {
      await memoryPluginManager.notifyMemoryWrites({
        sessionId: req.sessionId,
        agentId,
        channelId: req.channelId,
        toolExecutions,
      });
      void memoryPluginManager
        .notifyTurnComplete({
          sessionId: req.sessionId,
          userId: req.userId,
          agentId,
          workspacePath,
          messages: storedTurnMessages,
        })
        .catch((error) => {
          logger.warn(
            { sessionId: req.sessionId, agentId, error },
            'Plugin turn-complete hooks failed',
          );
        });
    }
    if (pluginManager && !req.dryRun) {
      void pluginManager
        .notifyAgentEnd({
          sessionId: req.sessionId,
          userId: req.userId,
          agentId,
          channelId: req.channelId,
          messages: storedTurnMessages,
          resultText,
          toolNames: toolExecutions.map((execution) => execution.name),
          model: model || undefined,
          durationMs: Date.now() - startedAt,
          tokenUsage: output.tokenUsage
            ? {
                promptTokens: output.tokenUsage.apiUsageAvailable
                  ? output.tokenUsage.apiPromptTokens
                  : output.tokenUsage.estimatedPromptTokens,
                completionTokens: output.tokenUsage.apiUsageAvailable
                  ? output.tokenUsage.apiCompletionTokens
                  : output.tokenUsage.estimatedCompletionTokens,
                totalTokens: output.tokenUsage.apiUsageAvailable
                  ? output.tokenUsage.apiTotalTokens
                  : output.tokenUsage.estimatedTotalTokens,
                modelCalls: output.tokenUsage.modelCalls,
              }
            : undefined,
        })
        .catch((error) => {
          logger.warn(
            { sessionId: req.sessionId, agentId, error },
            'Plugin agent-end hooks failed',
          );
        });
    }

    tail.mark('pluginMemoryHooks');
    const sessionTitle = titleRequest?.readyTitle();
    const result: GatewayChatResult = {
      status: 'success',
      result: resultText,
      messageRole: output.pendingApproval ? 'approval' : 'assistant',
      toolsUsed: output.toolsUsed || [],
      outputPresentation: normalizedResult.outputPresentation,
      pluginsUsed,
      skillUsed: observedSkillName ?? undefined,
      agentId,
      addressEnvelope: req.addressEnvelope,
      ...(delegationDescriptor
        ? {
            delegation: {
              id: delegationDescriptor.publicId,
              status: 'queued' as const,
            },
          }
        : {}),
      model,
      provider,
      memoryAccess,
      memoryCitations: output.memoryCitations,
      ...(captured ? { apps: captured.apps } : {}),
      artifacts: output.artifacts,
      toolExecutions,
      pendingApproval: output.pendingApproval,
      tokenUsage: output.tokenUsage,
      approvalReply: output.approvalReply,
      effectiveUserPrompt: output.effectiveUserPrompt,
      assistantPresentation:
        getGatewayAssistantPresentationForMessageAgent(agentId),
      userMessageId: storedTurn.userMessageId,
      assistantMessageId: storedTurn.assistantMessageId,
      ...(shown.emailDraft ? { emailDraft: shown.emailDraft } : {}),
      ...(costEstimate ? { costEstimate } : {}),
      ...receiptOf(toolExecutions),
      ...(sessionTitle ? { sessionTitle } : {}),
    };
    maybeScheduleFullAutoAfterSuccess({ session, req, result });
    await continueGoalAfterResult(result);
    tail.mark('postTurn');
    titleRequest?.persist();
    if (requestMessages !== null) {
      maybeRecordGatewayRequestLog({
        sessionId: req.sessionId,
        model,
        chatbotId,
        messages: requestMessages,
        status: 'success',
        response: resultText,
        toolExecutions,
        toolsUsed: output.toolsUsed || [],
        durationMs,
      });
    }
    tail.mark('finish');
    tail.log(
      { ...debugMeta, toolCallCount: toolExecutions.length },
      'Gateway chat turn tail timing',
    );
    return attachSessionIdentity(result);
  } catch (err) {
    const errorMsg = errorMessage(err);
    const durationMs = Date.now() - startedAt;
    logAudit('error', req.sessionId, { error: errorMsg }, durationMs);
    logger.error(
      {
        ...debugMeta,
        durationMs,
        stage: agentStage,
        err,
      },
      'Gateway message handling failed',
    );
    recordAuditEvent({
      sessionId: req.sessionId,
      runId,
      event: {
        type: 'error',
        errorType: 'gateway',
        message: errorMsg,
        recoverable: true,
        stage: agentStage,
      },
    });
    recordPendingHatchingTerminalAudit();
    let storedErrorTurn: {
      userMessageId: number;
      assistantMessageId: number;
    } | null = null;
    if (!turnPersisted) {
      try {
        storedErrorTurn = recordErrorTurn({
          runId,
          sessionId: req.sessionId,
          agentId,
          channelId: req.channelId,
          userId: req.userId,
          username: req.username,
          canonicalScopeId: canonicalContextScope,
          userContent: buildStoredUserTurnContent(userTurnContent, media),
          userMedia: media,
          userSource: userTurnSource(req),
          userDynamicContext:
            agentStage === 'pre-agent' ? null : dynamicContext,
          error: errorMsg,
          tools: observedToolCalls,
          delegationAcknowledgement,
          replaceBuiltInMemory: pluginMemoryBehavior.replacesBuiltInMemory,
          dryRun: req.dryRun,
        });
      } catch (storeErr) {
        logger.error(
          { ...debugMeta, err: storeErr },
          'Failed to persist error turn after gateway failure',
        );
      }
    }
    recordAuditEvent({
      sessionId: req.sessionId,
      runId,
      event: {
        type: 'turn.end',
        turnIndex,
        finishReason: 'error',
        ...(storedErrorTurn
          ? { assistantMessageId: storedErrorTurn.assistantMessageId }
          : {}),
        ...errorTurnToolSummary([], observedToolCalls),
      },
    });
    recordAuditEvent({
      sessionId: req.sessionId,
      runId,
      event: {
        type: 'session.end',
        reason: 'error',
        stats: {
          userMessages: storedErrorTurn ? 1 : 0,
          assistantMessages: storedErrorTurn ? 1 : 0,
          toolCalls: observedToolCalls.length,
          durationMs,
        },
      },
    });
    if (requestMessages !== null) {
      maybeRecordGatewayRequestLog({
        sessionId: req.sessionId,
        model,
        chatbotId,
        messages: requestMessages,
        status: 'error',
        error: errorMsg,
        durationMs,
      });
    }
    if (isGoalContinuationSource(source)) {
      pauseActiveGoalForSession({
        session,
        reason: req.abortSignal?.aborted ? 'user-interrupted' : 'gateway error',
        verdict: req.abortSignal?.aborted ? 'interrupted' : 'error',
      });
    }
    const result = attachSessionIdentity({
      status: 'error',
      result: null,
      toolsUsed: [],
      pluginsUsed,
      agentId,
      model,
      provider,
      memoryAccess,
      toolExecutions: undefined,
      error: errorMsg,
      ...(storedErrorTurn
        ? {
            userMessageId: storedErrorTurn.userMessageId,
            assistantMessageId: storedErrorTurn.assistantMessageId,
          }
        : {}),
    });
    if (!isExpectedChatError(errorMsg, activeGatewayRequest.signal.aborted)) {
      captureGatewayChatResultError({
        message: errorMsg,
        errorType: 'gateway',
        sessionId: req.sessionId,
        channelId: req.channelId,
        agentId,
        model,
        provider,
        runId,
        turnIndex,
        source,
        stage: agentStage,
        durationMs,
        toolCallCount: 0,
      });
    }
    await continueGoalAfterResult(result);
    return result;
  } finally {
    endDeviceDataTurn();
    activeGatewayRequest.release();
  }
}
