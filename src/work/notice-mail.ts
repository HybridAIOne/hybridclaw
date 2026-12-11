/**
 * A hosted mail notice can cite only message IDs returned by that connector
 * during the active run. The checkpoint supplies observations independent of
 * the model's rationale. Message text and other tools cannot supply an ID.
 */
import { parseJsonObject } from '@hybridclaw/shared/json';
import { isRecord } from '@hybridclaw/shared/primitive-values';
import { readTurnRecovery } from '@hybridclaw/shared/turn-checkpoint';
import { restoreSpilledToolResults } from '../agent/spilled-tool-results.js';
import { CONTAINER_MAX_OUTPUT_SIZE } from '../config/config.js';
import type { WorkEvidence, WorkRecord } from './work-store.js';

const mailTools = new Map([
  ['outlook', 'hybridai__microsoft_graph__'],
  ['gmail', 'hybridai__google_workspace__'],
]);

export const MAIL_REFERENCE = /^mail:([a-z][a-z0-9_-]*):([^:\s]+):(\S+)$/;

export function verifyNoticeMail(
  evidence: WorkEvidence[],
  work: WorkRecord,
  workspaceRoot: string | undefined,
): void {
  // The list and detail tools return the same IDs for a given connector.
  const byTool = new Map<string, Map<string, number>>();
  for (const [index, { reference }] of evidence.entries()) {
    const source = reference.trim();
    if (!source.startsWith('mail:')) continue;
    const match = MAIL_REFERENCE.exec(source);
    if (!match)
      throw new Error(
        'Expected mail:<provider>:<account-id>:<immutable-message-id>.',
      );
    const prefix = mailTools.get(match[1]);
    if (!prefix) continue;
    const get = `${prefix}get_message`;
    const missing = byTool.get(get) ?? new Map<string, number>();
    missing.set(match[3], index + 1);
    byTool.set(get, missing);
    byTool.set(`${prefix}list_messages`, missing);
  }
  if (!byTool.size) return;

  const sessionId = work.runSessionId;
  const recovery =
    workspaceRoot &&
    readTurnRecovery(
      workspaceRoot,
      sessionId,
      work.id,
      CONTAINER_MAX_OUTPUT_SIZE,
    );
  if (recovery && recovery.kind === 'recovered') {
    const { toolExecutions, spilledToolCallIds } = recovery.evidence;
    const reads = toolExecutions.filter(
      (tool) => !tool.isError && byTool.has(tool.name),
    );
    const output = restoreSpilledToolResults(
      {
        status: 'success',
        result: null,
        toolsUsed: [],
        spilledToolCallIds,
        toolExecutions: reads,
      },
      { sessionId, workspaceRoot },
    );
    for (const read of output.toolExecutions ?? []) {
      const result = parseJsonObject(read.result);
      const rows = read.name.endsWith('__get_message')
        ? [result]
        : result?.messages;
      if (!Array.isArray(rows)) continue;
      const missing = byTool.get(read.name);
      for (const row of rows) {
        if (isRecord(row) && typeof row.id === 'string')
          missing?.delete(row.id);
      }
    }
  }
  for (const missing of byTool.values()) {
    for (const index of missing.values()) {
      throw new Error(
        `Evidence item ${index} cites a message ID its mail connector did not return in this run. Search the mailbox and copy the exact ID, or omit the unsupported claim and reference before recording.`,
      );
    }
  }
}
