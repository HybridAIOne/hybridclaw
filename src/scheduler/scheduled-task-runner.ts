import { errorMessage } from '@hybridclaw/shared/errors';
import { runAgent } from '../agent/agent.js';
import {
  buildConversationContext,
  feedEditionInput,
} from '../agent/conversation.js';
import {
  hasFollowUpMarker,
  isPersonalFollowUp,
  PERSONAL_FOLLOW_UP_RUN,
} from '../agent/routine-prompt.js';
import { isSilentReply } from '../agent/silent-reply.js';
import {
  emitToolExecutionAuditEvents,
  makeAuditRunId,
  recordAuditEvent,
  turnToolSummary,
} from '../audit/audit-events.js';
import { getChannel } from '../channels/channel-registry.js';
import {
  ASK_QUESTIONS_TOOL,
  DRAFT_TRANSFER_TOOL,
  SHOW_DASHBOARD_TOOL,
  SHOW_WIDGET_TOOL,
} from '../gateway/app-widgets.js';
import { rememberApproval } from '../gateway/chat-approval-review.js';
import { recordGatewayRoutingUsage } from '../gateway/chat-routing-trace.js';
import {
  beginDeviceDataTurn,
  blockDeviceDataToolUnlessShared,
} from '../gateway/device-data.js';
import { replyWithEmailDraft, turnEmailDraft } from '../gateway/email-draft.js';
import { resolveScheduledRoute } from '../gateway/flavour-routing.js';
import type { ProactiveMessagePayload } from '../gateway/fullauto-runtime.js';
import { executeModelRouting } from '../gateway/model-routing-execution.js';
import { webNotificationSessionOperator } from '../gateway/web-notification-store.js';
import { agentWorkspaceDir } from '../infra/ipc.js';
import { getSessionById, setMessageEmailDraft } from '../memory/db.js';
import { getJob } from '../memory/jobs.js';
import { memoryService } from '../memory/memory-service.js';
import { resolveModelProvider } from '../providers/factory.js';
import { getModelCatalogMetadata } from '../providers/model-catalog.js';
import {
  isScopeRunError,
  resolveScopeRun,
  scopeRunAgentParams,
} from '../scopes/scope-run.js';
import { buildSessionContext } from '../session/session-context.js';
import { scheduledRunSessionKey } from '../session/session-key.js';
import { appendSessionTranscript } from '../session/session-transcripts.js';
import { buildEligibleSkillCatalog } from '../skills/skill-catalog.js';
import { todoOwnerOf } from '../todos/todo-store.js';
import {
  trackedOwningTask,
  trackedTaskPrompt,
} from '../tracking/track-store.js';
import type { ToolExecution } from '../types/execution.js';
import { buildMediaGenerationUsageEvents } from '../usage/media-generation-usage.js';
import {
  explicitUsageCostSource,
  resolveUsageCostUsdAfterMetadataRefresh,
} from '../usage/model-cost.js';
import { captureRoutingTrace } from '../usage/routing-trace.js';
import { type CostedModelCall, taskCostFromCalls } from '../usage/task-cost.js';
import {
  enqueueTokenUsage,
  readCacheTokenUsage,
} from '../usage/token-usage-buffer.js';
import { recordWorkerAuxiliaryUsage } from '../usage/worker-model-usage.js';
import { startWork, updateWork } from '../work/work-store.js';
import { beginWork, workPrompt } from '../work/work-tool.js';
import { isConnectorEventCurrent } from './connector-events.js';
import {
  buildModelUsageAuditStats,
  recordModelUsageAuditEvent,
} from './model-usage.js';
import {
  cronPromptHead,
  dbTaskLabel,
  type SchedulerDispatchRequest,
} from './scheduler.js';
import { taskRevision } from './task-revision.js';
import { noteTaskRun } from './task-runs.js';

// One day (engineering choice, 2026-10-03): background work must not use an old phone snapshot.
const MAX_DEVICE_AGE_MS = 24 * 60 * 60 * 1000;

export async function runIsolatedScheduledTask(params: {
  taskId: number;
  originSessionId?: string;
  taskOwner?: SchedulerDispatchRequest['taskOwner'];
  prompt: string;
  channelId: string;
  chatbotId: string;
  model: string;
  modelPinned?: boolean;
  reasoningEffort?: import('@hybridclaw/contracts/reasoning-effort').ReasoningEffort;
  agentId: string;
  sessionId?: string;
  sessionKey?: string;
  mainSessionKey?: string;
  /** The run's row in its task's run history, if it has one. */
  taskRunId?: number;
  /**
   * Resumes the run's session: `prompt` is this user's answer to the
   * approval it paused on, already claimed for them
   * (`gateway/scheduled-approval-answer.ts`).
   */
  approver?: string;
  onResult: (result: ProactiveMessagePayload) => void | Promise<void>;
  onError: (error: unknown) => void;
}): Promise<void> {
  const {
    taskId,
    taskOwner,
    prompt: storedPrompt,
    channelId,
    chatbotId,
    agentId,
    sessionId,
    sessionKey,
    mainSessionKey,
    onResult,
    onError,
  } = params;
  const cronSessionId = scheduledRunSessionKey(agentId, taskId, sessionKey);
  const activeSessionId = String(sessionId || '').trim() || cronSessionId;
  if (!memoryService.getSessionById(activeSessionId))
    memoryService.getOrCreateSession(activeSessionId, null, channelId, agentId);
  const runId = makeAuditRunId('cron');
  const startedAt = Date.now();

  const workspacePath = agentWorkspaceDir(agentId);
  const sessionContext = buildSessionContext({
    source: {
      channelKind: 'scheduler',
      chatId: channelId,
      chatType: 'cron',
      userId: 'scheduler',
      userName: 'scheduler',
      guildId: null,
    },
    agentId,
    sessionId: activeSessionId,
    sessionKey: cronSessionId,
    mainSessionKey: mainSessionKey?.trim() || cronSessionId,
  });
  const task = getJob(taskId, { kind: 'scheduled_task' });
  if (task?.event_parent_id && !isConnectorEventCurrent(task)) return;
  // A one-shot task is gone once it ran; an answer keeps the run's scope.
  const taskSessionId =
    task?.session_id ?? (params.approver ? params.originSessionId : undefined);
  const taskSession = taskSessionId ? getSessionById(taskSessionId) : null;
  // Only the task's owner can answer its run's approvals (rememberApproval below).
  const owner =
    params.approver ??
    (task?.enabled &&
    task.channel_id === channelId &&
    taskOwner?.userId === task.owner_user_id &&
    taskOwner?.sessionId === task.session_id &&
    (task.prompt === storedPrompt ||
      storedPrompt.startsWith(
        cronPromptHead(dbTaskLabel(task.id), task.prompt),
      )) &&
    taskSession?.agent_id === agentId
      ? task.owner_user_id
      : undefined);
  // The cron wrapper prefixes the title, preserving the second line. The
  // original check can disappear while the gateway prepares the session.
  const followUp = !params.approver && task && isPersonalFollowUp(task);
  const withdrawn =
    !params.approver &&
    taskOwner &&
    channelId === 'web' &&
    hasFollowUpMarker(storedPrompt) &&
    (!task || (params.taskRunId && !task.last_run));
  if (withdrawn || (followUp && !owner)) {
    noteTaskRun(params.taskRunId, { skipped: true });
    return;
  }
  // The work tool only answers a verified owner, so only their runs are told to use it.
  const taskPrompt =
    params.approver || followUp
      ? storedPrompt
      : trackedTaskPrompt(taskId, storedPrompt);
  const noticePrompt = task?.event_parent_id
    ? getJob(task.event_parent_id, { kind: 'scheduled_task' })?.prompt
    : task?.prompt;
  // An opt-in policy can be woken by a connector event as well as by cron.
  const noticeEvidence = Boolean(
    !params.approver &&
      channelId === 'web' &&
      task?.reply_only &&
      /^\[[^\]\r\n]+\] \[notice-evidence\](?:\s|$)/.test(noticePrompt ?? ''),
  );
  let prompt = owner ? workPrompt(taskPrompt, noticeEvidence) : taskPrompt;
  if (followUp) prompt += `\n\n${PERSONAL_FOLLOW_UP_RUN}`;
  const trackedItem = trackedOwningTask(taskId);
  startWork({
    id: runId,
    ...(trackedItem &&
    owner &&
    trackedItem.followThrough?.owner === owner &&
    taskSession
      ? { trackedItem: { scope: todoOwnerOf(taskSession), id: trackedItem.id } }
      : {}),
    agentId,
    owner: owner ?? null,
    sessionId: params.originSessionId ?? sessionId ?? activeSessionId,
    runSessionId: activeSessionId,
    taskId: taskId > 0 ? taskId : null,
    ...(noticeEvidence ? { noticeEvidence: true } : {}),
  });
  // A task made in a scoped chat runs in its scope, with the scope's limits.
  const scopeRun = await resolveScopeRun(taskSession, agentId);
  if (isScopeRunError(scopeRun)) {
    onError(new Error(scopeRun.error));
    return;
  }
  const selection = await captureRoutingTrace(() =>
    resolveScheduledRoute({
      agentId,
      model: params.model,
      sessionId: activeSessionId,
      sessionKey: taskSession?.session_key ?? '',
      text:
        task &&
        storedPrompt.startsWith(
          cronPromptHead(dbTaskLabel(task.id), task.prompt),
        )
          ? task.prompt
          : storedPrompt,
      pinned: Boolean(
        params.approver || params.modelPinned || params.reasoningEffort,
      ),
      scheduled: !task?.trigger_event,
    }),
  ).catch((error: unknown) => {
    onError(error);
    return null;
  });
  if (!selection) return;
  const { result: ladder, trace } = selection;
  recordGatewayRoutingUsage(trace, activeSessionId, agentId, runId);
  if (ladder?.exhausted) {
    onError(new Error('No eligible model in the routing tiers.'));
    return;
  }
  const model = ladder?.tiers[ladder.startIndex]?.models[0] ?? params.model;
  const feed = feedEditionInput(
    taskSession,
    agentId,
    owner,
    scopeRun?.blockedTools,
  );
  const blockedTools = blockDeviceDataToolUnlessShared(
    [
      'cron',
      'trigger',
      // The scheduler delivers the reply to web chat after the run.
      ...(channelId === 'web' ? ['message'] : []),
      SHOW_WIDGET_TOOL,
      DRAFT_TRANSFER_TOOL,
      ASK_QUESTIONS_TOOL,
      SHOW_DASHBOARD_TOOL,
      ...(feed.blockedTools ?? []),
    ],
    owner,
  );
  const { messages, skills } = buildConversationContext({
    agentId,
    ...(scopeRun ? { workspaceDir: scopeRun.workspaceDir } : {}),
    preferenceUserId: owner ?? null,
    feedHistory: feed.feedHistory,
    history: [],
    currentUserContent: prompt,
    runtimeInfo: {
      channel: getChannel('scheduler'),
      chatbotId,
      model,
      defaultModel: model,
      channelType: 'scheduler',
      channelId,
      sessionContext,
      workspacePath: scopeRun?.workspaceDir ?? workspacePath,
    },
    blockedTools,
  });
  messages.push({ role: 'user', content: prompt });

  recordAuditEvent({
    sessionId: activeSessionId,
    runId,
    event: {
      type: 'session.start',
      executingAgentId: agentId,
      userId: 'scheduler',
      channel: channelId,
      cwd: workspacePath,
      model,
      source: 'scheduler',
      taskId,
    },
  });
  recordAuditEvent({
    sessionId: activeSessionId,
    runId,
    event: {
      type: 'turn.start',
      turnIndex: 1,
      userInput: prompt,
      source: 'scheduler',
      taskId,
    },
  });

  const endDeviceData = beginDeviceDataTurn(
    activeSessionId,
    owner,
    MAX_DEVICE_AGE_MS,
    taskSession
      ? (webNotificationSessionOperator(taskSession.id) ?? undefined)
      : undefined,
  );
  const endWork = beginWork(
    activeSessionId,
    runId,
    scopeRun?.workspaceDir ?? workspacePath,
  );
  let toolExecutions: ToolExecution[] = [];
  try {
    const invoke = (model: string, markToolStarted?: () => void) =>
      runAgent({
        sessionId: activeSessionId,
        runId,
        messages,
        chatbotId,
        enableRag: false,
        reasoningEffort: params.reasoningEffort,
        model,
        routedModel: Boolean(ladder || params.modelPinned),
        onToolProgress: markToolStarted,
        agentId,
        channelId,
        blockedTools,
        ...scopeRunAgentParams(scopeRun),
        skillCatalog: buildEligibleSkillCatalog(skills),
        background: true,
        ...(params.approver
          ? { approvalUserId: params.approver, approvalUserText: storedPrompt }
          : {}),
      });
    const routed = ladder
      ? await executeModelRouting({
          ladder,
          agentId,
          chatbotId,
          invoke: (_runtime, selected, markToolStarted) =>
            invoke(selected, markToolStarted),
        })
      : null;
    const output = routed?.output ?? (await invoke(model));
    toolExecutions = output.toolExecutions || [];
    emitToolExecutionAuditEvents({
      sessionId: activeSessionId,
      runId,
      toolExecutions,
    });
    updateWork(runId, (work) => {
      work.actions = (output.toolExecutions ?? []).flatMap((tool, index) =>
        tool.blocked
          ? []
          : [
              {
                toolCallId: `${runId}:tool:${index + 1}`,
                tool: tool.name,
                ok: tool.isError !== true,
              },
            ],
      );
    });
    const calls: CostedModelCall[] = [...trace.attempts];
    for (const attempt of routed?.attempts ?? [{ model, output }]) {
      const { model, output } = attempt;
      const usage = buildModelUsageAuditStats({
        messages,
        resultText: output.result,
        toolCallCount: (output.toolExecutions || []).length,
        tokenUsage: output.tokenUsage,
      });
      recordModelUsageAuditEvent({
        sessionId: activeSessionId,
        runId,
        provider: resolveModelProvider(model),
        model,
        startedAt,
        usage,
      });
      const costUsd = await resolveUsageCostUsdAfterMetadataRefresh({
        model,
        tokenUsage: output.tokenUsage,
        usage,
      });
      enqueueTokenUsage({
        sessionId: activeSessionId,
        agentId,
        model,
        inputTokens: usage.promptTokens,
        outputTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        ...readCacheTokenUsage(usage),
        toolCalls: usage.toolCallCount,
        costUsd,
        auditRunId: runId,
      });
      const auxiliaryUsage = await recordWorkerAuxiliaryUsage({
        sessionId: activeSessionId,
        agentId,
        auditRunId: runId,
        usages: [output.tokenUsage],
      });
      const billedCost =
        explicitUsageCostSource(output.tokenUsage) === 'unknown'
          ? null
          : costUsd;
      calls.push(...auxiliaryUsage, {
        model,
        zone: getModelCatalogMetadata(model).zone,
        costUsd: billedCost,
        modelCalls: usage.modelCalls,
      });
    }
    noteTaskRun(params.taskRunId, {
      workId: runId,
      cost: taskCostFromCalls(calls),
    });
    for (const event of buildMediaGenerationUsageEvents({
      sessionId: activeSessionId,
      agentId,
      auditRunId: runId,
      toolExecutions: output.toolExecutions || [],
    })) {
      enqueueTokenUsage(event);
    }

    const shown =
      output.status === 'success' && !isSilentReply(output.result ?? '')
        ? replyWithEmailDraft(
            output.result ?? '',
            turnEmailDraft(output.toolExecutions),
            { proactive: true },
          )
        : { content: output.result ?? '' };
    if (output.status === 'success' && shown.content) {
      updateWork(runId, (work) => {
        work.completedAt = new Date().toISOString();
        work.artifacts = (output.artifacts ?? []).map((item) => item.path);
      });
      const storedTurn = memoryService.storeTurn({
        sessionId: activeSessionId,
        user: {
          userId: 'scheduler',
          username: 'scheduler',
          content: prompt,
        },
        assistant: {
          userId: 'assistant',
          username: null,
          agentId,
          content: shown.content,
          source:
            taskId > 0
              ? `schedule:${task?.event_parent_id ?? taskId}`
              : undefined,
          artifacts: output.artifacts,
        },
      });
      appendSessionTranscript(agentId, {
        sessionId: activeSessionId,
        channelId,
        role: 'user',
        userId: 'scheduler',
        username: 'scheduler',
        content: prompt,
      });
      appendSessionTranscript(agentId, {
        sessionId: activeSessionId,
        channelId,
        role: 'assistant',
        userId: 'assistant',
        username: null,
        content: shown.content,
      });
      if (shown.emailDraft) {
        setMessageEmailDraft(storedTurn.assistantMessageId, shown.emailDraft);
      }
      // An escalated approval is someone else's to answer; it stays text.
      const approval =
        owner && !output.pendingApproval?.escalationTarget
          ? output.pendingApproval
          : undefined;
      if (owner && approval)
        await rememberApproval(
          activeSessionId,
          storedTurn.assistantMessageId,
          approval,
          owner,
        );
      // The user can cancel or move a check while its research is running.
      const current = followUp
        ? getJob(taskId, { kind: 'scheduled_task' })
        : null;
      if (
        isSilentReply(shown.content) ||
        (followUp && (!current || taskRevision(current) !== taskRevision(task)))
      ) {
        noteTaskRun(params.taskRunId, { skipped: true });
      } else {
        await onResult({
          text: shown.content,
          workId: runId,
          storedMessage: {
            sessionId: activeSessionId,
            id: storedTurn.assistantMessageId,
            ...(shown.emailDraft ? { emailDraft: shown.emailDraft } : {}),
            ...(approval ? { approval } : {}),
          },
          artifacts: output.artifacts,
        });
      }
      recordAuditEvent({
        sessionId: activeSessionId,
        runId,
        event: {
          type: 'turn.end',
          turnIndex: 1,
          finishReason: 'completed',
          ...turnToolSummary(toolExecutions),
        },
      });
      recordAuditEvent({
        sessionId: activeSessionId,
        runId,
        event: {
          type: 'session.end',
          reason: 'normal',
          stats: {
            userMessages: 1,
            assistantMessages: 1,
            toolCalls: (output.toolExecutions || []).length,
            durationMs: Date.now() - startedAt,
          },
        },
      });
      return;
    }
    updateWork(runId, (work) => {
      work.failedAt = new Date().toISOString();
    });
    const message = output.error || 'Scheduled task returned no result.';
    recordAuditEvent({
      sessionId: activeSessionId,
      runId,
      event: {
        type: 'error',
        errorType: 'scheduler',
        message,
        recoverable: true,
      },
    });
    recordAuditEvent({
      sessionId: activeSessionId,
      runId,
      event: {
        type: 'turn.end',
        turnIndex: 1,
        finishReason: 'error',
        ...turnToolSummary(toolExecutions),
      },
    });
    recordAuditEvent({
      sessionId: activeSessionId,
      runId,
      event: {
        type: 'session.end',
        reason: 'error',
        stats: {
          userMessages: 1,
          assistantMessages: 0,
          toolCalls: (output.toolExecutions || []).length,
          durationMs: Date.now() - startedAt,
        },
      },
    });
    onError(message);
  } catch (error) {
    updateWork(runId, (work) => {
      if (!work.completedAt) work.failedAt = new Date().toISOString();
    });
    const message = errorMessage(error);
    recordAuditEvent({
      sessionId: activeSessionId,
      runId,
      event: {
        type: 'error',
        errorType: 'scheduler',
        message,
        recoverable: true,
      },
    });
    recordAuditEvent({
      sessionId: activeSessionId,
      runId,
      event: {
        type: 'turn.end',
        turnIndex: 1,
        finishReason: 'error',
        ...turnToolSummary(toolExecutions),
      },
    });
    recordAuditEvent({
      sessionId: activeSessionId,
      runId,
      event: {
        type: 'session.end',
        reason: 'error',
        stats: {
          userMessages: 1,
          assistantMessages: 0,
          toolCalls: 0,
          durationMs: Date.now() - startedAt,
        },
      },
    });
    onError(error);
  } finally {
    endDeviceData();
    endWork();
  }
}
