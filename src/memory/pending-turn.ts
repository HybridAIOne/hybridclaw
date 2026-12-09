/**
 * The session checkpoint reserves an assistant row for crash recovery.
 * Client reads exclude that row in the same SQLite snapshot as the messages.
 * The gateway owns checkpoint creation, recovery and finalization.
 */
export const CHECKPOINT_KEY = 'gateway.turn-checkpoint';

export interface PendingTurn {
  runId: string;
  workspacePath: string;
  workerSessionId: string;
  userMessageId: number;
  assistantMessageId: number;
}

// IS NOT also admits every message when there is no pending checkpoint.
export const EXCLUDE_PENDING_REPLY_SQL = `id IS NOT (
  SELECT json_extract(CAST(value AS TEXT), '$.assistantMessageId')
  FROM kv_store WHERE agent_id = @sessionId AND key = '${CHECKPOINT_KEY}'
)`;
