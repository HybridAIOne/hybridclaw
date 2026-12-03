/**
 * Goal continuations keep one live run lease per session, separate from goal status.
 * Clearing or replacing a continuation invalidates its old completion; this does
 * not persist worker handles or decide whether external actions may be repeated.
 */
import { resolveAgentForRequest } from '../agents/agent-registry.js';
import { hasPendingApproval } from '../gateway/fullauto-runtime.js';
import type {
  GatewayChatRequest,
  GatewayChatResult,
} from '../gateway/gateway-types.js';
import { logger } from '../logger.js';
import { memoryService } from '../memory/memory-service.js';
import { redactCredentialSecrets } from '../security/redact.js';
import type { Session, StoredMessage } from '../types/session.js';
import { recordGoalAudit } from './goal-audit.js';
import { judgeGoalCompletion } from './goal-judge.js';
import {
  GOAL_PARSE_FAILURE_PAUSE_THRESHOLD,
  getActiveThreadGoal,
  getThreadGoal,
  recordThreadGoalTurn,
  resolveGoalThreadId,
  updateThreadGoalStatus,
} from './goal-manager.js';

export const GOAL_CONTINUATION_SOURCE = 'goal-continuation';
const MAX_GOAL_JUDGE_RESPONSE_CHARS = 8_000;
const MAX_GOAL_JUDGE_CONTEXT_MESSAGES = 40;
const MAX_GOAL_JUDGE_CONTEXT_CHARS = 12_000;

export interface GoalContinuationContext {
  guildId: string | null;
  userId: string;
  username: string | null;
  chatbotId?: string | null;
  model?: string | null;
  enableRag?: boolean;
  onProactiveMessage?: GatewayChatRequest['onProactiveMessage'];
}

interface GoalContinuationState {
  initialPrompt: boolean;
  phase:
    | { kind: 'idle' }
    | { kind: 'running'; token: symbol; pending: boolean };
  context: GoalContinuationContext;
}
const goalContinuationBySession = new Map<string, GoalContinuationState>();

let runGoalContinuationHandler: ((sessionId: string) => Promise<void>) | null =
  null;

export function setGoalContinuationRunHandler(
  handler: (sessionId: string) => Promise<void>,
): void {
  runGoalContinuationHandler = handler;
}

export function isGoalContinuationSource(source: string | undefined): boolean {
  return (
    source === GOAL_CONTINUATION_SOURCE ||
    source?.startsWith(`${GOAL_CONTINUATION_SOURCE}:`) === true
  );
}

export function buildGoalContinuationPrompt(params: {
  goalText: string;
  reason?: string | null;
}): string {
  const lines = [
    '[Continuing toward your standing goal]',
    `Goal: ${params.goalText}`,
    '',
  ];
  const reason = params.reason?.trim();
  if (reason) {
    lines.push(`Evaluator says the condition is not met yet: ${reason}`, '');
  }
  lines.push(
    'Continue working toward this goal. Take the next concrete step. When every completion condition has evidence, present the result and its verification. A completion claim alone is not evidence. If you are blocked and need input from the user, say so clearly and stop.',
  );
  return lines.join('\n');
}

export function buildGoalInitialPrompt(goalText: string): string {
  return goalText;
}

function formatGoalJudgeMessage(message: StoredMessage): string {
  const role =
    message.role === 'assistant'
      ? 'Assistant'
      : message.role === 'user'
        ? 'User'
        : message.role || 'Message';
  return `${role}: ${message.content.trim()}`;
}

function buildGoalJudgeConversationContext(params: {
  sessionId: string;
  assistantResponse: string;
}): string {
  const lines = memoryService
    .getRecentMessages(params.sessionId, MAX_GOAL_JUDGE_CONTEXT_MESSAGES)
    .map(formatGoalJudgeMessage)
    .filter((line) => line.trim().length > 0);
  const latestAssistantLine = `Assistant: ${params.assistantResponse.trim()}`;
  if (lines.at(-1) !== latestAssistantLine) {
    lines.push(latestAssistantLine);
  }
  return lines.join('\n\n').slice(-MAX_GOAL_JUDGE_CONTEXT_CHARS).trim();
}

export function getGoalContinuationContext(
  sessionId: string,
): GoalContinuationContext | null {
  return goalContinuationBySession.get(sessionId)?.context ?? null;
}

export function isGoalInitialPromptScheduled(sessionId: string): boolean {
  return goalContinuationBySession.get(sessionId)?.initialPrompt === true;
}

export function beginGoalContinuationRun(sessionId: string): symbol | null {
  const state = goalContinuationBySession.get(sessionId);
  if (!state || state.phase.kind === 'running') return null;
  const token = Symbol(sessionId);
  state.phase = { kind: 'running', token, pending: false };
  return token;
}

export function isCurrentGoalContinuationRun(
  sessionId: string,
  token: symbol,
): boolean {
  const phase = goalContinuationBySession.get(sessionId)?.phase;
  return phase?.kind === 'running' && phase.token === token;
}

export function finishGoalContinuationRun(
  sessionId: string,
  token: symbol,
): void {
  const state = goalContinuationBySession.get(sessionId);
  if (!state || state.phase.kind !== 'running' || state.phase.token !== token)
    return;
  const pending = state.phase.pending;
  state.phase = { kind: 'idle' };
  if (pending) runScheduledGoalContinuation(sessionId, state);
}

export function isGoalContinuationRunning(sessionId: string): boolean {
  return goalContinuationBySession.get(sessionId)?.phase.kind === 'running';
}

export function clearScheduledGoalContinuation(sessionId: string): void {
  goalContinuationBySession.delete(sessionId);
}

function runScheduledGoalContinuation(
  sessionId: string,
  state: GoalContinuationState,
): void {
  if (goalContinuationBySession.get(sessionId) !== state) return;
  if (state.phase.kind === 'running') {
    state.phase.pending = true;
    return;
  }
  if (!runGoalContinuationHandler) {
    logger.error(
      { sessionId },
      'Goal continuation runner has not been configured',
    );
    return;
  }
  void runGoalContinuationHandler(sessionId);
}

export function scheduleGoalContinuation(params: {
  session: Session;
  context: GoalContinuationContext;
  initialPrompt?: boolean;
}): void {
  const threadId = resolveGoalThreadId(params.session);
  const goal = getActiveThreadGoal(threadId);
  if (!goal) return;
  const existing = goalContinuationBySession.get(params.session.id);
  if (existing?.phase.kind === 'running') {
    existing.initialPrompt = params.initialPrompt === true;
    existing.phase.pending = true;
    existing.context = params.context;
    return;
  }
  const state: GoalContinuationState = {
    initialPrompt: params.initialPrompt === true,
    phase: { kind: 'idle' },
    context: params.context,
  };
  goalContinuationBySession.set(params.session.id, state);
  runScheduledGoalContinuation(params.session.id, state);
}

export function pauseActiveGoalForSession(params: {
  session: Session;
  reason: string;
  verdict?: string;
}): void {
  const threadId = resolveGoalThreadId(params.session);
  const goal = getActiveThreadGoal(threadId);
  if (!goal) return;
  const updated = updateThreadGoalStatus({
    threadId,
    status: 'paused',
    reason: params.reason,
    verdict: params.verdict || 'paused',
  });
  clearScheduledGoalContinuation(params.session.id);
  recordGoalAudit({
    sessionId: params.session.id,
    type: 'goal.paused',
    threadId,
    targetAgentId: updated?.targetAgentId ?? goal.targetAgentId,
    setterActor: updated?.setterActor ?? goal.setterActor,
    turnsUsed: updated?.turnsUsed ?? goal.turnsUsed,
    maxTurns: updated?.maxTurns ?? goal.maxTurns,
    reason: params.reason,
  });
}

export function pauseGoalForAgentBudgetHardStop(session: Session): void {
  pauseActiveGoalForSession({
    session,
    reason: 'agent budget hard-stop',
    verdict: 'agent_budget_hard_stop',
  });
}

export async function maybeContinueGoalAfterTurn(params: {
  session: Session;
  req: Pick<
    GatewayChatRequest,
    | 'source'
    | 'guildId'
    | 'userId'
    | 'username'
    | 'chatbotId'
    | 'model'
    | 'enableRag'
    | 'onProactiveMessage'
    | 'abortSignal'
  >;
  channelType?: string | null;
  result: GatewayChatResult;
}): Promise<void> {
  const threadId = resolveGoalThreadId(params.session);
  const goal = getActiveThreadGoal(threadId);
  if (!goal) return;
  if (params.req.source === 'fullauto') return;

  if (!isGoalContinuationSource(params.req.source)) {
    if (
      params.channelType === 'scheduler' ||
      params.channelType === 'heartbeat'
    ) {
      return;
    }
    pauseActiveGoalForSession({
      session: params.session,
      reason: 'user-message',
      verdict: 'preempted',
    });
    return;
  }

  if (params.req.abortSignal?.aborted) {
    pauseActiveGoalForSession({
      session: params.session,
      reason: 'user-interrupted',
      verdict: 'interrupted',
    });
    return;
  }

  if (hasPendingApproval(params.result)) {
    pauseActiveGoalForSession({
      session: params.session,
      reason: 'pending approval',
      verdict: 'paused',
    });
    return;
  }

  if (params.result.status === 'error') {
    pauseActiveGoalForSession({
      session: params.session,
      reason: params.result.error || 'gateway error',
      verdict: 'error',
    });
    return;
  }

  const assistantResponse = String(params.result.result || '')
    .trim()
    .slice(0, MAX_GOAL_JUDGE_RESPONSE_CHARS);
  if (!assistantResponse) return;

  const judgeRuntime = resolveAgentForRequest({
    agentId: goal.targetAgentId || params.session.agent_id,
    session: memoryService.getSessionById(params.session.id) ?? params.session,
    model: params.req.model,
    chatbotId: params.req.chatbotId,
  });
  const verdict = await judgeGoalCompletion({
    sessionId: params.session.id,
    agentId: judgeRuntime.agentId,
    threadId,
    goalText: goal.goalText,
    assistantResponse,
    executionEvidence: redactCredentialSecrets(
      JSON.stringify({
        tools: (params.result.toolExecutions ?? []).slice(-20).map((tool) => ({
          name: tool.name,
          failed: tool.isError === true,
          blocked: tool.blocked === true,
          result: redactCredentialSecrets(tool.result, true).slice(0, 1000),
          truncated: tool.result.length > 1000,
        })),
        artifacts: params.result.artifacts ?? [],
      }).slice(0, 8000),
      true,
    ),
    conversationContext: buildGoalJudgeConversationContext({
      sessionId: params.session.id,
      assistantResponse,
    }),
    fallbackModel: judgeRuntime.model,
    fallbackChatbotId: judgeRuntime.chatbotId,
  });
  const updated = recordThreadGoalTurn({
    threadId,
    verdict: verdict.parseFailure
      ? 'parse_failure'
      : verdict.done
        ? 'done'
        : 'active',
    reason: verdict.reason,
    parseFailure: verdict.parseFailure,
    createdAt: goal.createdAt,
  });
  if (updated?.status !== 'active') return;

  if (
    verdict.parseFailure &&
    updated.consecutiveParseFailures >= GOAL_PARSE_FAILURE_PAUSE_THRESHOLD
  ) {
    const paused = updateThreadGoalStatus({
      threadId,
      status: 'paused',
      reason: `goal judge parse failed ${updated.consecutiveParseFailures} times`,
      verdict: 'parse_failure',
    });
    recordGoalAudit({
      sessionId: params.session.id,
      type: 'goal.paused',
      threadId,
      targetAgentId: paused?.targetAgentId ?? updated.targetAgentId,
      setterActor: paused?.setterActor ?? updated.setterActor,
      turnsUsed: paused?.turnsUsed ?? updated.turnsUsed,
      maxTurns: paused?.maxTurns ?? updated.maxTurns,
      reason: paused?.pausedReason,
    });
    clearScheduledGoalContinuation(params.session.id);
    return;
  }

  if (!verdict.parseFailure && verdict.done) {
    const done = updateThreadGoalStatus({
      threadId,
      status: 'done',
      reason: verdict.reason,
      verdict: 'done',
      resetParseFailures: true,
    });
    recordGoalAudit({
      sessionId: params.session.id,
      type: 'goal.completed',
      threadId,
      targetAgentId: done?.targetAgentId ?? updated.targetAgentId,
      setterActor: done?.setterActor ?? updated.setterActor,
      turnsUsed: done?.turnsUsed ?? updated.turnsUsed,
      maxTurns: done?.maxTurns ?? updated.maxTurns,
      reason: verdict.reason,
    });
    clearScheduledGoalContinuation(params.session.id);
    return;
  }

  if (updated.turnsUsed >= updated.maxTurns) {
    const paused = updateThreadGoalStatus({
      threadId,
      status: 'paused',
      reason: 'turn budget reached',
      verdict: 'turn_budget',
      resetParseFailures: true,
    });
    recordGoalAudit({
      sessionId: params.session.id,
      type: 'goal.paused',
      threadId,
      targetAgentId: paused?.targetAgentId ?? updated.targetAgentId,
      setterActor: paused?.setterActor ?? updated.setterActor,
      turnsUsed: paused?.turnsUsed ?? updated.turnsUsed,
      maxTurns: paused?.maxTurns ?? updated.maxTurns,
      reason: paused?.pausedReason,
    });
    clearScheduledGoalContinuation(params.session.id);
    return;
  }

  scheduleGoalContinuation({
    session: params.session,
    context: {
      guildId: params.req.guildId,
      userId: params.req.userId,
      username: params.req.username ?? null,
      chatbotId: params.req.chatbotId ?? params.session.chatbot_id,
      model: params.req.model ?? params.session.model,
      enableRag: params.req.enableRag ?? params.session.enable_rag === 1,
      onProactiveMessage: params.req.onProactiveMessage,
    },
  });
  recordGoalAudit({
    sessionId: params.session.id,
    type: 'goal.continued',
    threadId,
    targetAgentId: updated.targetAgentId,
    setterActor: updated.setterActor,
    turnsUsed: updated.turnsUsed,
    maxTurns: updated.maxTurns,
    reason: verdict.reason,
  });
}

export function getGoalStatusForSession(
  session: Session,
): ReturnType<typeof getThreadGoal> {
  return getThreadGoal(resolveGoalThreadId(session));
}
