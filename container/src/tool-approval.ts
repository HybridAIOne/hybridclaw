/**
 * Agent-loop glue for tool approvals: the process's one approval runtime, the
 * records a gated call reports, and the resolver that evaluates each call.
 * Unconditional shell blocks are rejected before approval state is touched.
 * After shutdown starts, the resolver evaluates nothing, so a stopped turn's
 * late tool calls record no pending approval. NOT the policy
 * (`approval-policy.ts`). Display descriptions never reach that policy or its
 * saved executable arguments.
 * Reviews use the original request plus verified steering already shown before
 * each call; waiting or unverified notes cannot supply review intent.
 * Trace review retains the request deadline when routing auxiliary calls.
 * One full-auto conflict replan refuses execution before asking for consent;
 * delegated preservation checks use the gateway-owned root request.
 */

import { approvalRuleFor } from '@hybridclaw/shared/approval-rules';
import { resolveBorderlineAnomalyWithTraceJudge } from './anomaly-trace-judge.js';
import {
  type ApprovalPrelude,
  type ToolApprovalEvaluation,
  TrustedAgentApprovalRuntime,
} from './approval-policy.js';
import { approvalReviewArguments } from './approval-review.js';
import { evaluateBashSafety } from './bash-safety.js';
import { inspectCheckoutOrder } from './browser-tools.js';
import { emitRuntimeEvent } from './extensions.js';
import { FILE_WRITE_CONFLICT_ACTION_PREFIX } from './file-write-conflicts.js';
import { reviewFileWriteIntent } from './file-write-review.js';
import type { AuxiliaryTaskContext } from './providers/auxiliary.js';
import { haltIfShuttingDown } from './shutdown-latch.js';
import { steeredUserPrompt } from './steer-inbox.js';
import type {
  ChatCompletionResponse,
  ContainerInput,
  EscalationTarget,
  PendingApproval,
  ToolExecution,
} from './types.js';

export type { ApprovalPrelude, ToolApprovalEvaluation };

export const approvalRuntime = new TrustedAgentApprovalRuntime();

approvalRuntime.setApprovalRuleHookEmitter((event) =>
  emitRuntimeEvent({
    event: event.hook,
    kind: event.kind,
    approvalRule: event.ruleName,
    toolName: event.toolName,
    ...(event.actionKey ? { actionKey: event.actionKey } : {}),
    ...(event.decision ? { decision: event.decision } : {}),
  }),
);

export function emitApprovalProgress(approval: PendingApproval): void {
  const payload = Buffer.from(JSON.stringify(approval), 'utf-8').toString(
    'base64',
  );
  console.error(`[approval] ${payload}`);
}

export function buildPendingApproval(
  approval: ToolApprovalEvaluation,
  prompt: string,
  toolName: string,
  argsJson: string,
  description?: string,
  orderChanged = false,
): PendingApproval {
  if (!approval.requestId) {
    throw new Error('Approval-required tool call is missing a request id.');
  }
  const rule = approvalRuleFor(
    approval.actionKey,
    approval.pausedBy || 'risky',
  );
  return {
    approvalId: approval.requestId,
    prompt,
    intent: approval.checkoutOrder
      ? approval.intent
      : description || approval.intent,
    reason: approval.reason,
    approvalTier: approval.tier,
    toolName,
    commandPreview: approval.commandPreview,
    reviewArguments: approvalReviewArguments(toolName, argsJson, description),
    ...(approval.checkoutOrder
      ? {
          orderReview: {
            ...approval.checkoutOrder.review,
            ...(orderChanged ? { changed: true } : {}),
          },
        }
      : {}),
    allowSession: !approval.pinned,
    allowAgent: !approval.pinned,
    allowAll: !approval.pinned,
    expiresAt:
      typeof approval.expiresAtMs === 'number' &&
      Number.isFinite(approval.expiresAtMs)
        ? approval.expiresAtMs
        : null,
    rule,
    ...(approval.escalationTarget
      ? { escalationTarget: approval.escalationTarget }
      : {}),
  };
}

export function buildApprovalRequiredToolExecution(params: {
  toolName: string;
  argsJson: string;
  prompt: string;
  approval: ToolApprovalEvaluation;
}): ToolExecution {
  const { toolName, argsJson, prompt, approval } = params;
  return {
    name: toolName,
    arguments: argsJson,
    result: prompt,
    durationMs: 0,
    isError: false,
    blocked: true,
    blockedReason: approval.reason,
    approvalTier: approval.tier,
    approvalBaseTier: approval.baseTier,
    writeIntent: approval.writeIntent,
    autonomyLevel: approval.autonomyLevel,
    stakes: approval.stakes,
    stakesScore: approval.stakesScore,
    anomaly: approval.anomaly,
    escalationRoute: approval.escalationRoute,
    escalationTarget: approval.escalationTarget,
    approvalDecision: approval.decision,
    approvalActionKey: approval.actionKey,
    approvalIntent: approval.intent,
    approvalReason: approval.reason,
    approvalRequestId: approval.requestId,
    approvalExpiresAt: approval.expiresAtMs,
    approvalAllowSession: !approval.pinned,
    approvalAllowAgent: !approval.pinned,
    approvalAllowAll: !approval.pinned,
  };
}

export function buildApprovalDeniedToolExecution(params: {
  toolName: string;
  argsJson: string;
  denialText: string;
  approval: ToolApprovalEvaluation;
}): ToolExecution {
  const { toolName, argsJson, denialText, approval } = params;
  return {
    name: toolName,
    arguments: argsJson,
    result: denialText,
    durationMs: 0,
    isError: true,
    blocked: true,
    blockedReason: approval.reason,
    approvalTier: approval.tier,
    approvalBaseTier: approval.baseTier,
    writeIntent: approval.writeIntent,
    autonomyLevel: approval.autonomyLevel,
    stakes: approval.stakes,
    stakesScore: approval.stakesScore,
    anomaly: approval.anomaly,
    escalationRoute: approval.escalationRoute,
    escalationTarget: approval.escalationTarget,
    approvalDecision: approval.decision,
    approvalActionKey: approval.actionKey,
    approvalIntent: approval.intent,
    approvalReason: approval.reason,
    approvalRequestId: approval.requestId,
    approvalExpiresAt: approval.expiresAtMs,
    approvalAllowSession: !approval.pinned,
    approvalAllowAgent: !approval.pinned,
  };
}

export function createToolApprovalResolver(params: {
  sessionId: string;
  latestUserPrompt: string;
  channelId: string;
  escalationTarget?: EscalationTarget;
  taskModels?: ContainerInput['taskModels'];
  fallbackContext: AuxiliaryTaskContext;
  onModelResponse?: (response: ChatCompletionResponse) => void;
}): (input: {
  toolName: string;
  argsJson: string;
  reviewedOrderFingerprint?: string;
  recheckOrder?: boolean;
}) => Promise<ToolApprovalEvaluation> {
  // One per turn (Codex, 2026-11-07): allow a safe alternative before asking
  // for consent. Worker replacement may repeat the refusal, never grant consent.
  let fileWriteReplanAvailable = true;
  return async (input) => {
    await haltIfShuttingDown();
    const blocked = evaluateBashSafety(input);
    if (blocked) return blocked;
    const order = await inspectCheckoutOrder(
      params.sessionId,
      input.toolName,
      input.argsJson,
      !!input.reviewedOrderFingerprint || input.recheckOrder === true,
    );
    const checkoutOrder =
      order.status === 'ready'
        ? order
        : order.status === 'unsupported'
          ? undefined
          : { status: 'unavailable' as const };
    await haltIfShuttingDown();
    const latestUserPrompt = steeredUserPrompt(params.latestUserPrompt);
    const approvalEvaluatedAt = new Date();
    let evaluation = approvalRuntime.evaluateToolCall({
      ...input,
      checkoutOrder,
      latestUserPrompt,
      channelId: params.channelId,
      escalationTarget: params.escalationTarget,
      now: approvalEvaluatedAt,
      fileWriteReplanAvailable,
    });
    const resolved = await resolveBorderlineAnomalyWithTraceJudge({
      evaluation,
      ...input,
      latestUserPrompt,
      taskModels: params.taskModels,
      fallbackContext: params.fallbackContext,
    });
    if (resolved.response) {
      params.onModelResponse?.(resolved.response);
    }
    const traceJudge = resolved.evaluation.anomaly?.traceJudge;
    if (evaluation.anomaly?.tuple && traceJudge) {
      approvalRuntime.recordAnomalyTraceJudgeResult(
        evaluation.anomaly.tuple,
        traceJudge,
      );
      evaluation = approvalRuntime.evaluateToolCall({
        ...input,
        checkoutOrder,
        latestUserPrompt,
        channelId: params.channelId,
        escalationTarget: params.escalationTarget,
        now: approvalEvaluatedAt,
        fileWriteReplanAvailable,
      });
    }
    if (
      evaluation.decision === 'denied' &&
      evaluation.actionKey.startsWith(FILE_WRITE_CONFLICT_ACTION_PREFIX)
    )
      fileWriteReplanAvailable = false;
    return reviewFileWriteIntent({
      ...params,
      ...input,
      latestUserPrompt,
      evaluation,
    });
  };
}
