/**
 * Heartbeat — periodic poll so the agent can proactively check tasks,
 * maintain memory, and reach out when needed.
 */

import { errorMessage } from '@hybridclaw/shared/errors';
import { runAgent } from '../agent/agent.js';
import { buildConversationContext } from '../agent/conversation.js';
import {
  isWithinActiveHours,
  proactiveWindowLabel,
} from '../agent/proactive-policy.js';
import { processSideEffects } from '../agent/side-effects.js';
import { resolveAgentForRequest } from '../agents/agent-registry.js';
import {
  emitToolExecutionAuditEvents,
  makeAuditRunId,
  recordAuditEvent,
  turnToolSummary,
} from '../audit/audit-events.js';
import { SYSTEM_CAPABILITIES } from '../channels/channel.js';
import { getChannel, registerChannel } from '../channels/channel-registry.js';
import { HEARTBEAT_CHANNEL, HEARTBEAT_ENABLED } from '../config/config.js';
import {
  formatCoworkerLivenessPage,
  getCoworkerLivenessSummary,
} from '../gateway/coworker-liveness.js';
import { isHeartbeatOkText } from '../gateway/proactive-delivery.js';
import { agentWorkspaceDir } from '../infra/ipc.js';
import { logger } from '../logger.js';
import { memoryService } from '../memory/memory-service.js';
import { resolveModelProvider } from '../providers/factory.js';
import { buildSessionContext } from '../session/session-context.js';
import { buildSessionKey } from '../session/session-key.js';
import { maybeCompactSession } from '../session/session-maintenance.js';
import { appendSessionTranscript } from '../session/session-transcripts.js';
import { runPeriodicSkillInspection } from '../skills/skills-inspection.js';
import type { ToolExecution } from '../types/execution.js';
import { hasActionableHeartbeatFile } from '../workspace.js';
import { HEARTBEAT_POLL_PROMPT } from './heartbeat-prompt.js';
import {
  buildModelUsageAuditStats,
  recordModelUsageAuditEvent,
} from './model-usage.js';

const MAX_HEARTBEAT_HISTORY = 5;
const HEARTBEAT_ALLOWED_TOOLS = [
  'read',
  'write',
  'edit',
  'delete',
  'glob',
  'grep',
  'bash',
  'memory',
  'session_search',
  'web_search',
  'web_fetch',
  'web_extract',
  'message',
  'cron',
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_secret_type',
  'browser_sign_in',
  'browser_press',
  'browser_scroll',
  'browser_back',
  'browser_screenshot',
  'browser_pdf',
  'browser_vision',
  'vision_analyze',
  'audio_transcribe',
  'image_generate',
  'video_generate',
  'browser_get_images',
  'browser_console',
  'browser_network',
  'browser_evaluate',
  'browser_close',
];

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let livenessPagingTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatRunning = false;
let livenessPagingRunning = false;
const lastPagedLivenessStateByAgent = new Map<string, string>();

async function pageRedCoworkerLivenessTransitions(
  onMessage: (text: string) => void,
): Promise<void> {
  const liveness = await getCoworkerLivenessSummary();
  for (const probe of liveness.probes) {
    const previous = lastPagedLivenessStateByAgent.get(probe.agentId);
    lastPagedLivenessStateByAgent.set(probe.agentId, probe.state);
    if (probe.state !== 'red' || previous === 'red') continue;
    onMessage(formatCoworkerLivenessPage(probe));
  }
}

function startCoworkerLivenessPaging(
  interval: number,
  onMessage: (text: string) => void,
): void {
  if (livenessPagingTimer) {
    clearInterval(livenessPagingTimer);
    livenessPagingTimer = null;
  }

  livenessPagingTimer = setInterval(async () => {
    if (livenessPagingRunning) {
      logger.debug('Agent liveness paging skipped — previous still running');
      return;
    }
    livenessPagingRunning = true;
    try {
      await pageRedCoworkerLivenessTransitions(onMessage);
    } catch (error) {
      logger.warn({ error }, 'Agent liveness paging failed');
    } finally {
      livenessPagingRunning = false;
    }
  }, interval);
}

export function startHeartbeat(
  agentId: string,
  interval: number,
  onMessage: (text: string) => void,
): void {
  registerChannel({
    kind: 'heartbeat',
    id: HEARTBEAT_CHANNEL || 'heartbeat',
    capabilities: SYSTEM_CAPABILITIES,
  });
  startCoworkerLivenessPaging(interval, onMessage);

  if (!HEARTBEAT_ENABLED) {
    logger.info(
      'Heartbeat disabled via HEARTBEAT_ENABLED=false; agent liveness paging remains active',
    );
    return;
  }

  logger.info({ interval }, 'Heartbeat started');

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  heartbeatTimer = setInterval(async () => {
    if (heartbeatRunning) {
      logger.debug('Heartbeat skipped — previous still running');
      return;
    }
    heartbeatRunning = true;

    const sessionId = buildSessionKey(
      agentId,
      'heartbeat',
      'system',
      'default',
    );
    const channelId = 'heartbeat';
    const runId = makeAuditRunId('heartbeat');
    const startedAt = Date.now();
    let turnIndex = 1;
    let toolExecutions: ToolExecution[] = [];

    try {
      if (!isWithinActiveHours()) {
        logger.debug(
          { activeHours: proactiveWindowLabel() },
          'Heartbeat skipped — outside active hours window',
        );
        return;
      }

      if (!hasActionableHeartbeatFile(agentId)) {
        logger.debug(
          { agentId },
          'Heartbeat skipped — no actionable HEARTBEAT.md',
        );
        return;
      }

      const session = memoryService.getOrCreateSession(
        sessionId,
        null,
        channelId,
        agentId,
      );
      turnIndex = session.message_count + 1;

      const history = memoryService.getConversationHistory(
        sessionId,
        MAX_HEARTBEAT_HISTORY,
      );
      const memoryContext = memoryService.buildPromptMemoryContext({
        session,
        query: HEARTBEAT_POLL_PROMPT,
      });
      const resolvedRuntime = resolveAgentForRequest({
        agentId,
        session,
      });
      const model = resolvedRuntime.model;
      const chatbotId = resolvedRuntime.chatbotId;
      const resolvedAgentId = resolvedRuntime.agentId;
      const enableRag = session.enable_rag !== 0;
      const workspacePath = agentWorkspaceDir(resolvedAgentId);
      const sessionContext = buildSessionContext({
        source: {
          channelKind: 'heartbeat',
          chatId: channelId,
          chatType: 'system',
          userId: 'heartbeat',
          userName: 'heartbeat',
          guildId: null,
        },
        agentId: resolvedAgentId,
        sessionId: session.id,
        sessionKey: session.session_key,
        mainSessionKey: session.main_session_key,
      });
      const { messages } = buildConversationContext({
        agentId: resolvedAgentId,
        sessionSummary: memoryContext.promptSummary,
        history,
        runtimeInfo: {
          channel: getChannel('heartbeat'),
          chatbotId,
          model,
          defaultModel: model,
          channelType: 'heartbeat',
          channelId,
          sessionContext,
          workspacePath,
        },
        allowedTools: HEARTBEAT_ALLOWED_TOOLS,
      });
      messages.push({ role: 'user', content: HEARTBEAT_POLL_PROMPT });

      const provider = resolveModelProvider(model);
      const heartbeatChannelId = HEARTBEAT_CHANNEL || 'heartbeat';
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'session.start',
          executingAgentId: resolvedAgentId,
          userId: 'heartbeat',
          channel: heartbeatChannelId,
          cwd: workspacePath,
          model,
          source: 'heartbeat',
        },
      });
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'turn.start',
          turnIndex,
          userInput: HEARTBEAT_POLL_PROMPT,
          source: 'heartbeat',
        },
      });

      const output = await runAgent({
        sessionId,
        runId,
        messages,
        chatbotId,
        enableRag,
        model,
        agentId: resolvedAgentId,
        channelId: heartbeatChannelId,
        allowedTools: HEARTBEAT_ALLOWED_TOOLS,
        background: true,
      });
      toolExecutions = output.toolExecutions || [];
      emitToolExecutionAuditEvents({
        sessionId,
        runId,
        toolExecutions,
      });
      const usage = buildModelUsageAuditStats({
        messages,
        resultText: output.result,
        toolCallCount: (output.toolExecutions || []).length,
        tokenUsage: output.tokenUsage,
      });
      recordModelUsageAuditEvent({
        sessionId,
        runId,
        provider,
        model,
        startedAt,
        usage,
      });
      try {
        await runPeriodicSkillInspection({
          agentId: resolvedAgentId,
        });
      } catch (error) {
        logger.warn(
          { agentId: resolvedAgentId, error },
          'Skill inspection failed',
        );
      }
      processSideEffects(output, sessionId, heartbeatChannelId, {
        onError: (message) => {
          logger.warn(
            { sessionId, channelId: heartbeatChannelId, message },
            'Heartbeat side-effect failed',
          );
        },
      });

      if (output.status === 'error') {
        logger.warn({ error: output.error }, 'Heartbeat agent error');
        recordAuditEvent({
          sessionId,
          runId,
          event: {
            type: 'error',
            errorType: 'heartbeat',
            message: output.error || 'Heartbeat run failed',
            recoverable: true,
          },
        });
        recordAuditEvent({
          sessionId,
          runId,
          event: {
            type: 'turn.end',
            turnIndex,
            finishReason: 'error',
            ...turnToolSummary(toolExecutions),
          },
        });
        recordAuditEvent({
          sessionId,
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
        return;
      }

      const result = (output.result || '').trim();

      if (isHeartbeatOkText(result)) {
        logger.debug('Heartbeat: HEARTBEAT_OK — nothing to do');
        recordAuditEvent({
          sessionId,
          runId,
          event: {
            type: 'turn.end',
            turnIndex,
            finishReason: 'heartbeat_ok',
            ...turnToolSummary(toolExecutions),
          },
        });
        recordAuditEvent({
          sessionId,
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

      // Real content — persist and deliver
      memoryService.storeTurn({
        sessionId,
        user: {
          userId: 'heartbeat',
          username: 'heartbeat',
          content: HEARTBEAT_POLL_PROMPT,
        },
        assistant: {
          userId: 'assistant',
          username: null,
          agentId: resolvedAgentId,
          content: result,
        },
      });
      appendSessionTranscript(resolvedAgentId, {
        sessionId,
        channelId: heartbeatChannelId,
        role: 'user',
        userId: 'heartbeat',
        username: 'heartbeat',
        content: HEARTBEAT_POLL_PROMPT,
      });
      appendSessionTranscript(resolvedAgentId, {
        sessionId,
        channelId: heartbeatChannelId,
        role: 'assistant',
        userId: 'assistant',
        username: null,
        content: result,
      });
      // Delivery does not wait for compaction or depend on its outcome.
      void maybeCompactSession({
        sessionId,
        agentId: resolvedAgentId,
        chatbotId,
        enableRag,
        model,
        channelId: heartbeatChannelId,
      }).catch((err) => {
        logger.warn({ sessionId, err }, 'Background session compaction failed');
      });
      logger.info(
        { length: result.length },
        'Heartbeat: agent has something to say',
      );
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'turn.end',
          turnIndex,
          finishReason: 'completed',
          ...turnToolSummary(toolExecutions),
        },
      });
      recordAuditEvent({
        sessionId,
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
      onMessage(result);
    } catch (err) {
      logger.error({ err }, 'Heartbeat failed');
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'error',
          errorType: 'heartbeat',
          message: errorMessage(err),
          recoverable: true,
        },
      });
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'turn.end',
          turnIndex,
          finishReason: 'error',
          ...turnToolSummary(toolExecutions),
        },
      });
      recordAuditEvent({
        sessionId,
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
    } finally {
      heartbeatRunning = false;
    }
  }, interval);
}

export function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    logger.info('Heartbeat stopped');
  }
  if (livenessPagingTimer) {
    clearInterval(livenessPagingTimer);
    livenessPagingTimer = null;
    logger.info('Agent liveness paging stopped');
  }
  heartbeatRunning = false;
  livenessPagingRunning = false;
  // In-process edge state is intentionally cleared so a still-red agent
  // pages again after gateway restart or scheduler restart.
  lastPagedLivenessStateByAgent.clear();
}
