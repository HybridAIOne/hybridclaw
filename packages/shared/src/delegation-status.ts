/**
 * Delegate job progress as the gateway reports it to a channel or the console.
 *
 * A snapshot is the whole state of one job: a later snapshot of the same
 * `jobId` supersedes earlier ones. It names tools and short argument previews,
 * never tool results or the delegate's report.
 */
export type DelegationRunStatus =
  | 'completed'
  | 'failed'
  | 'timeout'
  | 'blocked';

export interface DelegationToolUse {
  tool: string;
  detail?: string;
}

export interface DelegationStatusEntry {
  title: string;
  model: string;
  status: 'queued' | 'running' | DelegationRunStatus;
  toolUses: number;
  tokenCount?: number;
  currentTool?: string;
  currentToolDetail?: string;
  lastTool?: string;
  lastToolDetail?: string;
  /** The last few finished tool calls, oldest first. */
  recentTools?: DelegationToolUse[];
}

/** One delegate batch's progress; a later snapshot of a job supersedes earlier ones. */
export interface DelegationStatusSnapshot {
  jobId: string;
  startedAt: number;
  parentModel?: string;
  entries: DelegationStatusEntry[];
}

/** A running job as the web chat shows it under the conversation it belongs to. */
export interface WebDelegationJob extends DelegationStatusSnapshot {
  sessionId: string;
}
