/**
 * Chat routing presentation is a projection of persisted execution evidence.
 * The admin switch controls disclosure, never collection or route selection.
 */
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import { getRuntimeConfig } from '../config/runtime-config.js';
import { logger } from '../logger.js';
import { setMessageRoutingTrace } from '../memory/messages.js';
import { redactSecretsDeep } from '../security/redact.js';
import type { RoutingTrace } from '../types/routing-trace.js';
import { captureRoutingTrace } from '../usage/routing-trace.js';
import { taskCostFromRoutingTrace } from '../usage/task-cost.js';
import { enqueueTokenUsage } from '../usage/token-usage-buffer.js';
import type { GatewayChatRequest, GatewayChatResult } from './gateway-types.js';

export async function withChatRoutingTrace(
  req: GatewayChatRequest,
  work: () => Promise<GatewayChatResult>,
): Promise<GatewayChatResult> {
  const { result, trace } = await captureRoutingTrace(work, (progress) => {
    if (getRuntimeConfig().routing.showRoutingInfo)
      req.onRoutingTrace?.(redactSecretsDeep(progress));
  });
  if (!trace.attempts.length) return result;
  trace.status = result.status === 'error' ? 'error' : 'complete';
  const safeTrace = redactSecretsDeep(trace);
  const runId = makeAuditRunId('routing');
  recordGatewayRoutingUsage(
    trace,
    result.sessionId || req.sessionId,
    result.agentId || req.agentId || DEFAULT_AGENT_ID,
    runId,
  );
  recordAuditEvent({
    sessionId: result.sessionId || req.sessionId,
    runId,
    event: {
      type: 'route.completed',
      assistantMessageId: result.assistantMessageId,
      trace: safeTrace,
    },
  });
  if (typeof result.assistantMessageId === 'number') {
    try {
      setMessageRoutingTrace(result.assistantMessageId, safeTrace);
    } catch (error) {
      logger.warn(
        { error, sessionId: req.sessionId },
        'Failed to persist routing trace',
      );
    }
  }
  // The user's own cost is shown whatever the routing disclosure says.
  const cost = taskCostFromRoutingTrace(safeTrace);
  const withCost = cost ? { ...result, cost } : result;
  return getRuntimeConfig().routing.showRoutingInfo
    ? { ...withCost, routingTrace: safeTrace }
    : withCost;
}

export function recordGatewayRoutingUsage(
  trace: RoutingTrace,
  sessionId: string,
  agentId: string,
  runId: string,
): void {
  for (const attempt of trace.attempts.filter(
    (entry) => entry.kind === 'auxiliary' && entry.usageSource !== 'worker',
  )) {
    enqueueTokenUsage({
      sessionId,
      agentId,
      model: attempt.model,
      inputTokens: attempt.inputTokens ?? 0,
      outputTokens: attempt.outputTokens ?? 0,
      totalTokens: attempt.totalTokens ?? 0,
      cacheReadTokens: attempt.cacheReadTokens ?? undefined,
      cacheWriteTokens: attempt.cacheWriteTokens ?? undefined,
      costUsd: attempt.costUsd ?? 0,
      auditRunId: runId,
      routeReason: attempt.reason,
    });
  }
}
