/**
 * Validates replayable tool history and applies confidential placeholders.
 * Host state stays agent-owned; pixel permission is independent of model
 * capability. Every caller is subject to the monthly agent budget before
 * worker execution. Audit records never become authoritative instructions.
 */
import { randomUUID } from 'node:crypto';
import {
  ExecutionDeadlineError,
  resolveExecutionDeadline,
  throwIfExecutionDeadlineExceeded,
} from '@hybridclaw/shared/execution-deadline';
import {
  createTokenUsageStats,
  validateTokenUsage,
} from '@hybridclaw/shared/token-usage';
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import { makeAuditRunId } from '../audit/audit-events.js';
import { findAgentBudgetHardStop } from '../board/budget-chip.js';
import { HYBRIDAI_MODEL } from '../config/config.js';
import { hostWorkspaceStateRoot } from '../infra/host-workspace.js';
import { logger } from '../logger.js';
import { injectPdfContextMessages } from '../media/pdf-context.js';
import { withSpan } from '../observability/otel.js';
import { canModelAcceptVisualMedia } from '../providers/model-catalog.js';
import {
  createConfidentialRuntimeContext,
  getConfidentialRuleSet,
  isConfidentialRedactionEnabled,
} from '../security/confidential-runtime.js';
import { withResolvedSecretLeakRules } from '../security/secret-leak-corpus.js';
import {
  sanitizeToolHistory,
  transformToolHistory,
} from '../session/tool-history.js';
import type { ContainerOutput } from '../types/container.js';
import type {
  PendingApproval,
  ToolExecution,
  ToolProgressEvent,
} from '../types/execution.js';
import { createConfidentialLeakMiddlewareSkill } from './confidential-middleware.js';
import { getExecutor } from './executor.js';
import type { ExecutorRequest } from './executor-types.js';
import {
  applyClassifierMiddleware,
  getLatestUserTextContent,
  type MiddlewareEvent,
} from './middleware.js';
import { restoreSpilledToolResults } from './spilled-tool-results.js';
import { mergeBlockedToolNames } from './tool-policy.js';

const TOOL_EXECUTION_REHYDRATE_FIELDS: ReadonlyArray<keyof ToolExecution> = [
  'arguments',
  'result',
  'blockedReason',
  'approvalIntent',
  'approvalReason',
];

const PENDING_APPROVAL_REHYDRATE_FIELDS: ReadonlyArray<keyof PendingApproval> =
  ['prompt', 'intent', 'reason'];

const TOOL_PROGRESS_REHYDRATE_FIELDS: ReadonlyArray<keyof ToolProgressEvent> = [
  'preview',
];

function firstEscalationEvent(
  events: readonly MiddlewareEvent[],
): MiddlewareEvent | null {
  return events.find((event) => event.action === 'escalate') || null;
}

function escalationEvents(
  events: readonly MiddlewareEvent[],
): MiddlewareEvent[] {
  return events.filter((event) => event.action === 'escalate');
}

function safeMiddlewareLabel(value: string): string {
  const normalized = value.replace(/[^\w:.-]/g, '_').slice(0, 120);
  return normalized || 'unknown';
}

function buildMiddlewarePendingApproval(params: {
  event: MiddlewareEvent;
  escalationTarget: PendingApproval['escalationTarget'];
}): PendingApproval {
  const approvalId = `mw-${randomUUID().slice(0, 8)}`;
  const reason =
    params.event.reason || 'Middleware requested operator escalation.';
  const middlewareId = safeMiddlewareLabel(params.event.skillId);
  return {
    approvalId,
    prompt: [
      'Middleware escalation requires operator review before this response is delivered.',
      `Middleware: ${middlewareId}`,
      `Route: ${params.event.route || 'approval_request'}`,
      `Why: ${reason}`,
      `Approval ID: ${approvalId}`,
      'Reply `yes` to approve once, or `no` to deny.',
    ].join('\n'),
    intent: `Review middleware escalation for ${middlewareId}`,
    reason,
    allowSession: false,
    allowAgent: false,
    allowAll: false,
    expiresAt: null,
    ...(params.escalationTarget
      ? { escalationTarget: params.escalationTarget }
      : {}),
  };
}

function buildMiddlewareToolExecution(params: {
  event: MiddlewareEvent;
  pendingApproval: PendingApproval;
  escalationTarget: PendingApproval['escalationTarget'];
}): ToolExecution {
  return {
    name: `middleware:${safeMiddlewareLabel(params.event.skillId)}`,
    arguments: '{}',
    result: params.pendingApproval.prompt,
    durationMs: 0,
    isError: false,
    blocked: true,
    blockedReason: params.event.reason,
    approvalTier: 'red',
    approvalBaseTier: 'red',
    autonomyLevel: 'confirm-each',
    stakes: 'high',
    escalationRoute: 'approval_request',
    ...(params.escalationTarget
      ? { escalationTarget: params.escalationTarget }
      : {}),
    approvalDecision: 'required',
    approvalActionKey: `middleware:${params.event.skillId}:escalate`,
    approvalIntent: params.pendingApproval.intent,
    approvalReason: params.pendingApproval.reason,
    approvalRequestId: params.pendingApproval.approvalId,
    approvalAllowSession: false,
    approvalAllowAgent: false,
    approvalAllowAll: false,
  };
}

export async function runAgent(
  params: ExecutorRequest,
): Promise<ContainerOutput> {
  const executionDeadlineAtMs = resolveExecutionDeadline(
    params.maxWallClockMs,
    params.executionDeadlineAtMs,
  );
  return withSpan(
    'hybridclaw.agent.run',
    {
      'hybridclaw.session_id': params.sessionId,
      'hybridclaw.agent_id': params.agentId || '',
      'hybridclaw.model': params.model || '',
    },
    async () => {
      try {
        throwIfExecutionDeadlineExceeded(executionDeadlineAtMs);
        return await runAgentInner({ ...params, executionDeadlineAtMs });
      } catch (error) {
        if (!(error instanceof ExecutionDeadlineError)) throw error;
        return {
          status: 'error',
          result: null,
          toolsUsed: [],
          toolExecutions: [],
          error: error.message,
          tokenUsage: createTokenUsageStats(),
        };
      }
    },
  );
}

async function runAgentInner(
  params: ExecutorRequest,
): Promise<ContainerOutput> {
  const sessionId = params.sessionId;
  const chatbotId = params.chatbotId;
  const model = params.model || HYBRIDAI_MODEL;
  const agentId = params.agentId || DEFAULT_AGENT_ID;
  const hardStop = findAgentBudgetHardStop(agentId);
  if (hardStop) {
    return {
      status: 'error',
      result: null,
      toolsUsed: [],
      error: hardStop.error,
    };
  }
  const channelId = params.channelId || '';
  const media = params.media;
  const blockedTools = mergeBlockedToolNames({ explicit: params.blockedTools });
  const executor = getExecutor(params.executorModeOverride);
  const workspaceRoot =
    params.workspacePathOverride || executor.getWorkspacePath(agentId);
  const stateRoot =
    executor === getExecutor('host')
      ? hostWorkspaceStateRoot(params)
      : workspaceRoot;
  // Unknown model capabilities are negotiated through the endpoint; explicit
  // media rejection falls back to text. Confidential text redaction cannot
  // sanitize PDF bytes or pixels, so it disables binary delivery, including replay.
  const visualMediaAllowed = !isConfidentialRedactionEnabled();
  const primaryModelSupportsVisualMedia =
    await canModelAcceptVisualMedia(model);
  const preparedMessages = await injectPdfContextMessages({
    messages: params.messages,
    workspaceRoot,
    stateRoot,
    media,
    visualMediaAllowed: visualMediaAllowed && primaryModelSupportsVisualMedia,
  });
  const confidentialRuleSet = isConfidentialRedactionEnabled()
    ? withResolvedSecretLeakRules(sessionId, getConfidentialRuleSet())
    : null;
  const confidentialAuditRunId = makeAuditRunId('secret-redaction');
  const confidential = confidentialRuleSet
    ? createConfidentialRuntimeContext(confidentialRuleSet, {
        audit: { sessionId, runId: confidentialAuditRunId },
      })
    : createConfidentialRuntimeContext({ rules: [], sourcePath: null });
  const confidentialLeakMiddleware =
    createConfidentialLeakMiddlewareSkill(confidentialRuleSet);
  const dehydratedMessages = confidential.dehydrate(
    preparedMessages,
    'agent.messages',
  );
  throwIfExecutionDeadlineExceeded(params.executionDeadlineAtMs);
  const workerOutput = await executor.exec({
    ...params,
    sessionId,
    messages: dehydratedMessages,
    fileWriteGuardUserPrompt:
      params.fileWriteGuardUserPrompt === undefined
        ? undefined
        : confidential.dehydrate(
            [{ content: params.fileWriteGuardUserPrompt }],
            'agent.file_write_guard_request',
          )[0].content,
    visualMediaAllowed,
    primaryModelSupportsVisualMedia,
    chatbotId,
    model,
    agentId,
    workspacePathOverride: params.workspacePathOverride,
    workspaceDisplayRootOverride: params.workspaceDisplayRootOverride,
    skipContainerSystemPrompt: params.skipContainerSystemPrompt,
    maxTokens: params.maxTokens,
    maxWallClockMs: params.maxWallClockMs,
    inactivityTimeoutMs: params.inactivityTimeoutMs,
    bashProxy: params.bashProxy,
    channelId,
    media,
    blockedTools,
    // Notes reach the worker as written; with confidential redaction on they
    // could carry what `dehydrate` keeps from it, so they go as their own turns.
    steerInbox: confidential.enabled ? undefined : params.steerInbox,
    onTextDelta: confidentialLeakMiddleware
      ? undefined
      : confidential.wrapDelta(params.onTextDelta, 'agent.text_delta'),
    onThinkingDelta: confidentialLeakMiddleware
      ? undefined
      : confidential.wrapDelta(params.onThinkingDelta, 'agent.thinking_delta'),
    onToolProgress: confidential.wrapEvent(
      params.onToolProgress,
      TOOL_PROGRESS_REHYDRATE_FIELDS,
      'agent.tool_progress',
    ),
    onApprovalProgress: confidential.wrapEvent(
      params.onApprovalProgress,
      PENDING_APPROVAL_REHYDRATE_FIELDS,
      'agent.approval_progress',
    ),
  });
  // The turn is over: release text held back for a possible placeholder.
  confidential.flushDeltas();
  if (workerOutput.tokenUsage !== undefined) {
    try {
      workerOutput.tokenUsage = validateTokenUsage(workerOutput.tokenUsage);
    } catch (cause) {
      throw new Error('Worker returned invalid model usage metadata.', {
        cause,
      });
    }
  }
  // Before rehydration: saved result files hold the text the worker saw.
  const output = restoreSpilledToolResults(workerOutput, {
    sessionId,
    workspaceRoot: stateRoot,
  });
  if (output.toolHistory)
    output.toolHistory = sanitizeToolHistory(output.toolHistory);
  if (output.toolHistoryForReplay)
    output.toolHistoryForReplay = sanitizeToolHistory(
      output.toolHistoryForReplay,
    );
  if (!confidential.enabled) return output;
  const rehydratedToolExecutions = output.toolExecutions?.map(
    (execution) =>
      confidential.rehydrateFields(
        execution,
        TOOL_EXECUTION_REHYDRATE_FIELDS,
        'agent.tool_executions',
      ) ?? execution,
  );
  const rehydratedPendingApproval = confidential.rehydrateFields(
    output.pendingApproval,
    PENDING_APPROVAL_REHYDRATE_FIELDS,
    'agent.pending_approval',
  );
  const rehydratedOutput: ContainerOutput = {
    ...output,
    result: output.result
      ? confidential.rehydrate(output.result, 'agent.result')
      : output.result,
    error: output.error
      ? confidential.rehydrate(output.error, 'agent.error')
      : output.error,
    fileWriteGuardUserPrompt: output.fileWriteGuardUserPrompt
      ? confidential.rehydrate(
          output.fileWriteGuardUserPrompt,
          'agent.file_write_guard_request',
        )
      : output.fileWriteGuardUserPrompt,
    effectiveUserPrompt: output.effectiveUserPrompt
      ? confidential.rehydrate(
          output.effectiveUserPrompt,
          'agent.effective_user_prompt',
        )
      : output.effectiveUserPrompt,
    toolHistory: output.toolHistory
      ? transformToolHistory(output.toolHistory, (text) =>
          confidential.rehydrate(text, 'agent.tool_history'),
        )
      : undefined,
    toolHistoryForReplay: output.toolHistoryForReplay
      ? transformToolHistory(output.toolHistoryForReplay, (text) =>
          confidential.rehydrate(text, 'agent.tool_history_replay'),
        )
      : undefined,
    toolExecutions: rehydratedToolExecutions ?? output.toolExecutions,
    pendingApproval: rehydratedPendingApproval ?? output.pendingApproval,
  };
  if (!confidentialLeakMiddleware || !rehydratedOutput.result) {
    return rehydratedOutput;
  }

  const middlewareOutcome = await applyClassifierMiddleware(
    'post_receive',
    [confidentialLeakMiddleware],
    {
      sessionId,
      agentId,
      channelId,
      model,
      messages: preparedMessages,
      userContent: getLatestUserTextContent(preparedMessages),
      resultText: rehydratedOutput.result,
      toolExecutions: rehydratedOutput.toolExecutions,
    },
  );
  const escalationEvent = firstEscalationEvent(middlewareOutcome.events);
  if (escalationEvent) {
    for (const extraEvent of escalationEvents(middlewareOutcome.events).slice(
      1,
    )) {
      logger.warn(
        {
          sessionId,
          agentId,
          channelId,
          middlewareId: safeMiddlewareLabel(extraEvent.skillId),
          route: extraEvent.route,
          reason: extraEvent.reason,
        },
        'Additional middleware escalation observed after primary escalation',
      );
    }
    const pendingApproval = buildMiddlewarePendingApproval({
      event: escalationEvent,
      escalationTarget: params.escalationTarget,
    });
    params.onApprovalProgress?.(pendingApproval);
    return {
      ...rehydratedOutput,
      result: pendingApproval.prompt,
      pendingApproval,
      toolExecutions: [
        ...(rehydratedOutput.toolExecutions || []),
        buildMiddlewareToolExecution({
          event: escalationEvent,
          pendingApproval,
          escalationTarget: params.escalationTarget,
        }),
      ],
    };
  }

  return {
    ...rehydratedOutput,
    result: middlewareOutcome.resultText,
  };
}
