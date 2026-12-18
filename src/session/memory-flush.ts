/**
 * Memory-flush evidence and excerpts: retry noise cannot crowd out instructions,
 * and a model's save claim never substitutes for an append found on disk.
 * This prepares maintenance input; it does not alter stored conversation history.
 */

import { memoryAppendReceipt } from '@hybridclaw/shared/daily-memory';
import { readString } from '@hybridclaw/shared/primitive-values';
import type { ContainerOutput } from '../types/container.js';
import type { ToolExecution } from '../types/execution.js';
import type { StoredMessage } from '../types/session.js';
import type { MemoryFlushFailure } from './session-maintenance-audit.js';

export function memoryFlushExcerpts(
  messages: StoredMessage[],
  maxMessages: number,
  maxChars: number,
): string[] {
  const failedRequests = new Set<string>();
  const entries: string[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const content = message.content.replace(/\r/g, '').trim();
    const next = messages[index + 1];
    // This is the gateway's error record, not a classification of user prose.
    const failed =
      message.role === 'user' &&
      next?.role === 'assistant' &&
      next.content.startsWith(
        '[This turn ended with an error before a reply was produced: ',
      );
    if (failed) {
      if (!failedRequests.has(content)) entries.push(`[USER] ${content}`);
      failedRequests.add(content);
      // Keep recorded tool effects, even when the reply itself failed.
      const effects = next.content.slice(next.content.indexOf('\n') + 1);
      if (next.content.includes('\n')) entries.push(`[ASSISTANT] ${effects}`);
      index += 1;
    } else if (content) {
      entries.push(`[${message.role.toUpperCase()}] ${content}`);
    }
  }

  const excerpts: string[] = [];
  let batch: string[] = [];
  let size = 0;
  const flush = () => {
    if (batch.length) excerpts.push(batch.join('\n\n'));
    batch = [];
    size = 0;
  };
  for (const entry of entries) {
    if (entry.length > maxChars) {
      flush();
      // Only oversized records are split; every character reaches a flush.
      for (let offset = 0; offset < entry.length; ) {
        let end = Math.min(offset + maxChars, entry.length);
        if (end < entry.length && /[\uD800-\uDBFF]/.test(entry[end - 1]))
          end -= 1;
        excerpts.push(entry.slice(offset, end));
        offset = end;
      }
      continue;
    }
    const separator = batch.length ? 2 : 0;
    if (
      batch.length >= maxMessages ||
      size + separator + entry.length > maxChars
    )
      flush();
    size += (batch.length ? 2 : 0) + entry.length;
    batch.push(entry);
  }
  flush();
  return excerpts;
}

const MEMORY_READ_ACTIONS = ['read', 'list', 'search'];

// The action as the memory tool reads it: one that is not a string is a read.
function memoryAction(args: { action?: unknown }): string {
  return typeof args.action === 'string'
    ? args.action.trim().toLowerCase()
    : 'read';
}

// A `memory` call that cannot change a note. Arguments that do not parse might.
function memoryCallOnlyReads(tool: ToolExecution): boolean {
  try {
    return MEMORY_READ_ACTIONS.includes(
      memoryAction(JSON.parse(tool.arguments)),
    );
  } catch {
    return false;
  }
}

function explicitSkip(output: ContainerOutput): boolean {
  return output.result?.trim() === 'MEMORY_FLUSH_SKIPPED';
}

// A verified flush that appended to the note, as opposed to an explicit skip.
export function verifiedMemoryAppend(
  output: ContainerOutput,
  relativePath: string,
  before: string,
  after: string,
): boolean {
  return (
    !explicitSkip(output) &&
    verifiedMemoryFlush(output, relativePath, before, after)
  );
}

export function verifiedMemoryFlush(
  output: ContainerOutput,
  relativePath: string,
  before: string,
  after: string,
): boolean {
  if (output.status !== 'success') return false;
  const memoryTools = (output.toolExecutions ?? []).filter(
    (tool) => tool.name === 'memory',
  );
  if (explicitSkip(output)) {
    // The run's own calls show whether it wrote; the note on disk may have
    // been changed by another writer in the meantime.
    return memoryTools.every(
      (tool) => !tool.isError && !tool.blocked && memoryCallOnlyReads(tool),
    );
  }
  const previous = before.trimEnd();
  if (after === before || !after.startsWith(previous)) return false;
  const added = after.slice(previous.length);
  let appended = false;
  for (const tool of memoryTools) {
    if (tool.isError || tool.blocked) return false;
    try {
      const args = JSON.parse(tool.arguments);
      const action = memoryAction(args);
      if (MEMORY_READ_ACTIONS.includes(action)) continue;
      const content = readString(args.content);
      if (
        action !== 'append' ||
        !content ||
        // The tool reports the note's capacity on the lines after its receipt.
        tool.result.split('\n', 1)[0] !==
          memoryAppendReceipt(content.length, relativePath) ||
        !(
          added.includes(`\n\n${content}\n`) ||
          (!previous && added.startsWith(`${content}\n`))
        )
      )
        return false;
      appended = true;
    } catch {
      return false;
    }
  }
  return appended;
}

// Why a run the verifier rejected saved nothing, for the audit trail. Reading
// the note is not an attempt to save. `unverified_append` is a run whose writes
// and reply do not add up to a verified append or a clean skip.
export function memoryFlushFailure(
  output: ContainerOutput,
): Exclude<MemoryFlushFailure, 'crashed'> {
  if (output.status !== 'success') return 'run_error';
  const memoryTools = (output.toolExecutions ?? []).filter(
    (tool) => tool.name === 'memory',
  );
  if (memoryTools.some((tool) => tool.isError || tool.blocked))
    return 'tool_error';
  return memoryTools.every(memoryCallOnlyReads)
    ? 'no_tool_call'
    : 'unverified_append';
}
