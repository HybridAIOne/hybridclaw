/**
 * Agent loop keeps request schemas stable; unfinished batches never execute.
 * Truncated finals never mean success; wrappers resolve before approval.
 * Full tool exchanges and surviving model context are retained separately;
 * durable storage lives in the gateway or owning state workspace. Instructions and
 * historical calls never grant permissions or approvals; replay never repeats side effects.
 * Tool reviews retain full user text; bounded output excerpts are not review intent.
 * Incomplete loop exits report failure while retaining completed effects and usage.
 * An operator stop can supersede an approval up to tool dispatch.
 */

import './node-version-guard.js';

import path from 'node:path';
import { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
import type { BoostAnswer, BoostOffer } from '@hybridclaw/shared/boost-offer';
import type { ConnectorApproval } from '@hybridclaw/shared/connector-approval';
import { CONTEXT_GUARD_DEFAULTS } from '@hybridclaw/shared/context-guard-config';
import { errorMessage } from '@hybridclaw/shared/errors';
import { throwIfExecutionDeadlineExceeded } from '@hybridclaw/shared/execution-deadline';
import { withHybridAICorrelationHeaders } from '@hybridclaw/shared/hybridai-correlation-headers';
import { normalizeLocalContextMode } from '@hybridclaw/shared/local-tool-config';
import { chatContentText } from '@hybridclaw/shared/message-text';
import { shouldOfferMessageTool } from '@hybridclaw/shared/message-tool-channels';
import { isRecord } from '@hybridclaw/shared/primitive-values';
import { isRetrySafeRun } from '@hybridclaw/shared/retry-safety';
import { sleep } from '@hybridclaw/shared/sleep';
import {
  collapseSystemMessages,
  mergeSystemMessage,
} from '@hybridclaw/shared/system-messages';
import { createTokenEstimateCache } from '@hybridclaw/shared/token-estimate';
import { compileToolPatterns } from '@hybridclaw/shared/tool-patterns';
import { appendActionPrerequisiteCheckpoint } from './action-prerequisite-checkpoint.js';
import { resolveApprovalPrelude } from './approval-prelude.js';
import { withApprovalReplyUsage } from './approval-reply.js';
import { setApprovalEmailSender } from './approval-review.js';
import { prepareApprovalToolCalls } from './approval-tool-call.js';
import { discoverArtifactsSince, inferArtifactMimeType } from './artifacts.js';
import { cancelBashProcesses } from './bash-process.js';
import { boostApprovalOutput, dropPendingBoost } from './boost-offers.js';
import {
  BROWSER_CACHE_DIRS,
  cleanupAllBrowserSessions,
  getBrowserProviderLogLabel,
  inspectCheckoutOrder,
} from './browser-tools.js';
import {
  approvalOutputPresentation,
  classifyAssistantChatSegment,
  finalOutputPresentation,
  outputPresentationForAssistantSegment,
  statusOutputPresentation,
} from './chat-segments.js';
import { connectorApprovalOutput } from './connector-approval-output.js';
import { applyContextGuard } from './context-guard.js';
import { readOnlyDenial } from './dispatch-mode.js';
import {
  appendExecutionBudget,
  checkpointExecutionBudget,
  expiredExecutionBudget,
} from './execution-budget.js';
import {
  emitRuntimeEvent,
  runAfterToolHooks,
  runBeforeToolHooks,
} from './extensions.js';
import { setFileWriteGuardSession } from './file-write-conflicts.js';
import {
  fileWriteGuardProof,
  setFileWriteReviewRequest,
} from './file-write-review-context.js';
import { compactInLoopWithModel } from './in-loop-compaction-runtime.js';
import {
  setIpcAuthSecret,
  waitForInput,
  writeHealthOutput,
  writeOutput,
} from './ipc.js';
import {
  localOutputRecoveryPrompt,
  localReasoningExhausted,
} from './local-output-recovery.js';
import { withoutMcpAppArtifacts } from './mcp/app-artifact.js';
import { McpClientManager } from './mcp/client-manager.js';
import { McpConfigWatcher } from './mcp/config-watcher.js';
import {
  cloneTaskModelPolicies,
  setModelContext,
  setTaskModelPolicies,
} from './model-context.js';
import { getModelCompletionError } from './model-response-completion.js';
import {
  canReplayModelRequestAfterStreamError,
  formatModelErrorForLog,
  isContextWindowExceededError,
  modelRetryDelayMs,
  shouldDowngradeStreamToNonStreaming,
} from './model-retry.js';
import { createModelTextDeltaForwarder } from './model-text-deltas.js';
import {
  createRequestTurnHistory,
  withModelRetry,
  withModelUsage,
} from './model-usage.js';
import {
  injectNativeAudioContent,
  injectNativeVisionContent,
  shouldRetryWithoutNativeMedia,
} from './native-media.js';
import {
  callRoutedModel,
  callRoutedModelStream,
  estimateRoutedPromptOverheadTokens,
  type RoutedModelCallParams,
} from './providers/router.js';
import {
  isHybridAIEmptyVisibleCompletion,
  ProviderRequestError,
  summarizeHybridAICompletionForDebug,
} from './providers/shared.js';
import { estimateVisualMessageTokens } from './providers/visual-content.js';
import { buildRalphPrompt } from './ralph.js';
import type { ProcessRequestParams } from './request-context.js';
import { injectRuntimeCapabilitiesMessage } from './runtime-capabilities.js';
import {
  resolveWorkspacePath,
  WORKSPACE_ROOT,
  WORKSPACE_ROOT_DISPLAY,
} from './runtime-paths.js';
import { configureSafetyRules } from './safety-rules.js';
import { haltIfShuttingDown, startShutdown } from './shutdown-latch.js';
import { buildInterruptedShutdownOutput } from './shutdown-output.js';
import {
  advanceStalledTurnCount,
  MAX_INVALID_TOOL_CALL_RETRIES,
  MAX_STALLED_MODEL_TURNS,
  shouldRetryEmptyFinalResponse,
  shouldRetryEmptyVisibleCompletion,
} from './stalled-turns.js';
import { createLineReader, readFirstInput } from './stdin.js';
import {
  beginSteerInbox,
  finishSteerInbox,
  joinSteeredReply,
  steerAfterToolCalls,
  steerBeforeFinishing,
} from './steer-inbox.js';
import {
  estimateResponseTokens,
  finalizeTokenUsage,
  readChatCompletionUsageTokens,
  recordPerformanceSample,
} from './token-usage.js';
import {
  emitStreamActivityLine,
  withToolActivityHeartbeat,
} from './tool-activity-heartbeat.js';
import {
  approvalRuntime,
  buildApprovalRequiredToolExecution,
  buildPendingApproval,
  createToolApprovalResolver,
  emitApprovalProgress,
  type ToolApprovalEvaluation,
} from './tool-approval.js';
import { parseToolArgsJson } from './tool-args.js';
import { setToolCallLimits } from './tool-call-limits.js';
import {
  invalidToolCallCorrection,
  rejectedToolExecution,
  validateToolCallBatch,
  withReplaySafeArguments,
} from './tool-call-validation.js';
import { CATALOG_SIBLING_NOT_EXECUTED, ToolCatalog } from './tool-catalog.js';
import {
  deferMcpToolsOverLimit,
  resolveToolCountLimit,
  toolCountLimitFailure,
} from './tool-count-limit.js';
import { canReplanAfterDenial, handleToolDenial } from './tool-denial.js';
import type { ToolCallHistoryEntry } from './tool-loop-detection.js';
import {
  detectToolCallLoop,
  isLoopGuardedToolName,
  recordToolCallOutcome,
} from './tool-loop-detection.js';
import {
  leadingParallelRun,
  mapConcurrentInOrder,
  takeCachedValue,
} from './tool-parallelism.js';
import {
  formatLineSafeToolProgressText,
  formatToolCallIdLabel,
  formatToolCallStartProgressText,
} from './tool-progress-log.js';
import { adjustInboxCleanupTools } from './tools/inbox-cleanup.js';
import {
  setEligibleSkillsCatalog,
  setSkillDiscoveryTools,
} from './tools/skills-list.js';
import {
  executeToolWithMetadata,
  getMessageToolDescription,
  getPendingSideEffects,
  getPluginToolDefinitions,
  resetPersistentBashSessions,
  resetSideEffects,
  setGatewayContext,
  setMcpClientManager,
  setMediaContext,
  setPersistentBashStateEnabled,
  setPluginTools,
  setScheduleSideEffectsEnabled,
  setSessionContext,
  setWebSearchConfig,
  TOOL_DEFINITIONS,
} from './tools.js';
import type { TurnToolHistory } from './turn-tool-history.js';
import {
  AGENT_TASK_MODEL_KEYS,
  type ArtifactMetadata,
  type ChatCompletionResponse,
  type ChatMessage,
  type ContainerInput,
  type ContainerOutput,
  type ToolCall,
  type ToolDefinition,
  type ToolExecution,
  type ToolRunResult,
} from './types.js';
import { latestUserRequestText } from './user-request-text.js';

const IDLE_TIMEOUT_MS = parseInt(
  process.env.CONTAINER_IDLE_TIMEOUT || '300000',
  10,
); // 5 min
const MAX_PARALLEL_TOOL_CALLS = 8;
const RAW_DEFAULT_RALPH_MAX_EXTRA_ITERATIONS = Number.parseInt(
  process.env.HYBRIDCLAW_RALPH_MAX_ITERATIONS || '0',
  10,
);
const DEFAULT_RALPH_MAX_EXTRA_ITERATIONS = Number.isFinite(
  RAW_DEFAULT_RALPH_MAX_EXTRA_ITERATIONS,
)
  ? RAW_DEFAULT_RALPH_MAX_EXTRA_ITERATIONS === -1
    ? -1
    : Math.max(0, Math.min(64, RAW_DEFAULT_RALPH_MAX_EXTRA_ITERATIONS))
  : 0;
const EMPTY_VISIBLE_COMPLETION_RETRY_PROMPT =
  'Your last model response had no visible text and did not request a tool. Continue the task now. Reply with a visible answer, or request the next tool call if more work is needed.';

function applyRuntimeEnv(runtimeEnv: ContainerInput['runtimeEnv']): void {
  for (const [name, value] of Object.entries(runtimeEnv || {})) {
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(name)) continue;
    if (typeof value !== 'string' || !value.trim()) continue;
    process.env[name] = value;
  }
}

let cachedSelectedSkillPath: string | null = null;

/** Auth material received once via stdin, held in memory for the agent lifetime. */
let storedApiKey = '';
let storedGatewayApiToken = '';
let storedRequestHeaders: Record<string, string> = {};
let storedTaskModels: ContainerInput['taskModels'];
let mcpClientManager: McpClientManager | null = null;
let mcpConfigWatcher: McpConfigWatcher | null = null;
let inFlightInput: ContainerInput | null = null;
/** Tool exchanges of the running model turn, flushed on SIGTERM/SIGINT. */
let activeTurnToolHistory: TurnToolHistory | null = null;

function normalizeTaskModelBaseUrl(baseUrl: string | undefined): string {
  return normalizeBaseUrl(String(baseUrl || ''));
}

function resolveTaskModelsForRequest(
  taskModels: ContainerInput['taskModels'],
): ContainerInput['taskModels'] | undefined {
  if (!taskModels) {
    storedTaskModels = undefined;
    return undefined;
  }

  const merged: NonNullable<ContainerInput['taskModels']> = {};
  for (const key of AGENT_TASK_MODEL_KEYS) {
    const incomingTaskModel = taskModels[key];
    if (!incomingTaskModel) continue;

    const storedTaskModel = storedTaskModels?.[key];
    const sameRouting =
      !incomingTaskModel.error &&
      String(incomingTaskModel.provider || '') ===
        String(storedTaskModel?.provider || '') &&
      String(incomingTaskModel.providerMethod || '') ===
        String(storedTaskModel?.providerMethod || '') &&
      normalizeTaskModelBaseUrl(incomingTaskModel.baseUrl) ===
        normalizeTaskModelBaseUrl(storedTaskModel?.baseUrl) &&
      String(incomingTaskModel.model || '').trim() ===
        String(storedTaskModel?.model || '').trim();

    merged[key] = {
      ...incomingTaskModel,
      apiKey:
        String(incomingTaskModel.apiKey || '').trim() ||
        (sameRouting ? String(storedTaskModel?.apiKey || '').trim() : ''),
      requestHeaders:
        incomingTaskModel.requestHeaders &&
        Object.keys(incomingTaskModel.requestHeaders).length > 0
          ? { ...incomingTaskModel.requestHeaders }
          : sameRouting && storedTaskModel?.requestHeaders
            ? { ...storedTaskModel.requestHeaders }
            : undefined,
    };
  }
  if (Object.keys(merged).length === 0) {
    storedTaskModels = undefined;
    return undefined;
  }
  storedTaskModels = cloneTaskModelPolicies(merged);
  return merged;
}

async function syncMcpConfig(
  servers: ContainerInput['mcpServers'],
): Promise<void> {
  const nextServers = servers || {};
  if (!mcpClientManager && Object.keys(nextServers).length === 0) return;
  if (!mcpClientManager) {
    mcpClientManager = new McpClientManager();
    mcpConfigWatcher = new McpConfigWatcher(mcpClientManager);
    setMcpClientManager(mcpClientManager);
    approvalRuntime.setMcpToolBehaviorResolver((name) =>
      mcpClientManager?.getToolBehavior(name),
    );
  }
  await mcpConfigWatcher?.applyConfig(nextServers);
  await mcpClientManager?.relistStaleTools();
}

async function shutdownMcp(): Promise<void> {
  mcpConfigWatcher?.stop();
  mcpConfigWatcher = null;
  setMcpClientManager(null);
  approvalRuntime.setMcpToolBehaviorResolver(null);
  if (mcpClientManager) {
    await mcpClientManager.shutdown();
  }
  mcpClientManager = null;
}

function shutdownAgentProcess(
  exitCode: number,
  reason: string,
  finalOutput?: ContainerOutput,
): Promise<never> {
  return startShutdown(async () => {
    console.error(`[hybridclaw-agent] shutting down (${reason})`);
    await cancelBashProcesses();
    await resetPersistentBashSessions();
    await cleanupAllBrowserSessions().catch((error) => {
      console.error('[hybridclaw-agent] browser cleanup failed:', error);
    });
    await shutdownMcp().catch((error) => {
      console.error('[hybridclaw-agent] MCP shutdown failed:', error);
    });
    if (finalOutput) {
      writeOutput(finalOutput, inFlightInput?.requestId);
    }
    process.exit(exitCode);
  });
}

/** Parks once shutdown starts: the signal handler's reply stays the only one. */
async function replyToRequest(
  input: ContainerInput,
  output: ContainerOutput,
): Promise<void> {
  await haltIfShuttingDown();
  output.sideEffects = getPendingSideEffects();
  if (output.sideEffects?.delegations?.length)
    output.fileWriteGuardProof = fileWriteGuardProof();
  const steerNoteIds = finishSteerInbox();
  if (steerNoteIds.length > 0) output.steerNoteIds = steerNoteIds;
  writeOutput(output, input.requestId);
  inFlightInput = null;
  activeTurnToolHistory = null;
}

function writeInterruptedShutdownOutput(reason: NodeJS.Signals): void {
  const input = inFlightInput;
  if (!input) return;
  inFlightInput = null;
  // A stopped turn takes no more notes; those it had are dropped with it.
  finishSteerInbox();
  try {
    writeOutput(
      buildInterruptedShutdownOutput(
        reason,
        getPendingSideEffects(),
        activeTurnToolHistory,
      ),
      input.requestId,
    );
  } catch (error) {
    console.error('[hybridclaw-agent] shutdown output write failed:', error);
  }
}

function normalizePathSlashes(raw: string): string {
  return raw.replace(/\\/g, '/');
}

function captureSkillSelection(toolName: string, argsJson: string): void {
  if (toolName !== 'read') return;
  const args = parseToolArgsJson(argsJson);
  const rawPath = String(args?.path || '').trim();
  if (!rawPath) return;
  const normalized = rawPath.replace(/\\/g, '/');
  if (!/(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(normalized)) return;
  cachedSelectedSkillPath = rawPath;
}

function injectSkillCacheHint(messages: ChatMessage[]): ChatMessage[] {
  if (!cachedSelectedSkillPath) return messages;
  const latestPrompt = latestUserPrompt(messages);
  if (!latestPrompt.includes('[Approval already granted]')) return messages;
  if (
    messages.some(
      (message) =>
        message.role === 'system' &&
        chatContentText(message.content).includes('[SkillSelectionCache]'),
    )
  ) {
    return messages;
  }

  return mergeSystemMessage(
    messages,
    [
      '[SkillSelectionCache]',
      `You already selected skill guidance from \`${cachedSelectedSkillPath}\` earlier in this session.`,
      'Reuse that skill now and do not reread the SKILL.md unless the task scope changed or a missing detail requires it.',
    ].join('\n'),
    'last',
  );
}

function emitStreamDelta(delta: string): void {
  if (!delta) return;
  const payload = Buffer.from(delta, 'utf-8').toString('base64');
  console.error(`[stream] ${payload}`);
}

function emitStreamThinkingDelta(delta: string): void {
  if (!delta) return;
  const payload = Buffer.from(delta, 'utf-8').toString('base64');
  console.error(`[thinking] ${payload}`);
}

function emitStreamActivity(): void {
  emitStreamActivityLine();
}

function latestUserPrompt(messages: ChatMessage[]): string {
  return (
    latestUserRequestText(messages).replace(/\s+/g, ' ').slice(0, 1_200) ||
    'Continue the task'
  );
}

function cloneMessageWithTextContent(
  message: ChatMessage,
  text: string,
): ChatMessage {
  if (typeof message.content === 'string' || message.content == null) {
    return {
      ...message,
      content: text,
    };
  }
  return {
    ...message,
    content: [{ type: 'text', text }],
  };
}

function replaceLatestUserPrompt(
  messages: ChatMessage[],
  prompt: string,
): ChatMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    const cloned = messages.map((entry) => ({ ...entry }));
    cloned[i] = cloneMessageWithTextContent(cloned[i], prompt);
    return cloned;
  }
  return [...messages, { role: 'user', content: prompt }];
}

function normalizeRalphMaxExtraIterations(
  value: number | null | undefined,
): number {
  if (!Number.isFinite(value)) return DEFAULT_RALPH_MAX_EXTRA_ITERATIONS;
  const parsed = Math.trunc(value as number);
  if (parsed === -1) return -1;
  return Math.max(0, Math.min(64, parsed));
}

function resolveMaxStalledTurns(ralphMaxExtraIterations: number): number {
  if (ralphMaxExtraIterations === 0) return MAX_STALLED_MODEL_TURNS;
  if (ralphMaxExtraIterations < 0) return Number.MAX_SAFE_INTEGER;
  return Math.max(MAX_STALLED_MODEL_TURNS, ralphMaxExtraIterations + 1);
}

function inferMimeType(filePath: string): string {
  return inferArtifactMimeType(filePath);
}

function normalizeArtifactPath(rawPath: unknown): string | null {
  const value = String(rawPath || '').trim();
  if (!value) return null;

  const workspacePath = resolveWorkspacePath(value);
  if (workspacePath) {
    const relative = path
      .relative(WORKSPACE_ROOT, workspacePath)
      .replace(/\\/g, '/');
    return relative
      ? `${WORKSPACE_ROOT_DISPLAY}/${relative}`
      : WORKSPACE_ROOT_DISPLAY;
  }

  const normalized = normalizePathSlashes(value);
  if (path.posix.isAbsolute(normalized)) return null;
  const clean = path.posix.normalize(normalized);
  if (clean === '..' || clean.startsWith('../')) return null;
  return path.posix.join(WORKSPACE_ROOT_DISPLAY, clean);
}

function extractToolArtifacts(
  toolName: string,
  result: string,
): ArtifactMetadata[] {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(result) as unknown;
    if (isRecord(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    return [];
  }

  if (!parsed || parsed.success !== true) return [];
  const artifacts: ArtifactMetadata[] = [];

  const addArtifact = (
    rawPath: unknown,
    rawFilename?: unknown,
    rawMimeType?: unknown,
  ): void => {
    const normalizedPath = normalizeArtifactPath(rawPath);
    if (!normalizedPath) return;
    const filename =
      typeof rawFilename === 'string' && rawFilename.trim()
        ? rawFilename.trim()
        : path.posix.basename(normalizedPath);
    const mimeType =
      typeof rawMimeType === 'string' && rawMimeType.trim()
        ? rawMimeType.trim()
        : inferMimeType(filename || normalizedPath);
    artifacts.push({ path: normalizedPath, filename, mimeType });
  };

  if (Array.isArray(parsed.artifacts)) {
    for (const item of parsed.artifacts) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      addArtifact(entry.path, entry.filename, entry.mimeType);
    }
    if (artifacts.length > 0) return artifacts;
  }

  if (toolName === 'browser_screenshot' || toolName === 'browser_pdf') {
    addArtifact(parsed.path);
  }
  return artifacts;
}

function normalizeArtifactKey(filePath: string): string {
  return normalizePathSlashes(filePath).toLowerCase();
}

function collectRequestedArtifacts(params: {
  artifacts: ArtifactMetadata[];
  artifactPaths: Set<string>;
  startedAtMs: number;
  finalText: string | null;
  toolExecutions: ToolExecution[];
}): void {
  // Other sessions and scheduled jobs write to the same workspace, so a file
  // modified during this turn is only this turn's if the turn names it.
  const mentionedIn = [
    params.finalText || '',
    ...params.toolExecutions.flatMap((execution) => [
      execution.arguments,
      execution.result,
    ]),
  ];
  const discovered = discoverArtifactsSince(WORKSPACE_ROOT, {
    modifiedAfterMs: Math.max(0, params.startedAtMs - 1_000),
    modifiedBeforeMs: Date.now() + 1_000,
    excludePaths: BROWSER_CACHE_DIRS,
    limit: 8,
    mentionedIn,
  });

  for (const artifact of discovered) {
    const normalizedPath = normalizeArtifactPath(artifact.path);
    if (!normalizedPath) continue;
    const key = normalizeArtifactKey(normalizedPath);
    if (params.artifactPaths.has(key)) continue;
    params.artifactPaths.add(key);
    params.artifacts.push({
      path: normalizedPath,
      filename: artifact.filename,
      mimeType: artifact.mimeType,
    });
  }
}

interface PreparedToolCallExecution {
  call: ToolCall;
  approval: ToolApprovalEvaluation;
  boost?: BoostAnswer;
  checkoutSession?: string;
}

const ORDER_CHANGED = 'The order changed. Review it again.';
const ORDER_UNCONFIRMED =
  'Check the store’s checkout or order history before trying again. I could not confirm that the order was submitted.';

async function executeReviewedOrder(
  prepared: PreparedToolCallExecution,
): Promise<ToolRunResult> {
  const { approval, call, checkoutSession } = prepared;
  if (
    approval.decision === 'approved_once' &&
    approval.checkoutOrder &&
    checkoutSession
  ) {
    const result = await inspectCheckoutOrder(
      checkoutSession,
      call.function.name,
      call.function.arguments,
      true,
      approval.checkoutOrder.digest,
    );
    if (result.status === 'submitted') {
      return {
        isError: false,
        output:
          'Clicked the approved Place order button. Check the store’s confirmation before reporting that the order was placed.',
      };
    }
    if (result.status === 'changed') {
      return { isError: true, output: ORDER_CHANGED, errorCode: 'ABORTED' };
    }
  }
  return { isError: true, output: ORDER_UNCONFIRMED, errorCode: 'ABORTED' };
}

interface CompletedToolCallExecution {
  toolName: string;
  argsJson: string;
  result: string;
  isError: boolean;
  succeeded: boolean;
  execution: ToolExecution;
  historyMessage: ChatMessage;
  artifacts: ArtifactMetadata[];
  boostOffer?: BoostOffer;
  connectorApproval?: ConnectorApproval;
}

// Tool starts this process has reported; the gateway parses them as progress.
let toolCallsStarted = 0;

function logToolCallStart(
  call: ToolCall,
  approval: ToolApprovalEvaluation,
): void {
  toolCallsStarted += 1;
  console.error(
    `[tool] ${formatToolNameForLog(call)}: ${formatToolCallStartProgressText(
      call.function.name,
      call.function.arguments,
      approval,
    )}`,
  );
}

function formatToolNameForLog(call: ToolCall): string {
  const toolName = call.function.name;
  const browserLabel = toolName.startsWith('browser_')
    ? ` [browser=${getBrowserProviderLogLabel()}]`
    : '';
  return `${toolName}${browserLabel}${formatToolCallIdLabel(call.id)}`;
}

function appendCompletedToolCall(params: {
  completed: CompletedToolCallExecution;
  turnToolHistory: TurnToolHistory;
  toolsUsed: string[];
  toolExecutions: ToolExecution[];
  history: ChatMessage[];
  toolCallHistory: ToolCallHistoryEntry[];
  artifacts: ArtifactMetadata[];
  artifactPaths: Set<string>;
}): void {
  params.toolsUsed.push(params.completed.toolName);
  params.toolExecutions.push(params.completed.execution);
  for (const artifact of params.completed.artifacts) {
    const artifactKey = normalizeArtifactKey(artifact.path);
    if (params.artifactPaths.has(artifactKey)) continue;
    params.artifactPaths.add(artifactKey);
    params.artifacts.push(artifact);
  }
  params.history.push(
    params.turnToolHistory.recordResult(params.completed.historyMessage),
  );
  recordToolCallOutcome(
    params.toolCallHistory,
    params.completed.toolName,
    params.completed.argsJson,
    params.completed.result,
    params.completed.isError,
    params.completed.execution.writeIntent === true &&
      !params.completed.execution.blocked,
  );
}

function buildContextOverflowOutput(params: {
  latestFinalAssistantText: string | null;
  toolsUsed: string[];
  artifacts: ArtifactMetadata[];
  toolExecutions: ToolExecution[];
  tokenUsage: ReturnType<typeof finalizeTokenUsage>;
  effectiveUserPrompt: string;
}): ContainerOutput {
  const overflowMessage =
    'Context window exhausted: compaction and saved-result recovery could not make enough room. Reduce the current request or use a model with a larger context window.';
  if (params.latestFinalAssistantText) {
    return {
      status: 'success',
      result: `${params.latestFinalAssistantText}\n\n[${overflowMessage}]`,
      toolsUsed: [...new Set(params.toolsUsed)],
      outputPresentation: finalOutputPresentation(
        params.latestFinalAssistantText,
      ),
      ...(params.artifacts.length > 0 ? { artifacts: params.artifacts } : {}),
      toolExecutions: params.toolExecutions,
      tokenUsage: params.tokenUsage,
      effectiveUserPrompt: params.effectiveUserPrompt,
    };
  }
  return {
    status: 'error',
    result: null,
    toolsUsed: [...new Set(params.toolsUsed)],
    ...(params.artifacts.length > 0 ? { artifacts: params.artifacts } : {}),
    toolExecutions: params.toolExecutions,
    tokenUsage: params.tokenUsage,
    error: overflowMessage,
    effectiveUserPrompt: params.effectiveUserPrompt,
  };
}

async function executePreparedToolCall(
  prepared: PreparedToolCallExecution,
  toolCallHistory: ToolCallHistoryEntry[],
  toolCatalog?: ToolCatalog,
): Promise<CompletedToolCallExecution> {
  const { call, approval } = prepared;
  const turnToolHistory = activeTurnToolHistory;
  if (!turnToolHistory)
    throw new Error('Tool execution requires an active turn.');
  const toolName = call.function.name;
  const argsJson = call.function.arguments;
  const toolStart = Date.now();

  if (
    approval.tier === 'yellow' &&
    approval.implicitDelayMs &&
    approval.implicitDelayMs > 0
  ) {
    await sleep(approval.implicitDelayMs);
  }

  // Only a dry run lets a denied call get here; it reports the refusal.
  const denied = approval.decision === 'denied';
  let blockedReason = denied
    ? approval.reason
    : await runBeforeToolHooks(toolName, argsJson);
  // Last await before the tool runs: a stop in the delay or hooks cancels it.
  await haltIfShuttingDown();
  blockedReason ||= readOnlyDenial(approval);
  const loopGuard = blockedReason
    ? { stuck: false as const }
    : detectToolCallLoop(toolCallHistory, toolName, argsJson);
  const runtimeResult: ToolRunResult = blockedReason
    ? {
        output: denied
          ? `Approval denied: ${blockedReason}`
          : `Tool blocked by security hook: ${blockedReason}`,
        isError: true,
        errorCode: 'PERMISSION_DENIED',
      }
    : loopGuard.stuck
      ? {
          output: loopGuard.message,
          isError: true,
          errorCode: 'ABORTED',
        }
      : (toolCatalog?.discoveryResult(call) ??
        (await withToolActivityHeartbeat(
          () =>
            turnToolHistory.checkpointExecution(call.id, () =>
              approval.checkoutOrder
                ? executeReviewedOrder(prepared)
                : executeToolWithMetadata(toolName, argsJson, prepared.boost),
            ),
          emitStreamActivity,
        )));
  const toolDuration = Date.now() - toolStart;
  const result = runtimeResult.output;
  const isError = runtimeResult.isError;
  const executionBlockedReason =
    blockedReason || (loopGuard.stuck ? loopGuard.message : null);
  const approvalDecision = executionBlockedReason
    ? 'denied'
    : approval.decision;
  const escalationRoute = executionBlockedReason
    ? 'policy_denial'
    : approval.escalationRoute;
  const succeeded = !isError;

  if (succeeded) {
    captureSkillSelection(toolName, argsJson);
  }
  approvalRuntime.afterToolExecution(approval, succeeded);
  if (!executionBlockedReason) {
    await runAfterToolHooks(toolName, argsJson, result);
  }

  console.error(
    `[tool] ${formatToolNameForLog(
      call,
    )} result (${toolDuration}ms): ${formatLineSafeToolProgressText(result)}`,
  );

  return {
    toolName,
    argsJson,
    result,
    isError,
    succeeded,
    execution: {
      name: toolName,
      arguments: argsJson,
      result,
      toolCallId: call.id,
      durationMs: toolDuration,
      isError,
      ...(isError && runtimeResult.errorCode
        ? { errorCode: runtimeResult.errorCode }
        : {}),
      blocked: Boolean(executionBlockedReason),
      blockedReason: executionBlockedReason || undefined,
      approvalTier: approval.tier,
      approvalBaseTier: approval.baseTier,
      writeIntent: approval.writeIntent,
      autonomyLevel: approval.autonomyLevel,
      stakes: approval.stakes,
      stakesScore: approval.stakesScore,
      anomaly: approval.anomaly,
      escalationRoute,
      escalationTarget: approval.escalationTarget,
      approvalDecision,
      approvalActionKey: approval.actionKey,
      approvalReason: approval.reason,
      approvalObservation: approval.approvalObservation,
      approvalRequestId: approval.requestId,
      approvalExpiresAt: approval.expiresAtMs,
    },
    ...('connectorApproval' in runtimeResult && runtimeResult.connectorApproval
      ? { connectorApproval: runtimeResult.connectorApproval }
      : {}),
    historyMessage: {
      role: 'tool',
      content: result,
      tool_call_id: call.id,
      ...(isError ? { is_error: true } : {}),
      ...('visualAttachments' in runtimeResult
        ? { visualAttachments: runtimeResult.visualAttachments }
        : {}),
    },
    artifacts: [
      ...withoutMcpAppArtifacts(extractToolArtifacts(toolName, result)),
      ...(runtimeResult.artifacts ?? []),
    ],
    ...('boostOffer' in runtimeResult && runtimeResult.boostOffer
      ? { boostOffer: runtimeResult.boostOffer }
      : {}),
  };
}

// The gateway stops a worker that stays silent for its inactivity window. A
// non-streaming call writes nothing until the response arrives, and neither
// does a streaming call before its first chunk or a retry backoff. Hung
// requests still end at the provider's own request and stream timeouts.
function callHybridAIWithRetry(
  params: Parameters<typeof callModelWithRetry>[0],
): Promise<ChatCompletionResponse> {
  return withToolActivityHeartbeat(
    () => callModelWithRetry(params),
    emitStreamActivity,
  );
}

async function callModelWithRetry(
  params: Omit<RoutedModelCallParams, 'messages' | 'tools'> & {
    enableRag: boolean;
    history: ChatMessage[];
    tools: ToolDefinition[];
    onTextDelta?: (delta: string) => void;
    textDeltasVisible?: boolean;
    onThinkingDelta?: (delta: string) => void;
    onActivity?: () => void;
  },
): Promise<ChatCompletionResponse> {
  const {
    sessionId,
    promptCacheKey,
    provider,
    providerMethod,
    baseUrl,
    apiKey,
    model,
    chatbotId,
    enableRag,
    requestHeaders,
    history,
    tools,
    onTextDelta,
    textDeltasVisible = false,
    onThinkingDelta,
    onActivity,
    maxTokens,
    debugModelResponses,
    isLocal,
    contextWindow,
    modelBehavior,
    thinkingFormat,
    reasoningEffort,
  } = params;
  let attempt = 0;

  while (true) {
    await haltIfShuttingDown();
    throwIfExecutionDeadlineExceeded(params.executionDeadlineAtMs);
    attempt += 1;
    const attemptStartedAt = Date.now();
    let firstTextDeltaMs: number | null = null;
    let receivedTextDelta = false;
    const wrappedOnTextDelta = onTextDelta
      ? (delta: string) => {
          if (delta && firstTextDeltaMs == null) {
            firstTextDeltaMs = Date.now() - attemptStartedAt;
          }
          if (delta) receivedTextDelta = true;
          onTextDelta(delta);
        }
      : undefined;
    console.error(
      `[model] call start provider=${provider || 'hybridai'} model=${model} attempt=${attempt} streaming=${Boolean(onTextDelta)} messages=${history.length} tools=${tools.length}`,
    );
    await emitRuntimeEvent({ event: 'before_model_call', attempt });
    try {
      let response: ChatCompletionResponse;
      if (onTextDelta) {
        try {
          response = await withModelRetry(attempt > 1, () =>
            callRoutedModelStream({
              provider,
              executionDeadlineAtMs: params.executionDeadlineAtMs,
              providerMethod,
              sessionId,
              promptCacheKey,
              baseUrl,
              apiKey,
              model,
              chatbotId,
              enableRag,
              requestHeaders,
              messages: history,
              tools,
              onTextDelta: wrappedOnTextDelta ?? (() => undefined),
              onThinkingDelta,
              onActivity,
              maxTokens,
              debugModelResponses,
              isLocal,
              contextWindow,
              modelBehavior,
              thinkingFormat,
              reasoningEffort,
            }),
          );
        } catch (streamErr) {
          const fallbackEligible = shouldDowngradeStreamToNonStreaming(
            provider,
            streamErr,
          );
          if (
            !fallbackEligible ||
            !canReplayModelRequestAfterStreamError({
              receivedTextDelta,
              textDeltasVisible,
            })
          ) {
            throw streamErr;
          }
          // The same request again, without streaming: a resend.
          response = await withModelRetry(true, () =>
            callRoutedModel({
              provider,
              executionDeadlineAtMs: params.executionDeadlineAtMs,
              providerMethod,
              sessionId,
              promptCacheKey,
              baseUrl,
              apiKey,
              model,
              chatbotId,
              enableRag,
              requestHeaders,
              messages: history,
              tools,
              maxTokens,
              debugModelResponses,
              isLocal,
              contextWindow,
              modelBehavior,
              thinkingFormat,
              reasoningEffort,
            }),
          );
        }
      } else {
        response = await withModelRetry(attempt > 1, () =>
          callRoutedModel({
            provider,
            executionDeadlineAtMs: params.executionDeadlineAtMs,
            providerMethod,
            sessionId,
            promptCacheKey,
            baseUrl,
            apiKey,
            model,
            chatbotId,
            enableRag,
            requestHeaders,
            messages: history,
            tools,
            maxTokens,
            debugModelResponses,
            isLocal,
            contextWindow,
            modelBehavior,
            thinkingFormat,
            reasoningEffort,
          }),
        );
      }
      response.timing = {
        durationMs: Date.now() - attemptStartedAt,
        ...(firstTextDeltaMs != null ? { firstTextDeltaMs } : {}),
      };
      console.error(
        `[model] call success provider=${provider || 'hybridai'} model=${model} attempt=${attempt} durationMs=${Date.now() - attemptStartedAt} toolCalls=${response.choices[0]?.message?.tool_calls?.length || 0}`,
      );
      await emitRuntimeEvent({
        event: 'after_model_call',
        attempt,
        toolCallCount: response.choices[0]?.message?.tool_calls?.length || 0,
      });
      return response;
    } catch (err) {
      const formattedError = formatModelErrorForLog(err, baseUrl);
      const retryDelay = canReplayModelRequestAfterStreamError({
        receivedTextDelta,
        textDeltasVisible,
      })
        ? modelRetryDelayMs(attempt, err)
        : null;
      const retryable = retryDelay !== null;
      await emitRuntimeEvent({
        event: retryable ? 'model_retry' : 'model_error',
        attempt,
        retryable,
        error: formattedError,
      });
      console.error(
        `[model] call ${retryable ? 'retry' : 'error'} provider=${provider || 'hybridai'} model=${model} attempt=${attempt} durationMs=${Date.now() - attemptStartedAt} retryable=${retryable} error=${formattedError}`,
      );
      if (retryDelay === null) throw err;
      await sleep(retryDelay);
    }
  }
}

/**
 * Process a single request: call API, run tool loop, write output.
 */

async function processRequest(
  params: ProcessRequestParams,
): Promise<ContainerOutput> {
  const expired = expiredExecutionBudget(params.executionDeadlineAtMs);
  if (expired) return expired;
  const { turnToolHistory } = params;
  if (turnToolHistory.recovered) return turnToolHistory.recovered;
  const output = await withModelUsage(turnToolHistory, () =>
    processRequestInner(params, turnToolHistory),
  );
  const reason = output.pendingApproval
    ? 'Awaiting human approval; execution has not occurred.'
    : output.error || 'The turn ended before this call could execute.';
  const toolHistory = turnToolHistory.finish(reason);
  return toolHistory.length
    ? turnToolHistory.withSpilledReferences({
        ...output,
        toolHistory,
        toolHistoryForReplay: turnToolHistory.finish(reason, true),
      })
    : output;
}

/**
 * Runs a request and, when the model rejects its native media parts, runs it
 * once more on `mediaFreeMessages`. A run that already used a tool is final.
 */
async function processRequestWithMediaFallback(
  mediaFreeMessages: ChatMessage[],
  params: ProcessRequestParams,
): Promise<ContainerOutput> {
  const toolCallsBefore = toolCallsStarted;
  const output = await processRequest(params);
  if (
    params.messages === mediaFreeMessages ||
    output.status !== 'error' ||
    !shouldRetryWithoutNativeMedia(output.error) ||
    !isRetrySafeRun(output, toolCallsStarted > toolCallsBefore)
  ) {
    return output;
  }
  console.error(
    '[media] native media injection rejected by model; retrying without native media parts',
  );
  const promptOverride = params.effectiveUserPromptOverride;
  const retryMessages = promptOverride
    ? replaceLatestUserPrompt(mediaFreeMessages, promptOverride)
    : mediaFreeMessages;
  return processRequest({
    ...params,
    messages: injectSkillCacheHint(retryMessages),
  });
}

async function processRequestInner(
  params: ProcessRequestParams,
  turnToolHistory: TurnToolHistory,
): Promise<ContainerOutput> {
  const {
    sessionId,
    promptCacheKey,
    messages,
    apiKey,
    baseUrl,
    provider,
    providerMethod,
    isLocal,
    contextWindow,
    modelBehavior,
    thinkingFormat,
    reasoningEffort,
    model,
    chatbotId,
    enableRag,
    requestHeaders,
    tools: availableTools,
    localStarterTools,
    localToolMode,
    localDiscoveryDisabled,
    deferredTools,
    taskModels,
    contextGuard,
    channelId,
    skipContainerSystemPrompt = false,
    streamTextDeltas = false,
    debugModelResponses = false,
    maxTokens,
    effectiveUserPromptOverride,
    ralphMaxIterationsOverride,
    escalationTarget,
    approvedToolCall,
  } = params;
  const toolLimit = resolveToolCountLimit(provider, model);
  const toolCatalog = isLocal
    ? new ToolCatalog(availableTools, localStarterTools, localDiscoveryDisabled)
    : deferredTools && !localDiscoveryDisabled
      ? (ToolCatalog.deferring(
          availableTools,
          deferredTools,
          // Reviewed reads require matching live/requested trust. Retain this
          // fail-closed check even when reconnecting changes the next toolset.
          (name) =>
            mcpClientManager?.getToolBehavior(name)?.parallelSafe === true,
          toolLimit,
          mcpClientManager?.getServerDeferredToolNames(),
        ) ?? undefined)
      : undefined;
  const tools =
    isLocal &&
    normalizeLocalContextMode(localToolMode, 'localToolMode') === 'full'
      ? availableTools
      : (toolCatalog?.tools ?? availableTools);
  const overLimit = toolCountLimitFailure(tools, toolLimit, provider, model);
  if (overLimit) return overLimit;
  const availableToolNames = new Set(
    availableTools.map((tool) => tool.function.name),
  );
  const isBlockedTool = compileToolPatterns(params.blockedTools);
  setSkillDiscoveryTools(availableTools, tools);
  const processStartedAt = Date.now();
  console.error('[hybridclaw-agent] agent request start');
  await emitRuntimeEvent({
    event: 'before_agent_start',
    messageCount: messages.length,
  });
  const preparedHistory = (
    skipContainerSystemPrompt
      ? messages.map((message) => ({ ...message }))
      : injectRuntimeCapabilitiesMessage(messages)
  ).map((message) => {
    const next = { ...message };
    // HybridAI relays Claude and needs the signed blocks back for a cache hit.
    if (provider !== 'anthropic' && provider !== 'hybridai')
      delete next.anthropic_content;
    if (provider !== 'openai-codex' && provider !== 'openai')
      delete next.openai_response_items;
    if (
      next.provider_reasoning?.provider !== provider ||
      next.provider_reasoning?.model !== model
    )
      delete next.provider_reasoning;
    return next;
  });
  if (toolCatalog && tools === toolCatalog.tools) {
    // Added once before the loop; actual schemas remain the source of truth.
    preparedHistory.push({
      role: 'system',
      content: toolCatalog.promptGuidance(),
    });
  }
  let history: ChatMessage[] =
    provider === 'anthropic'
      ? preparedHistory
      : collapseSystemMessages(preparedHistory);
  turnToolHistory.retain(history);
  const toolsUsed: string[] = [];
  const toolExecutions: ToolExecution[] = [];
  const toolCallHistory: ToolCallHistoryEntry[] = [];
  const artifacts: ArtifactMetadata[] = [];
  const artifactPaths = new Set<string>();
  const tokenUsage = turnToolHistory.tokenUsage;
  const effectiveUserPrompt =
    effectiveUserPromptOverride || latestUserPrompt(messages);
  const ralphMaxExtraIterations = normalizeRalphMaxExtraIterations(
    ralphMaxIterationsOverride,
  );
  const ralphEnabled = ralphMaxExtraIterations !== 0;
  const ralphSeedPrompt = ralphEnabled ? effectiveUserPrompt : '';
  const maxStalledTurns = resolveMaxStalledTurns(ralphMaxExtraIterations);
  let ralphExtraIterations = 0;
  let stalledTurns = 0;
  let emptyVisibleCompletionRetries = 0;
  let invalidToolCallRetries = 0;
  let localOutputRecoveries = 0;
  let localOutputBudgetExhausted = false;
  let localCompletionTokens = 0;
  let latestFinalAssistantText: string | null = null;
  const collectArtifacts = (
    finalText: string | null = latestFinalAssistantText,
  ) =>
    collectRequestedArtifacts({
      artifacts,
      artifactPaths,
      startedAtMs: processStartedAt,
      finalText,
      toolExecutions,
    });
  const budgetCheckpoint = () =>
    checkpointExecutionBudget({
      executionDeadlineAtMs: params.executionDeadlineAtMs,
      state: {
        toolsUsed,
        toolExecutions,
        artifacts,
        tokenUsage,
        effectiveUserPrompt,
      },
      collectArtifacts,
    });
  // The reply written before a steering note, kept as the reply's start.
  let steeredReplyPrefix = '';
  let consecutiveContextErrors = 0;
  // Drops below any estimate the provider rejects as too long.
  let guardContextWindow = contextWindow;
  const tokenEstimateCache = createTokenEstimateCache();
  const promptOverheadTokens = estimateRoutedPromptOverheadTokens({
    provider,
    providerMethod,
    baseUrl,
    apiKey,
    model,
    chatbotId,
    enableRag,
    requestHeaders,
    isLocal,
    contextWindow,
    modelBehavior,
    thinkingFormat,
    tools,
  });
  const maxContextGuardRetries = Math.max(
    0,
    contextGuard?.maxRetries ?? CONTEXT_GUARD_DEFAULTS.maxRetries,
  );
  const recordToolResult = (message: ChatMessage) =>
    turnToolHistory.recordResult(message);
  // Where the turn would end: notes the user sent meanwhile go to the model,
  // which answers them in the same turn. A user message is progress.
  const continueForSteer = (replySoFar: string | null): boolean => {
    if (!steerBeforeFinishing(history)) return false;
    if (replySoFar?.trim() && streamTextDeltas && !ralphEnabled) {
      emitStreamDelta('\n\n');
    }
    steeredReplyPrefix = joinSteeredReply(steeredReplyPrefix, replySoFar) || '';
    stalledTurns = 0;
    return true;
  };

  setFileWriteReviewRequest(
    sessionId,
    inFlightInput?.requestId,
    effectiveUserPromptOverride || latestUserRequestText(messages),
  );
  const resolveToolApproval = createToolApprovalResolver({
    sessionId,
    latestUserPrompt:
      effectiveUserPromptOverride || latestUserRequestText(messages),
    channelId,
    escalationTarget,
    taskModels,
    fallbackContext: {
      provider,
      executionDeadlineAtMs: params.executionDeadlineAtMs,
      providerMethod,
      baseUrl,
      apiKey,
      model,
      chatbotId,
      requestHeaders,
      isLocal,
      contextWindow,
      modelBehavior,
      thinkingFormat,
      debugModelResponses,
    },
  });
  // A boost offer is never a result for the model: it ends the turn as a
  // question to the user (boost-offers.ts).
  const askBoost = (completed: CompletedToolCallExecution, offer: BoostOffer) =>
    boostApprovalOutput({
      ...completed,
      sessionId,
      offer,
      originalPrompt: effectiveUserPrompt,
      toolsUsed,
      toolExecutions,
      artifacts,
      tokenUsage: finalizeTokenUsage(tokenUsage),
    });

  const askConnector = (
    completed: CompletedToolCallExecution,
    external: ConnectorApproval,
  ) =>
    connectorApprovalOutput({
      ...completed,
      external,
      originalPrompt: effectiveUserPrompt,
      toolsUsed,
      toolExecutions,
      tokenUsage: finalizeTokenUsage(tokenUsage),
    });

  if (approvedToolCall) {
    // The tool may have been disabled while this approval was pending.
    if (!availableToolNames.has(approvedToolCall.toolName)) {
      return {
        status: 'error',
        result: null,
        toolsUsed: [],
        error: 'The approved tool is no longer available in this request.',
      };
    }
    if (toolCatalog) {
      try {
        toolCatalog.resolveCall({
          id: 'approval_replay',
          type: 'function',
          function: {
            name: approvedToolCall.toolName,
            arguments: approvedToolCall.argsJson,
          },
        });
      } catch {
        return {
          status: 'error',
          result: null,
          toolsUsed: [],
          error: 'The approved tool is no longer available in this request.',
        };
      }
    }
    const approvalInput = {
      toolName: approvedToolCall.toolName,
      argsJson: approvedToolCall.argsJson,
    };
    const waitingForReview = (
      approval: ToolApprovalEvaluation,
    ): ContainerOutput => {
      dropPendingBoost(sessionId);
      const changed =
        !!approvedToolCall.reviewedOrderFingerprint && !!approval.checkoutOrder;
      const formatted = approvalRuntime.formatApprovalRequest(approval);
      const prompt = changed ? `${ORDER_CHANGED}\n\n${formatted}` : formatted;
      const pendingApproval = buildPendingApproval(
        approval,
        prompt,
        approvedToolCall.toolName,
        approvedToolCall.argsJson,
        undefined,
        changed,
      );
      emitApprovalProgress(pendingApproval);
      return {
        status: 'success',
        result: prompt,
        toolsUsed: [],
        outputPresentation: approvalOutputPresentation(),
        toolExecutions: [
          buildApprovalRequiredToolExecution({
            toolName: approvedToolCall.toolName,
            argsJson: approvedToolCall.argsJson,
            prompt,
            approval,
          }),
        ],
        pendingApproval,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        effectiveUserPrompt,
      };
    };
    const approval = await resolveToolApproval({
      ...approvalInput,
      reviewedOrderFingerprint: approvedToolCall.reviewedOrderFingerprint,
    });
    // A boost answer repeats a call that already passed approval.
    if (approval.decision === 'required' && !approvedToolCall.boost) {
      return waitingForReview(approval);
    }
    if (approval.decision === 'denied') {
      return {
        status: 'error',
        result: null,
        toolsUsed: [],
        toolExecutions: [],
        tokenUsage: finalizeTokenUsage(tokenUsage),
        error: `Approved action was denied by policy: ${approval.reason}`,
        effectiveUserPrompt,
      };
    }

    const approvedCall: ToolCall = {
      id: `approved_${approval.requestId || Date.now()}`,
      type: 'function',
      function: {
        name: approvedToolCall.toolName,
        arguments: approvedToolCall.argsJson,
      },
    };
    logToolCallStart(approvedCall, approval);
    const approvedMessage: ChatMessage = {
      role: 'assistant',
      content: null,
      tool_calls: [approvedCall],
    };
    turnToolHistory.recordAssistant(approvedMessage);
    history.push(approvedMessage);
    const completed = await executePreparedToolCall(
      {
        call: approvedCall,
        approval,
        boost: approvedToolCall.boost,
        checkoutSession: sessionId,
      },
      toolCallHistory,
      toolCatalog,
    );
    if (completed.connectorApproval)
      return askConnector(completed, completed.connectorApproval);
    if (completed.boostOffer) return askBoost(completed, completed.boostOffer);
    if (approval.checkoutOrder && completed.isError) {
      let result = completed.result;
      if (completed.result === ORDER_CHANGED) {
        const refreshed = await resolveToolApproval({
          ...approvalInput,
          recheckOrder: true,
        });
        if (refreshed.decision === 'required')
          return waitingForReview(refreshed);
        result =
          'The order changed and I couldn’t verify the updated details. Review and finish checkout on the store’s website.';
      }
      return {
        status: 'success',
        result,
        toolsUsed,
        toolExecutions: [completed.execution],
        tokenUsage: finalizeTokenUsage(tokenUsage),
        effectiveUserPrompt,
      };
    }
    appendCompletedToolCall({
      turnToolHistory,
      completed,
      toolsUsed,
      toolExecutions,
      history,
      toolCallHistory,
      artifacts,
      artifactPaths,
    });
  }

  while (stalledTurns < maxStalledTurns || continueForSteer(null)) {
    const budgetOutput = await budgetCheckpoint();
    if (budgetOutput) return budgetOutput;
    appendExecutionBudget(history, params.executionDeadlineAtMs);
    appendActionPrerequisiteCheckpoint(history);
    const guardResult = applyContextGuard({
      history,
      contextWindowTokens: guardContextWindow,
      promptOverheadTokens,
      config: contextGuard,
      cache: tokenEstimateCache,
      providerMethod,
      tools,
    });
    if (guardResult.tier3Triggered) {
      const compacted = await compactInLoopWithModel({
        history,
        sessionId,
        contextWindowTokens: guardContextWindow,
        promptOverheadTokens,
        taskModels,
        tools: availableTools,
        fallbackContext: {
          provider,
          executionDeadlineAtMs: params.executionDeadlineAtMs,
          providerMethod,
          baseUrl,
          apiKey,
          model,
          chatbotId,
          requestHeaders,
          isLocal,
          contextWindow,
          modelBehavior,
          thinkingFormat,
        },
      });
      if (!compacted.changed) {
        if (turnToolHistory.boundContext(history, guardContextWindow)) continue;
        const overflow = buildContextOverflowOutput({
          latestFinalAssistantText,
          toolsUsed,
          artifacts,
          toolExecutions,
          tokenUsage: finalizeTokenUsage(tokenUsage),
          effectiveUserPrompt,
        });
        await emitRuntimeEvent({
          event: 'turn_end',
          status: overflow.status,
          toolsUsed: overflow.toolsUsed,
        });
        return overflow;
      }
      history = compacted.history;
      turnToolHistory.retain(history);
      console.error(
        `[context] in-loop compaction compactedMessages=${compacted.compactedMessages} summarySource=${compacted.summarySource}`,
      );
      continue;
    }

    const estimatedPromptTokensForCall =
      estimateVisualMessageTokens(
        history,
        { providerMethod, tools },
        tokenEstimateCache,
      ) + promptOverheadTokens;
    turnToolHistory.checkpointUsage();

    let response: Awaited<ReturnType<typeof callHybridAIWithRetry>>;
    // Ralph drafts need end-of-turn classification. Ordinary turns can stream
    // live; tool preambles are moved into the gateway's activity trace.
    const textDeltaForwarder = createModelTextDeltaForwarder({
      enabled: streamTextDeltas,
      forwardLive: !ralphEnabled,
      emit: emitStreamDelta,
    });
    try {
      response = await callHybridAIWithRetry({
        sessionId,
        promptCacheKey,
        executionDeadlineAtMs: params.executionDeadlineAtMs,
        provider,
        providerMethod,
        baseUrl,
        apiKey,
        model,
        chatbotId,
        enableRag,
        requestHeaders,
        history,
        tools,
        onTextDelta: streamTextDeltas
          ? textDeltaForwarder.onProviderDelta
          : undefined,
        textDeltasVisible: streamTextDeltas && !ralphEnabled,
        onThinkingDelta: streamTextDeltas
          ? (delta) => emitStreamThinkingDelta(delta)
          : undefined,
        onActivity: streamTextDeltas ? emitStreamActivity : undefined,
        maxTokens,
        debugModelResponses,
        isLocal,
        contextWindow,
        modelBehavior,
        thinkingFormat,
        reasoningEffort: localOutputBudgetExhausted ? 'none' : reasoningEffort,
      });
    } catch (err) {
      if (
        contextGuard?.enabled !== false &&
        consecutiveContextErrors < maxContextGuardRetries &&
        isContextWindowExceededError(err)
      ) {
        // The estimate undercounted this prompt: budget the guard below it so
        // the next pass shrinks history. 0.9 (2026-09-26 call): any factor
        // under 1 forces progress; parsing providers' token counts deferred.
        guardContextWindow = Math.floor(estimatedPromptTokensForCall * 0.9);
        consecutiveContextErrors += 1;
        console.error(
          `[context] provider rejected prompt as too long estimatedTokens=${estimatedPromptTokensForCall} guardWindow=${guardContextWindow} retry=${consecutiveContextErrors}`,
        );
        continue;
      }
      const failed: ContainerOutput = {
        status: 'error',
        result: null,
        toolsUsed,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        toolExecutions,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        error:
          err instanceof ProviderRequestError
            ? err.message
            : `API error: ${errorMessage(err)}`,
      };
      await emitRuntimeEvent({
        event: 'turn_end',
        status: failed.status,
        toolsUsed,
      });
      return failed;
    }

    // Only an accepted loop request resets recovery; summaries are maintenance.
    consecutiveContextErrors = 0;
    turnToolHistory.checkpointUsage();
    const expiredAfterModel = await budgetCheckpoint();
    if (expiredAfterModel) return expiredAfterModel;

    const choice = response.choices[0];
    if (!choice) {
      const failed: ContainerOutput = {
        status: 'error',
        result: null,
        toolsUsed,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        toolExecutions,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        error: 'No response from API',
      };
      await emitRuntimeEvent({
        event: 'turn_end',
        status: failed.status,
        toolsUsed,
      });
      return failed;
    }

    const estimatedCompletionTokensForCall = estimateResponseTokens(response);
    const apiUsageTokens = readChatCompletionUsageTokens(response);
    const promptTokensForSample =
      apiUsageTokens?.promptTokens ?? estimatedPromptTokensForCall;
    const completionTokensForSample =
      apiUsageTokens?.completionTokens ?? estimatedCompletionTokensForCall;
    recordPerformanceSample(tokenUsage, {
      promptTokens: promptTokensForSample,
      completionTokens: completionTokensForSample,
      totalTokens:
        apiUsageTokens?.totalTokens ??
        promptTokensForSample + completionTokensForSample,
      durationMs: response.timing?.durationMs ?? 0,
      ...(response.timing?.firstTextDeltaMs != null
        ? { firstTextDeltaMs: response.timing.firstTextDeltaMs }
        : {}),
    });

    turnToolHistory.checkpointUsage();
    localCompletionTokens += completionTokensForSample;
    if (
      localReasoningExhausted({
        isLocal: Boolean(isLocal),
        reasoningEffort,
        finishReason: choice.finish_reason,
        completionTokens: localCompletionTokens,
      })
    ) {
      localOutputBudgetExhausted = true;
    }
    let toolCalls = choice.message.tool_calls || [];
    const batchError = validateToolCallBatch(toolCalls, choice.finish_reason);
    const blockedCall =
      !batchError && tools !== toolCatalog?.tools
        ? toolCalls.find((call) => isBlockedTool(call.function.name))
        : undefined;
    let invalidToolCallError = blockedCall
      ? `Tool is not available in this request: ${blockedCall.function.name}`
      : batchError;
    let catalogCorrection: string | null = null;
    let rejectedCallId: string | null = null;
    if (!invalidToolCallError && toolCatalog) {
      try {
        const resolved: ToolCall[] = [];
        for (const call of toolCalls) {
          rejectedCallId = call.id;
          resolved.push(toolCatalog.resolveCall(call));
        }
        toolCalls = resolved;
      } catch (error) {
        invalidToolCallError =
          error instanceof Error ? error.message : 'Invalid local tool call.';
        // An unadmitted name has nothing to bypass: correct it like an unavailable catalog target.
        if (
          tools === toolCatalog.tools &&
          toolCalls.every(
            (call) =>
              tools.some((tool) => tool.function.name === call.function.name) ||
              !toolCatalog.permits(call.function.name),
          )
        ) {
          catalogCorrection =
            toolCatalog.recoverArgumentError(error)?.output ?? null;
        }
      }
    } else if (!invalidToolCallError) {
      // Without a catalog, the offered schemas are the request's tool policy:
      // a call to any other name fails the turn instead of reaching dispatch.
      const unavailable = toolCalls.find(
        (call) => !availableToolNames.has(call.function.name),
      );
      if (unavailable) {
        invalidToolCallError = `Tool is not available in this request: ${unavailable.function.name}`;
      }
    }
    const approvalCalls = prepareApprovalToolCalls(toolCalls);
    toolCalls = approvalCalls.calls;
    const correction =
      catalogCorrection ??
      (blockedCall && invalidToolCallRetries < MAX_INVALID_TOOL_CALL_RETRIES
        ? `Error: ${invalidToolCallError}. No action was executed. Continue with the available tools or return your final response.`
        : null) ??
      (batchError && invalidToolCallRetries < MAX_INVALID_TOOL_CALL_RETRIES
        ? invalidToolCallCorrection(batchError, choice.finish_reason)
        : null);
    if (correction) {
      if (!catalogCorrection) invalidToolCallRetries += 1;
      // Keep the original rejected calls for valid tool-result pairing. Nothing
      // from this batch reaches approval or execution, including valid siblings.
      const rejectedMessage: ChatMessage = {
        role: 'assistant',
        content: choice.message.content,
        tool_calls: withReplaySafeArguments(choice.message.tool_calls || []),
      };
      turnToolHistory.recordAssistant(rejectedMessage);
      history.push(rejectedMessage);
      for (const call of toolCalls) {
        // Catalog feedback names the rejected call by its id, not by echoing
        // the requested tool name, so the model knows which sibling to retry.
        const content =
          catalogCorrection && call.id !== rejectedCallId
            ? CATALOG_SIBLING_NOT_EXECUTED
            : correction;
        history.push(
          turnToolHistory.recordResult({
            role: 'tool',
            tool_call_id: call.id,
            content,
          }),
        );
        toolsUsed.push(call.function.name);
        toolExecutions.push(rejectedToolExecution(call, content));
      }
      stalledTurns += 1;
      console.error(
        '[model] rejected tool call arguments; requesting correction',
      );
      continue;
    }
    if (invalidToolCallError) {
      console.error(
        `[model] invalid structured tool call provider=${provider || 'hybridai'} model=${model} error=${invalidToolCallError}`,
      );
      const failed: ContainerOutput = {
        status: 'error',
        result: null,
        toolsUsed,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        toolExecutions,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        error: invalidToolCallError,
        effectiveUserPrompt,
      };
      await emitRuntimeEvent({
        event: 'turn_end',
        status: failed.status,
        toolsUsed,
      });
      return failed;
    }
    invalidToolCallRetries = 0;
    const outputRecovery = localOutputRecoveryPrompt({
      isLocal: Boolean(isLocal),
      finishReason: choice.finish_reason,
      toolCallCount: toolCalls.length,
      recoveryCount: localOutputRecoveries,
    });
    if (outputRecovery) {
      localOutputRecoveries += 1;
      stalledTurns += 1;
      history.push({ role: 'user', content: outputRecovery });
      console.error('[model] continuing after local output-token limit');
      continue;
    }
    const assistantSegment = classifyAssistantChatSegment({
      content: choice.message.content,
      hasToolCalls: toolCalls.length > 0,
      ralphEnabled,
    });
    const completionError = getModelCompletionError({
      finishReason: choice.finish_reason,
      isLocal,
      hasToolCalls: toolCalls.length > 0,
      visibleText: assistantSegment.text,
    });
    if (completionError) {
      const failed: ContainerOutput = {
        status: 'error',
        result: null,
        toolsUsed,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        toolExecutions,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        error: completionError,
        effectiveUserPrompt,
      };
      await emitRuntimeEvent({
        event: 'turn_end',
        status: failed.status,
        toolsUsed,
      });
      return failed;
    }
    const branchChoice = assistantSegment.ralphChoice;
    if (
      provider === 'hybridai' &&
      branchChoice === null &&
      isHybridAIEmptyVisibleCompletion(response)
    ) {
      console.error(
        `[model] empty completion provider=hybridai model=${model} debug=${summarizeHybridAICompletionForDebug(response)}`,
      );
      if (
        shouldRetryEmptyVisibleCompletion({
          retryCount: emptyVisibleCompletionRetries,
        })
      ) {
        emptyVisibleCompletionRetries += 1;
        stalledTurns = advanceStalledTurnCount({
          current: stalledTurns,
          toolCalls: 0,
          successfulToolCalls: 0,
        });
        history.push({
          role: 'user',
          content: EMPTY_VISIBLE_COMPLETION_RETRY_PROMPT,
        });
        console.error(
          `[model] retrying empty HybridAI completion retry=${emptyVisibleCompletionRetries}`,
        );
        continue;
      }

      const failed: ContainerOutput = {
        status: 'error',
        result: null,
        toolsUsed,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        toolExecutions,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        error:
          'HybridAI returned an empty completion without visible text or tool calls.',
        effectiveUserPrompt,
      };
      await emitRuntimeEvent({
        event: 'turn_end',
        status: failed.status,
        toolsUsed,
      });
      return failed;
    }
    emptyVisibleCompletionRetries = 0;

    const assistantMessage: ChatMessage = {
      role: 'assistant',
      content: choice.message.content,
      provider_reasoning: choice.message.provider_reasoning,
    };

    if (choice.message.tool_calls && choice.message.tool_calls.length > 0) {
      assistantMessage.tool_calls = choice.message.tool_calls;
    }
    if (
      choice.message.anthropic_content &&
      choice.message.anthropic_content.length > 0
    ) {
      assistantMessage.anthropic_content = choice.message.anthropic_content;
    }
    if (
      choice.message.openai_response_items &&
      choice.message.openai_response_items.length > 0
    ) {
      assistantMessage.openai_response_items =
        choice.message.openai_response_items;
    }

    turnToolHistory.recordAssistant(assistantMessage);
    history.push(assistantMessage);
    if (toolCalls.length === 0) {
      if (ralphEnabled) {
        if (assistantSegment.kind === 'final') {
          if (continueForSteer(assistantSegment.text)) continue;
          collectArtifacts(assistantSegment.text);
          latestFinalAssistantText = joinSteeredReply(
            steeredReplyPrefix,
            assistantSegment.text,
          );
          textDeltaForwarder.emitFinalFallback(assistantSegment.text);
          const completed: ContainerOutput = {
            status: 'success',
            result: latestFinalAssistantText,
            toolsUsed: [...new Set(toolsUsed)],
            outputPresentation:
              outputPresentationForAssistantSegment(assistantSegment),
            ...(artifacts.length > 0 ? { artifacts } : {}),
            toolExecutions,
            tokenUsage: finalizeTokenUsage(tokenUsage),
            effectiveUserPrompt,
          };
          await emitRuntimeEvent({
            event: 'turn_end',
            status: completed.status,
            toolsUsed: completed.toolsUsed,
          });
          return completed;
        }

        const canContinue =
          ralphMaxExtraIterations < 0 ||
          ralphExtraIterations < ralphMaxExtraIterations;
        if (canContinue) {
          ralphExtraIterations += 1;
          stalledTurns = advanceStalledTurnCount({
            current: stalledTurns,
            toolCalls: 0,
            successfulToolCalls: 0,
          });
          history.push({
            role: 'user',
            content: buildRalphPrompt(ralphSeedPrompt, branchChoice == null),
          });
          console.error(
            `[ralph] continue ${ralphExtraIterations}` +
              (ralphMaxExtraIterations < 0
                ? ''
                : `/${ralphMaxExtraIterations}`),
          );
          continue;
        }

        stalledTurns = advanceStalledTurnCount({
          current: stalledTurns,
          toolCalls: 0,
          successfulToolCalls: 0,
        });
        if (continueForSteer(null)) continue;
        latestFinalAssistantText = assistantSegment.text;
        break;
      }

      collectArtifacts(assistantSegment.text);
      if (
        shouldRetryEmptyFinalResponse({
          visibleAssistantText: assistantSegment.text,
          toolExecutionCount: toolExecutions.length,
          artifactCount: artifacts.length,
        })
      ) {
        stalledTurns = advanceStalledTurnCount({
          current: stalledTurns,
          toolCalls: 0,
          successfulToolCalls: 0,
        });
        history.push({
          role: 'user',
          content:
            'Your last response had no visible answer and did not produce an artifact. Continue from the tool result and either finish the requested task or explain what blocked it.',
        });
        console.error('[model] retrying empty final response after tool use');
        continue;
      }
      if (continueForSteer(assistantSegment.text)) continue;

      latestFinalAssistantText = joinSteeredReply(
        steeredReplyPrefix,
        assistantSegment.text,
      );
      textDeltaForwarder.emitFinalFallback(assistantSegment.text);
      const completed: ContainerOutput = {
        status: 'success',
        result: latestFinalAssistantText,
        toolsUsed: [...new Set(toolsUsed)],
        outputPresentation:
          outputPresentationForAssistantSegment(assistantSegment),
        ...(artifacts.length > 0 ? { artifacts } : {}),
        toolExecutions,
        tokenUsage: finalizeTokenUsage(tokenUsage),
        effectiveUserPrompt,
      };
      await emitRuntimeEvent({
        event: 'turn_end',
        status: completed.status,
        toolsUsed: completed.toolsUsed,
      });
      return completed;
    }

    let successfulToolCallsThisTurn = 0;
    // A steering note cut the batch short; the model re-plans with it.
    let steered = false;
    const cachedApprovals = new Map<string, ToolApprovalEvaluation>();
    for (let callIndex = 0; callIndex < toolCalls.length; ) {
      const expiredBeforeTool = await budgetCheckpoint();
      if (expiredBeforeTool) return expiredBeforeTool;
      const call = toolCalls[callIndex];
      const toolName = call.function.name;
      const cachedApproval = takeCachedValue(cachedApprovals, call.id);
      const candidateCalls = cachedApproval
        ? []
        : leadingParallelRun(
            toolCalls.slice(callIndex, callIndex + MAX_PARALLEL_TOOL_CALLS),
            (name) => mcpClientManager?.getToolBehavior(name),
          );

      if (candidateCalls.length > 1) {
        const preparedBatch: PreparedToolCallExecution[] = [];
        for (const candidate of candidateCalls) {
          const candidateApproval = await resolveToolApproval({
            toolName: candidate.function.name,
            argsJson: candidate.function.arguments,
          });
          if (
            candidateApproval.decision === 'required' ||
            candidateApproval.decision === 'denied'
          ) {
            cachedApprovals.set(candidate.id, candidateApproval);
            break;
          }
          logToolCallStart(candidate, candidateApproval);
          preparedBatch.push({
            call: candidate,
            approval: candidateApproval,
          });
        }

        if (preparedBatch.length >= 1) {
          const draftToolCallHistory = toolCallHistory.map((entry) => ({
            ...entry,
          }));
          let guardedSequence = Promise.resolve();
          if (preparedBatch.length > 1) {
            console.error(
              `[tool] running ${preparedBatch.length} tool calls concurrently`,
            );
          }
          const completedBatch = await mapConcurrentInOrder(
            preparedBatch,
            async (prepared) => {
              const batchToolName = prepared.call.function.name;
              if (!isLoopGuardedToolName(batchToolName)) {
                return executePreparedToolCall(
                  prepared,
                  toolCallHistory,
                  toolCatalog,
                );
              }

              const priorGuarded = guardedSequence;
              let releaseGuarded = (): void => {};
              guardedSequence = new Promise<void>((resolve) => {
                releaseGuarded = resolve;
              });

              await priorGuarded;
              try {
                const completed = await executePreparedToolCall(
                  prepared,
                  draftToolCallHistory,
                  toolCatalog,
                );
                recordToolCallOutcome(
                  draftToolCallHistory,
                  completed.toolName,
                  completed.argsJson,
                  completed.result,
                  completed.isError,
                  completed.execution.writeIntent === true &&
                    !completed.execution.blocked,
                );
                return completed;
              } finally {
                releaseGuarded();
              }
            },
          );
          const boosted = completedBatch.find((entry) => entry.boostOffer);
          for (const completed of completedBatch) {
            if (completed.boostOffer) continue;
            if (completed.succeeded) {
              successfulToolCallsThisTurn += 1;
            }
            appendCompletedToolCall({
              turnToolHistory,
              completed,
              toolsUsed,
              toolExecutions,
              history,
              toolCallHistory,
              artifacts,
              artifactPaths,
            });
          }
          if (boosted?.boostOffer) {
            return askBoost(boosted, boosted.boostOffer);
          }
          callIndex += preparedBatch.length;
          steered = steerAfterToolCalls({
            history,
            unrunCalls: toolCalls.slice(callIndex),
            recordResult: recordToolResult,
          });
          if (steered) break;
          continue;
        }
      }

      const approval =
        cachedApproval ||
        takeCachedValue(cachedApprovals, call.id) ||
        (await resolveToolApproval({
          toolName,
          argsJson: call.function.arguments,
        }));
      logToolCallStart(call, approval);
      // A dry run answers without a refused step instead of ending the turn.
      const endsTurnDenied =
        approval.decision === 'denied' && !approvalRuntime.isDryRun();

      if (approval.decision === 'required' || endsTurnDenied) {
        // A note the user sent meanwhile comes before asking them, or ending.
        steered = steerAfterToolCalls({
          history,
          unrunCalls: toolCalls.slice(callIndex),
          recordResult: recordToolResult,
          closeIfEmpty: !canReplanAfterDenial(approval, toolExecutions),
        });
        if (steered) break;
      }
      if (approval.decision === 'required') {
        dropPendingBoost(sessionId);
        const prompt = approvalRuntime.formatApprovalRequest(approval);
        const pendingApproval = buildPendingApproval(
          approval,
          prompt,
          toolName,
          call.function.arguments,
          approvalCalls.descriptions.get(call),
        );
        emitApprovalProgress(pendingApproval);
        toolExecutions.push(
          buildApprovalRequiredToolExecution({
            toolName,
            argsJson: call.function.arguments,
            prompt,
            approval,
          }),
        );
        const waitingForApproval: ContainerOutput = {
          status: 'success',
          result: prompt,
          toolsUsed: [...new Set(toolsUsed)],
          outputPresentation: approvalOutputPresentation(),
          ...(artifacts.length > 0 ? { artifacts } : {}),
          toolExecutions,
          pendingApproval,
          tokenUsage: finalizeTokenUsage(tokenUsage),
          effectiveUserPrompt,
        };
        await emitRuntimeEvent({
          event: 'turn_end',
          status: waitingForApproval.status,
          toolsUsed: waitingForApproval.toolsUsed,
        });
        return waitingForApproval;
      }

      if (endsTurnDenied) {
        const denied = await handleToolDenial({
          approval,
          unrunCalls: toolCalls.slice(callIndex),
          history,
          recordResult: recordToolResult,
          toolExecutions,
          toolsUsed,
          artifacts,
          tokenUsage,
          effectiveUserPrompt,
        });
        if (denied) return denied;
        break;
      }

      const completed = await executePreparedToolCall(
        {
          call,
          approval,
        },
        toolCallHistory,
        toolCatalog,
      );
      if (completed.connectorApproval)
        return askConnector(completed, completed.connectorApproval);
      if (completed.boostOffer)
        return askBoost(completed, completed.boostOffer);
      if (completed.succeeded) {
        successfulToolCallsThisTurn += 1;
      }
      appendCompletedToolCall({
        turnToolHistory,
        completed,
        toolsUsed,
        toolExecutions,
        history,
        toolCallHistory,
        artifacts,
        artifactPaths,
      });
      callIndex += 1;
      steered = steerAfterToolCalls({
        history,
        unrunCalls: toolCalls.slice(callIndex),
        recordResult: recordToolResult,
      });
      if (steered) break;
    }
    if (steered) {
      stalledTurns = 0;
      continue;
    }
    stalledTurns = advanceStalledTurnCount({
      current: stalledTurns,
      toolCalls: toolCalls.length,
      successfulToolCalls: successfulToolCallsThisTurn,
    });
  }

  latestFinalAssistantText = joinSteeredReply(
    steeredReplyPrefix,
    latestFinalAssistantText,
  );
  collectRequestedArtifacts({
    artifacts,
    artifactPaths,
    startedAtMs: processStartedAt,
    finalText: latestFinalAssistantText,
    toolExecutions,
  });
  const error =
    stalledTurns >= maxStalledTurns
      ? `No successful tool progress for ${maxStalledTurns} consecutive model turns.`
      : `Ralph continuation limit reached (${ralphMaxExtraIterations} extra iterations) before a final STOP.`;
  const stopped: ContainerOutput = {
    status: 'error',
    result: latestFinalAssistantText || error,
    error,
    toolsUsed: [...new Set(toolsUsed)],
    outputPresentation: statusOutputPresentation(true),
    ...(artifacts.length > 0 ? { artifacts } : {}),
    toolExecutions,
    tokenUsage: finalizeTokenUsage(tokenUsage),
    effectiveUserPrompt,
  };
  await emitRuntimeEvent({
    event: 'turn_end',
    status: stopped.status,
    toolsUsed: stopped.toolsUsed,
  });
  return stopped;
}

/**
 * Main loop: read first request from stdin (with secrets), then poll IPC for follow-ups.
 */
function resolveTools(input: ContainerInput): ToolDefinition[] {
  mcpClientManager?.setApprovalContext(
    input.channelId === 'web'
      ? {
          session_id: input.sessionId,
          ...(input.agentId ? { agent_id: input.agentId } : {}),
        }
      : undefined,
  );
  mcpClientManager?.setAppsRequested(input.mcpApps === true);
  const mcpTools = mcpClientManager?.getAllToolDefinitions() || [];
  const dynamicPluginTools = getPluginToolDefinitions();
  let tools = [...TOOL_DEFINITIONS, ...dynamicPluginTools, ...mcpTools];
  if (input.allowedTools) {
    const isAllowed = compileToolPatterns(input.allowedTools);
    tools = tools.filter((tool) => isAllowed(tool.function.name));
  }
  if (Array.isArray(input.blockedTools) && input.blockedTools.length > 0) {
    const isBlocked = compileToolPatterns(input.blockedTools);
    tools = tools.filter((tool) => !isBlocked(tool.function.name));
  }
  tools = tools.filter(
    (tool) =>
      tool.function.name !== 'message' ||
      shouldOfferMessageTool(input.activeMessageChannels),
  );
  tools = adjustInboxCleanupTools(tools);
  tools = tools.map((tool) => {
    if (tool.function.name !== 'message') return tool;
    return {
      ...tool,
      function: {
        ...tool.function,
        description: getMessageToolDescription(
          input.channelId,
          input.activeMessageChannels,
        ),
      },
    };
  });
  // Sort alphabetically for deterministic tool ordering (request/cache stability)
  tools.sort((a, b) => a.function.name.localeCompare(b.function.name));
  return tools;
}

/**
 * MCP tool names a remote request keeps behind tool_catalog: every MCP tool in
 * `deferred` mode, else those of `tools` their server marks or whose server's
 * schemas exceed the per-server budget. Undefined keeps the plain tool array;
 * local requests use their own starter selection.
 */
function resolveDeferredTools(
  input: ContainerInput,
  tools: ToolDefinition[],
): Set<string> | undefined {
  if (!mcpClientManager) return undefined;
  const mcpNames = mcpClientManager
    .getAllToolDefinitions()
    .map((tool) => tool.function.name);
  const names = deferMcpToolsOverLimit(
    tools,
    input.mcpToolMode === 'deferred'
      ? mcpNames
      : mcpClientManager.getDeferLoadingToolNames(tools),
    mcpNames,
    resolveToolCountLimit(input.provider, input.model),
  );
  return names.length > 0 ? new Set(names) : undefined;
}

async function main(): Promise<void> {
  console.error(
    `[hybridclaw-agent] started, idle timeout ${IDLE_TIMEOUT_MS}ms`,
  );
  // This marks runtime process readiness only. Request-specific MCP, plugin,
  // media, and model setup still runs after input and before agent start.
  console.error('[hybridclaw-agent] ready for input');
  process.once('SIGINT', () => {
    writeInterruptedShutdownOutput('SIGINT');
    void shutdownAgentProcess(0, 'SIGINT');
  });
  process.once('SIGTERM', () => {
    writeInterruptedShutdownOutput('SIGTERM');
    void shutdownAgentProcess(0, 'SIGTERM');
  });

  // First request arrives via stdin (contains apiKey — never written to disk)
  const firstInput = await readFirstInput(
    createLineReader(process.stdin),
    syncMcpConfig,
  );
  await haltIfShuttingDown();
  inFlightInput = firstInput;
  const firstTurnHistory = createRequestTurnHistory(firstInput);
  activeTurnToolHistory = firstTurnHistory;
  beginSteerInbox(firstInput.requestId);
  setFileWriteReviewRequest(firstInput.sessionId, firstInput.requestId);
  // The stdin payload is the one input not on a tool-writable path; the secret
  // it carries authenticates every later input.json.
  setIpcAuthSecret(firstInput.ipcAuthSecret || '');
  applyRuntimeEnv(firstInput.runtimeEnv);
  storedApiKey = firstInput.apiKey;
  storedGatewayApiToken = firstInput.gatewayApiToken || '';
  storedRequestHeaders = { ...(firstInput.requestHeaders || {}) };
  const firstRequestHeaders = withHybridAICorrelationHeaders({
    provider: firstInput.provider,
    sessionId: firstInput.sessionId,
    runId: firstInput.runId,
    agentId: firstInput.agentId,
    channelId: firstInput.channelId,
    client: firstInput.client,
    requestHeaders: storedRequestHeaders,
  });
  const firstTaskModels = resolveTaskModelsForRequest(firstInput.taskModels);

  console.error(
    `[hybridclaw-agent] processing first request (${firstInput.messages.length} messages)`,
  );

  await syncMcpConfig(firstInput.mcpServers);
  resetSideEffects();
  setEligibleSkillsCatalog(firstInput.skillCatalog);
  setScheduleSideEffectsEnabled(
    firstInput.scheduleSideEffectsEnabled !== false,
  );
  setSessionContext(firstInput.sessionId);
  setFileWriteGuardSession(
    firstInput.sessionId,
    firstInput.fileWriteGuardSessionId,
    firstInput.fileWriteGuardUserPrompt,
  );
  setToolCallLimits(firstInput);
  approvalRuntime.setSession(firstInput.sessionId, firstInput.approvalUserId);
  approvalRuntime.setBrowserProvider(firstInput.browserProvider);
  setPersistentBashStateEnabled(firstInput.persistBashState !== false);
  setPluginTools(firstInput.pluginTools);
  setGatewayContext(
    firstInput.gatewayBaseUrl,
    firstInput.gatewayApiToken,
    firstInput.channelId,
    firstInput.configuredDiscordChannels,
    firstInput.browserProvider,
    firstInput.sessionId,
    firstInput.agentId,
    firstInput.browserAllowPrivateNetwork,
  );
  setApprovalEmailSender(firstInput.emailSender);
  setWebSearchConfig(firstInput.webSearch);
  setModelContext({
    provider: firstInput.provider,
    providerMethod: firstInput.providerMethod,
    baseUrl: firstInput.baseUrl,
    apiKey: storedApiKey,
    model: firstInput.model,
    chatbotId: firstInput.chatbotId,
    requestHeaders: firstRequestHeaders,
    maxTokens: firstInput.maxTokens,
    executionDeadlineAtMs: firstInput.executionDeadlineAtMs,
    modelBehavior: firstInput.modelBehavior,
    debugModelResponses: firstInput.debugModelResponses === true,
    isLocal: firstInput.isLocal,
    contextWindow: firstInput.contextWindow,
    thinkingFormat: firstInput.thinkingFormat,
  });
  setTaskModelPolicies(firstTaskModels);
  setMediaContext(
    firstInput.media,
    firstInput.readableMediaPaths,
    firstInput.visualMediaAllowed,
    firstInput.primaryModelSupportsVisualMedia,
  );
  const firstVisionMessages = await injectNativeVisionContent({
    messages: firstInput.messages,
    model: firstInput.model,
    media: firstInput.media,
  });
  const firstMessages = await injectNativeAudioContent({
    messages: firstVisionMessages,
    provider: firstInput.provider,
    media: firstInput.media,
    audioTranscriptsPrepended: firstInput.audioTranscriptsPrepended,
  });
  const firstPrelude = await resolveApprovalPrelude(
    firstInput,
    firstMessages,
    firstTurnHistory,
  );
  const firstPromptOverride = firstPrelude?.replayPrompt;
  const firstApprovedToolCall = firstPrelude?.approvedToolCall;
  const firstPreparedMessages = firstPromptOverride
    ? replaceLatestUserPrompt(firstMessages, firstPromptOverride)
    : firstMessages;
  const firstMessagesForRequest = injectSkillCacheHint(firstPreparedMessages);
  configureSafetyRules(firstInput.disabledSafetyRules);
  approvalRuntime.setApprovalMode({
    mode: firstInput.approvalMode,
    neverApproveTools: firstInput.fullAutoNeverApproveTools,
    approvalUserIsBot: firstInput.approvalUserIsBot,
    dryRun: firstInput.dryRun,
  });

  let firstOutput: ContainerOutput;
  if (firstPrelude?.immediateMessage && !firstPromptOverride) {
    firstOutput = {
      status: 'success',
      result: firstPrelude.immediateMessage,
      pendingApproval: firstPrelude.pendingApproval,
      toolsUsed: [],
      toolExecutions: [],
      effectiveUserPrompt: latestUserPrompt(firstMessagesForRequest),
    };
    console.error('[approval] resolved user response without model run');
  } else {
    const firstTools = resolveTools(firstInput);
    firstOutput = await processRequestWithMediaFallback(firstInput.messages, {
      turnToolHistory: firstTurnHistory,
      sessionId: firstInput.sessionId,
      promptCacheKey: firstInput.promptCacheKey,
      messages: firstMessagesForRequest,
      apiKey: storedApiKey,
      baseUrl: firstInput.baseUrl,
      provider: firstInput.provider,
      providerMethod: firstInput.providerMethod,
      isLocal: firstInput.isLocal,
      contextWindow: firstInput.contextWindow,
      modelBehavior: firstInput.modelBehavior,
      thinkingFormat: firstInput.thinkingFormat,
      reasoningEffort: firstInput.reasoningEffort,
      model: firstInput.model,
      chatbotId: firstInput.chatbotId,
      enableRag: firstInput.enableRag,
      requestHeaders: firstRequestHeaders,
      tools: firstTools,
      blockedTools: firstInput.blockedTools,
      localToolMode: firstInput.localToolMode,
      localStarterTools: firstInput.localStarterTools,
      localDiscoveryDisabled: firstInput.blockedTools?.includes('tool_catalog'),
      deferredTools: resolveDeferredTools(firstInput, firstTools),
      taskModels: firstTaskModels,
      contextGuard: firstInput.contextGuard,
      channelId: firstInput.channelId,
      skipContainerSystemPrompt: firstInput.skipContainerSystemPrompt === true,
      streamTextDeltas: firstInput.streamTextDeltas === true,
      debugModelResponses: firstInput.debugModelResponses === true,
      maxTokens: firstInput.maxTokens,
      executionDeadlineAtMs: firstInput.executionDeadlineAtMs,
      effectiveUserPromptOverride: firstPromptOverride,
      ralphMaxIterationsOverride: firstInput.ralphMaxIterations,
      escalationTarget: firstInput.escalationTarget,
      approvedToolCall: firstApprovedToolCall,
    });
  }

  await replyToRequest(
    firstInput,
    withApprovalReplyUsage(firstOutput, firstPrelude, firstTurnHistory),
  );
  console.error(
    `[hybridclaw-agent] first request complete: ${firstOutput.status}`,
  );

  // Subsequent requests come via IPC file polling
  let idleDeadlineAt = Date.now() + IDLE_TIMEOUT_MS;
  while (true) {
    const input = await waitForInput(Math.max(0, idleDeadlineAt - Date.now()));

    if (!input) {
      // Idle timeout; if shutdown already started, this joins it.
      await shutdownAgentProcess(0, 'idle timeout');
      return;
    }
    if (input.healthCheck?.nonce) {
      // Answering a liveness probe must not extend the idle deadline —
      // otherwise frequent polling keeps an idle process alive forever.
      writeHealthOutput({
        status: 'success',
        result: `HEALTH_OK:${input.healthCheck.nonce}`,
        toolsUsed: [],
        toolExecutions: [],
      });
      continue;
    }

    inFlightInput = input;
    const requestTurnHistory = createRequestTurnHistory(input);
    activeTurnToolHistory = requestTurnHistory;
    beginSteerInbox(input.requestId);
    setFileWriteReviewRequest(input.sessionId, input.requestId);
    applyRuntimeEnv(input.runtimeEnv);

    // Use stored apiKey — IPC file no longer contains it
    const apiKey = input.apiKey || storedApiKey;
    const requestHeaders = withHybridAICorrelationHeaders({
      provider: input.provider,
      sessionId: input.sessionId,
      runId: input.runId,
      agentId: input.agentId,
      channelId: input.channelId,
      client: input.client,
      requestHeaders:
        input.requestHeaders && Object.keys(input.requestHeaders).length > 0
          ? input.requestHeaders
          : storedRequestHeaders,
    });
    if (input.apiKey) storedApiKey = input.apiKey;
    if (input.requestHeaders && Object.keys(input.requestHeaders).length > 0) {
      storedRequestHeaders = { ...input.requestHeaders };
    }
    const taskModels = resolveTaskModelsForRequest(input.taskModels);

    console.error(
      `[hybridclaw-agent] processing request (${input.messages.length} messages)`,
    );

    await syncMcpConfig(input.mcpServers);
    resetSideEffects();
    setEligibleSkillsCatalog(input.skillCatalog);
    setScheduleSideEffectsEnabled(input.scheduleSideEffectsEnabled !== false);
    setSessionContext(input.sessionId);
    setFileWriteGuardSession(
      input.sessionId,
      input.fileWriteGuardSessionId,
      input.fileWriteGuardUserPrompt,
    );
    setToolCallLimits(input);
    approvalRuntime.setSession(input.sessionId, input.approvalUserId);
    approvalRuntime.setBrowserProvider(input.browserProvider);
    setPersistentBashStateEnabled(input.persistBashState !== false);
    setPluginTools(input.pluginTools);
    // Follow-up files carry no gateway token; reuse the one from stdin (a change
    // re-spawns the worker with a fresh stdin payload).
    if (input.gatewayApiToken) storedGatewayApiToken = input.gatewayApiToken;
    setGatewayContext(
      input.gatewayBaseUrl,
      storedGatewayApiToken,
      input.channelId,
      input.configuredDiscordChannels,
      input.browserProvider,
      input.sessionId,
      input.agentId,
      input.browserAllowPrivateNetwork,
    );
    setApprovalEmailSender(input.emailSender);
    setWebSearchConfig(input.webSearch);
    setModelContext({
      provider: input.provider,
      providerMethod: input.providerMethod,
      baseUrl: input.baseUrl,
      apiKey,
      model: input.model,
      chatbotId: input.chatbotId,
      requestHeaders,
      maxTokens: input.maxTokens,
      executionDeadlineAtMs: input.executionDeadlineAtMs,
      modelBehavior: input.modelBehavior,
      debugModelResponses: input.debugModelResponses === true,
      isLocal: input.isLocal,
      contextWindow: input.contextWindow,
      thinkingFormat: input.thinkingFormat,
    });
    setTaskModelPolicies(taskModels);
    setMediaContext(
      input.media,
      input.readableMediaPaths,
      input.visualMediaAllowed,
      input.primaryModelSupportsVisualMedia,
    );
    const visionPreparedMessages = await injectNativeVisionContent({
      messages: input.messages,
      model: input.model,
      media: input.media,
    });
    const preparedMessages = await injectNativeAudioContent({
      messages: visionPreparedMessages,
      provider: input.provider,
      media: input.media,
      audioTranscriptsPrepended: input.audioTranscriptsPrepended,
    });
    configureSafetyRules(input.disabledSafetyRules);
    approvalRuntime.setApprovalMode({
      mode: input.approvalMode,
      neverApproveTools: input.fullAutoNeverApproveTools,
      approvalUserIsBot: input.approvalUserIsBot,
      dryRun: input.dryRun,
    });
    const prelude = await resolveApprovalPrelude(
      input,
      preparedMessages,
      requestTurnHistory,
    );
    const promptOverride = prelude?.replayPrompt;
    const approvedToolCall = prelude?.approvedToolCall;
    const messagesForRequest = promptOverride
      ? replaceLatestUserPrompt(preparedMessages, promptOverride)
      : preparedMessages;
    const messagesForRequestWithSkillCache =
      injectSkillCacheHint(messagesForRequest);

    if (prelude?.immediateMessage && !promptOverride) {
      const immediate: ContainerOutput = {
        status: 'success',
        result: prelude.immediateMessage,
        pendingApproval: prelude.pendingApproval,
        toolsUsed: [],
        toolExecutions: [],
        effectiveUserPrompt: latestUserPrompt(messagesForRequestWithSkillCache),
      };
      await replyToRequest(
        input,
        withApprovalReplyUsage(immediate, prelude, requestTurnHistory),
      );
      idleDeadlineAt = Date.now() + IDLE_TIMEOUT_MS;
      console.error('[approval] resolved user response without model run');
      continue;
    }

    const requestTools = resolveTools(input);
    const output = await processRequestWithMediaFallback(input.messages, {
      turnToolHistory: requestTurnHistory,
      sessionId: input.sessionId,
      promptCacheKey: input.promptCacheKey,
      messages: messagesForRequestWithSkillCache,
      apiKey,
      baseUrl: input.baseUrl,
      provider: input.provider,
      providerMethod: input.providerMethod,
      isLocal: input.isLocal,
      contextWindow: input.contextWindow,
      modelBehavior: input.modelBehavior,
      thinkingFormat: input.thinkingFormat,
      reasoningEffort: input.reasoningEffort,
      model: input.model,
      chatbotId: input.chatbotId,
      enableRag: input.enableRag,
      requestHeaders,
      tools: requestTools,
      blockedTools: input.blockedTools,
      localToolMode: input.localToolMode,
      localStarterTools: input.localStarterTools,
      localDiscoveryDisabled: input.blockedTools?.includes('tool_catalog'),
      deferredTools: resolveDeferredTools(input, requestTools),
      taskModels,
      contextGuard: input.contextGuard,
      channelId: input.channelId,
      skipContainerSystemPrompt: input.skipContainerSystemPrompt === true,
      streamTextDeltas: input.streamTextDeltas === true,
      debugModelResponses: input.debugModelResponses === true,
      maxTokens: input.maxTokens,
      executionDeadlineAtMs: input.executionDeadlineAtMs,
      effectiveUserPromptOverride: promptOverride,
      ralphMaxIterationsOverride: input.ralphMaxIterations,
      escalationTarget: input.escalationTarget,
      approvedToolCall,
    });

    await replyToRequest(
      input,
      withApprovalReplyUsage(output, prelude, requestTurnHistory),
    );
    idleDeadlineAt = Date.now() + IDLE_TIMEOUT_MS;
    console.error(`[hybridclaw-agent] request complete: ${output.status}`);
  }
}

main().catch((err) => {
  console.error('Container agent fatal error:', err);
  void shutdownAgentProcess(1, 'fatal error', {
    status: 'error',
    result: null,
    toolsUsed: [],
    error: `Unhandled error: ${errorMessage(err)}`,
  });
});
