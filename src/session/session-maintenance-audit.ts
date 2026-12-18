/**
 * Audit events for session maintenance: `session.compaction`, `memory.flush`
 * and `session.reset`. This is the one definition of their payloads, which
 * carry counts, ids and machine-readable reasons, never message or memory text.
 *
 * NOT the events of a turn (`session.start`, `context.optimization`, ...): the
 * chat service records those under the turn's run. Maintenance has no turn, so
 * each attempt gets a run id of its own.
 */
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import type { CompactionResult } from '../types/memory.js';
import type { Session } from '../types/session.js';
import type { SessionExpiryEvaluation } from './session-reset.js';

export type CompactionTrigger = 'tokens' | 'messages' | 'manual';

export type CompactionOutcome =
  | { outcome: 'completed'; result: CompactionResult }
  | { outcome: 'skipped'; reason: 'nothing_to_compact' | 'plugin_memory' }
  | { outcome: 'failed'; reason: 'compaction_error' };

export function recordSessionCompaction(
  attempt: {
    sessionId: string;
    runId: string;
    trigger: CompactionTrigger;
    historyTokens: number;
    historyBudgetTokens: number;
  },
  outcome: CompactionOutcome,
): void {
  const result = outcome.outcome === 'completed' ? outcome.result : null;
  recordAuditEvent({
    sessionId: attempt.sessionId,
    runId: attempt.runId,
    event: {
      type: 'session.compaction',
      outcome: outcome.outcome,
      ...(outcome.outcome === 'completed' ? {} : { reason: outcome.reason }),
      trigger: attempt.trigger,
      tokensBefore: result?.tokensBefore ?? attempt.historyTokens,
      historyBudgetTokens: attempt.historyBudgetTokens,
      ...(result
        ? {
            tokensAfter: result.tokensAfter,
            messagesCompacted: result.messagesCompacted,
            messagesPreserved: result.messagesPreserved,
            stages: result.stages.length,
          }
        : {}),
    },
  });
}

export type MemoryFlushTrigger = 'compaction' | 'session_reset';

export type MemoryFlushFailure =
  | 'no_tool_call'
  | 'unverified_append'
  | 'tool_error'
  | 'run_error'
  | 'crashed';

export type MemoryFlushOutcome =
  | { outcome: 'verified' }
  | {
      outcome: 'skipped';
      reason: 'model_skipped' | 'note_full' | 'scope_deleted';
    }
  | { outcome: 'failed'; reason: MemoryFlushFailure };

export function recordMemoryFlush(
  flush: {
    sessionId: string;
    runId: string;
    trigger: MemoryFlushTrigger;
    batches: number;
    batchesVerified: number;
  },
  outcome: MemoryFlushOutcome,
): void {
  recordAuditEvent({
    sessionId: flush.sessionId,
    runId: flush.runId,
    event: {
      type: 'memory.flush',
      ...outcome,
      trigger: flush.trigger,
      batches: flush.batches,
      batchesVerified: flush.batchesVerified,
    },
  });
}

// Recorded on the session that ended, so its stream closes with the reset and
// names the instance that continues the chat.
export function recordSessionReset(
  previousSessionId: string,
  session: Pick<Session, 'id' | 'reset_count'>,
  expiry: Pick<SessionExpiryEvaluation, 'reason'> | undefined,
): void {
  recordAuditEvent({
    sessionId: previousSessionId,
    runId: makeAuditRunId('session-reset'),
    event: {
      type: 'session.reset',
      ...(expiry?.reason ? { reason: expiry.reason } : {}),
      previousSessionId,
      newSessionId: session.id,
      resetCount: session.reset_count,
    },
  });
}
