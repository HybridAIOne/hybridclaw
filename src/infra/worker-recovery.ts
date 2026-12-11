/**
 * Failed worker IPC can still have durable tool outcomes and known usage.
 * This reader preserves authoritative replies. Recovery after interruption
 * returns evidence only, never success, approvals or queued side effects;
 * it never starts a replacement worker or repeats a call.
 */

import { errorMessage } from '@hybridclaw/shared/errors';
import { readTurnRecovery } from '@hybridclaw/shared/turn-checkpoint';
import { CONTAINER_MAX_OUTPUT_SIZE } from '../config/config.js';
import { redactCredentialSecrets } from '../security/redact.js';
import type { ContainerOutput } from '../types/container.js';

export function recoverWorkerOutput(
  output: ContainerOutput,
  workspacePath: string,
  sessionId: string,
  turnId: string | undefined,
  interrupted = false,
): ContainerOutput {
  if (output.status !== 'error' && !interrupted && !output.recovery)
    return output;
  // An authoritative reply can retain its authority. Interrupted/recovered
  // replies are evidence only, even if a partial IPC reply included controls.
  const authoritative =
    !interrupted &&
    !output.recovery &&
    Boolean(
      typeof output.result === 'string' ||
        output.toolHistory?.length ||
        output.toolExecutions?.length ||
        output.pendingApproval ||
        output.sideEffects,
    );
  if (authoritative && output.tokenUsage) return output;
  const {
    pendingApproval: _approval,
    sideEffects: _effects,
    approvalReply: _reply,
    ...rest
  } = output;
  const failure = { ...rest, status: 'error' as const, result: null };
  const recovered = turnId
    ? readTurnRecovery(
        workspacePath,
        sessionId,
        turnId,
        CONTAINER_MAX_OUTPUT_SIZE,
      )
    : { kind: 'refused' as const, reason: 'missing' as const };
  if (authoritative)
    return recovered.kind === 'recovered' && recovered.evidence.tokenUsage
      ? { ...output, tokenUsage: recovered.evidence.tokenUsage }
      : output;
  if (recovered.kind === 'refused')
    return {
      ...failure,
      recovery: { kind: 'refused', turnId },
      error: `${output.error || 'Worker stopped.'}\nWorker recovery refused (${recovered.reason}). Side effects are unknown; verify external state before retrying. Automatic replay refused.`,
    };
  if (
    !interrupted &&
    !output.recovery &&
    !recovered.evidence.toolHistory.length
  )
    return !output.tokenUsage && recovered.evidence.tokenUsage
      ? { ...output, tokenUsage: recovered.evidence.tokenUsage }
      : output;
  return {
    ...failure,
    ...recovered.evidence,
    ...(output.tokenUsage ? { tokenUsage: output.tokenUsage } : {}),
    error: `${output.error || 'Worker stopped.'}\n${recovered.evidence.error}`,
  };
}

/** Exceptions after dispatch have the same uncertainty as lost IPC replies. */
export function recoverWorkerFailure(
  error: unknown,
  workspacePath: string,
  sessionId: string,
  turnId: string | undefined,
): ContainerOutput {
  const output = recoverWorkerOutput(
    {
      status: 'error',
      result: null,
      toolsUsed: [],
      error: errorMessage(error),
    },
    workspacePath,
    sessionId,
    turnId,
    true,
  );
  output.error = redactCredentialSecrets(output.error || 'Worker stopped.');
  return output;
}
