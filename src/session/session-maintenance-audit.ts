/**
 * Audit events for session maintenance: `session.compaction`, `memory.flush`
 * and `session.reset`. This is the one definition of their payloads, which
 * carry counts, ids and machine-readable reasons, never message or memory text.
 * A compaction and its flush are recorded under the id their caller addressed
 * the session by, which is where that caller's turns are; a reset, and the
 * flush before it, on the stored id of the instance that ended.
 *
 * NOT the events of a turn (`session.start`, `context.optimization`, ...): the
 * chat service records those under the turn's run. Maintenance has no turn, so
 * each attempt gets a run id of its own, and with no `session.start` in that
 * run every event names its agent itself, in `executingAgentId`.
 */
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import type { CompactionResult } from '../types/memory.js';
import type { Session } from '../types/session.js';
import type { SessionResetReason } from './session-reset.js';

export type CompactionTrigger = 'tokens' | 'messages' | 'manual';

export type CompactionOutcome =
  | {
      outcome: 'completed';
      result: CompactionResult;
      /** Absent when the history could not be read back after compaction. */
      historyTokensAfter?: number;
    }
  | { outcome: 'skipped'; reason: 'nothing_to_compact' | 'plugin_memory' }
  | { outcome: 'failed'; reason: 'compaction_error' };

export function recordSessionCompaction(
  attempt: {
    sessionId: string;
    runId: string;
    agentId: string;
    trigger: CompactionTrigger;
    historyTokens: number;
    historyBudgetTokens: number;
  },
  outcome: CompactionOutcome,
): void {
  recordAuditEvent({
    sessionId: attempt.sessionId,
    runId: attempt.runId,
    event: {
      type: 'session.compaction',
      executingAgentId: attempt.agentId,
      outcome: outcome.outcome,
      ...(outcome.outcome === 'completed' ? {} : { reason: outcome.reason }),
      trigger: attempt.trigger,
      // Both token counts are the estimate the trigger compares with the
      // budget, not the compaction engine's own before and after.
      tokensBefore: attempt.historyTokens,
      historyBudgetTokens: attempt.historyBudgetTokens,
      ...(outcome.outcome === 'completed'
        ? {
            ...(outcome.historyTokensAfter === undefined
              ? {}
              : { tokensAfter: outcome.historyTokensAfter }),
            messagesCompacted: outcome.result.messagesCompacted,
            messagesPreserved: outcome.result.messagesPreserved,
            stages: outcome.result.stages.length,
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
    agentId: string;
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
      executingAgentId: flush.agentId,
      ...outcome,
      trigger: flush.trigger,
      batches: flush.batches,
      batchesVerified: flush.batchesVerified,
    },
  });
}

// Recorded on the instance that ended, so its stream closes with the reset and
// names the instance that continues the chat. The envelope's session id is the
// one that ended; the payload does not repeat it.
export function recordSessionReset(
  previous: Pick<Session, 'id' | 'agent_id'>,
  session: Pick<Session, 'id' | 'reset_count'>,
  reason: SessionResetReason | null,
): void {
  recordAuditEvent({
    sessionId: previous.id,
    runId: makeAuditRunId('session-reset'),
    event: {
      type: 'session.reset',
      executingAgentId: previous.agent_id,
      ...(reason ? { reason } : {}),
      newSessionId: session.id,
      resetCount: session.reset_count,
    },
  });
}
