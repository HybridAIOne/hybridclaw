/**
 * Per-turn no-progress detection, not authorization or durable session state.
 * Only executed calls contribute evidence in both draft and committed history.
 * Possible writes invalidate prior outcomes even on partial failure. Refusals
 * stay in the transcript without changing the last observed result.
 */
import { createHash } from 'node:crypto';
import { asRecord } from '@hybridclaw/shared/primitive-values';
import type { ToolExecution } from './types.js';

const LOOP_GUARD_PREFIX = 'Tool loop guard:';
const DISCOVERY_GUIDANCE =
  'Proceed with prior results. Read an unexamined match or report the missing input.';
// 2026-11-04, Codex: unchanged collection polls exhausted a task deadline;
// general asynchronous status polling is deliberately excluded.
const HTTP_COLLECTION_RESULT_PREFIX = 'http-collection:';

export const TOOL_CALL_HISTORY_SIZE = 24;
export const NO_PROGRESS_REPEAT_THRESHOLD = 4;
export const PING_PONG_THRESHOLD = 6;
// 2026-12-19, Codex: allow one verification search per pattern, then stop
// repeated batches even when reordered. Keep read and polling limits intact.
const SEARCH_REPEAT_THRESHOLD = 3;
const DISCOVERY_THRESHOLDS = new Map([
  ['read', NO_PROGRESS_REPEAT_THRESHOLD],
  ['glob', SEARCH_REPEAT_THRESHOLD],
  ['grep', SEARCH_REPEAT_THRESHOLD],
]);

export interface ToolCallHistoryEntry {
  toolName: string;
  argsHash: string;
  resultHash: string;
  timestamp: number;
}

export function isLoopGuardedToolName(toolName: string): boolean {
  const name = String(toolName || '')
    .trim()
    .toLowerCase();
  return name === 'http_request' || DISCOVERY_THRESHOLDS.has(name);
}

export type ToolLoopDetectionResult =
  | { stuck: false }
  | {
      stuck: true;
      detector: 'generic_repeat' | 'ping_pong';
      count: number;
      message: string;
    };

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function stableStringifyFallback(value: unknown): string {
  try {
    return stableStringify(value);
  } catch {
    if (value == null) return String(value);
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return String(value);
    }
    if (value instanceof Error) {
      return `${value.name}:${value.message}`;
    }
    return Object.prototype.toString.call(value);
  }
}

function digestStable(value: unknown): string {
  return createHash('sha256')
    .update(stableStringifyFallback(value))
    .digest('hex');
}

function parseArgs(rawArgs: string): unknown {
  try {
    return JSON.parse(rawArgs);
  } catch {
    return rawArgs;
  }
}

function getNoProgressStreak(
  history: ToolCallHistoryEntry[],
  toolName: string,
  argsHash: string,
): { count: number; latestResultHash?: string } {
  let count = 0;
  let latestResultHash: string | undefined;

  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry) continue;
    if (
      toolName === 'http_request' &&
      entry.toolName === toolName &&
      entry.argsHash !== argsHash
    )
      break;
    if (entry.toolName !== toolName || entry.argsHash !== argsHash) continue;
    if (!latestResultHash) {
      latestResultHash = entry.resultHash;
      count = 1;
      continue;
    }
    if (entry.resultHash !== latestResultHash) {
      break;
    }
    count += 1;
  }

  return { count, latestResultHash };
}

function getPingPongStreak(
  history: ToolCallHistoryEntry[],
  currentSignature: string,
): { count: number; noProgressEvidence: boolean } {
  const last = history.at(-1);
  if (!last) {
    return { count: 0, noProgressEvidence: false };
  }

  let otherSignature: string | undefined;
  for (let i = history.length - 2; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry) continue;
    if (entry.argsHash === last.argsHash) continue;
    if (!DISCOVERY_THRESHOLDS.has(entry.toolName)) continue;
    otherSignature = entry.argsHash;
    break;
  }

  if (!otherSignature || currentSignature !== otherSignature) {
    return { count: 0, noProgressEvidence: false };
  }

  let alternatingTailCount = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry) continue;
    const expected =
      alternatingTailCount % 2 === 0 ? last.argsHash : otherSignature;
    if (entry.argsHash !== expected) break;
    alternatingTailCount += 1;
  }

  if (alternatingTailCount < 2) {
    return { count: 0, noProgressEvidence: false };
  }

  const tailStart = Math.max(0, history.length - alternatingTailCount);
  let firstHashA: string | undefined;
  let firstHashB: string | undefined;
  let noProgressEvidence = true;

  for (let i = tailStart; i < history.length; i += 1) {
    const entry = history[i];
    if (!entry) continue;
    if (entry.argsHash === last.argsHash) {
      if (!firstHashA) {
        firstHashA = entry.resultHash;
      } else if (firstHashA !== entry.resultHash) {
        noProgressEvidence = false;
        break;
      }
      continue;
    }
    if (entry.argsHash === otherSignature) {
      if (!firstHashB) {
        firstHashB = entry.resultHash;
      } else if (firstHashB !== entry.resultHash) {
        noProgressEvidence = false;
        break;
      }
      continue;
    }
    noProgressEvidence = false;
    break;
  }

  if (!firstHashA || !firstHashB) {
    noProgressEvidence = false;
  }

  return {
    count: alternatingTailCount + 1,
    noProgressEvidence,
  };
}

export function hashToolCall(toolName: string, rawArgs: string): string {
  return `${toolName}:${digestStable(parseArgs(rawArgs))}`;
}

export function hashToolOutcome(output: string, isError: boolean): string {
  return digestStable({
    isError,
    output,
  });
}

function httpCollection(output: string, isError: boolean): unknown {
  if (isError) return undefined;
  try {
    const response = asRecord(JSON.parse(output));
    if (response?.ok !== true) return undefined;
    const payload =
      response.json ??
      (typeof response.body === 'string'
        ? JSON.parse(response.body)
        : undefined);
    const values = Array.isArray(payload)
      ? [payload]
      : Object.values(asRecord(payload) ?? {});
    return values.some((value) => Array.isArray(value)) &&
      values.every(
        (value) =>
          Array.isArray(value) ||
          (typeof value === 'number' && value >= 0) ||
          value === null,
      )
      ? payload
      : undefined;
  } catch {
    return undefined;
  }
}

export function recordToolCallOutcome(
  history: ToolCallHistoryEntry[],
  execution: Pick<
    ToolExecution,
    'name' | 'arguments' | 'result' | 'isError' | 'blocked' | 'writeIntent'
  >,
): void {
  if (execution.blocked) return;
  if (execution.writeIntent) history.length = 0;
  const { name: toolName, result: output, isError = false } = execution;
  const collection =
    toolName === 'http_request' ? httpCollection(output, isError) : undefined;
  history.push({
    toolName,
    argsHash: hashToolCall(toolName, execution.arguments),
    resultHash:
      collection === undefined
        ? hashToolOutcome(output, isError)
        : `${HTTP_COLLECTION_RESULT_PREFIX}${digestStable(collection)}`,
    timestamp: Date.now(),
  });
  if (history.length > TOOL_CALL_HISTORY_SIZE) {
    history.splice(0, history.length - TOOL_CALL_HISTORY_SIZE);
  }
}

export function detectToolCallLoop(
  history: ToolCallHistoryEntry[],
  toolName: string,
  rawArgs: string,
): ToolLoopDetectionResult {
  if (!isLoopGuardedToolName(toolName)) {
    return { stuck: false };
  }

  const currentSignature = hashToolCall(toolName, rawArgs);
  const noProgress = getNoProgressStreak(history, toolName, currentSignature);
  if (
    toolName === 'http_request' &&
    !noProgress.latestResultHash?.startsWith(HTTP_COLLECTION_RESULT_PREFIX)
  ) {
    return { stuck: false };
  }
  const pingPong = getPingPongStreak(history, currentSignature);
  if (pingPong.noProgressEvidence && pingPong.count >= PING_PONG_THRESHOLD) {
    return {
      stuck: true,
      detector: 'ping_pong',
      count: pingPong.count,
      message: `${LOOP_GUARD_PREFIX} Alternating calls returned unchanged results. ${DISCOVERY_GUIDANCE}`,
    };
  }

  const repeatedAttemptCount = noProgress.count + 1;
  const threshold =
    DISCOVERY_THRESHOLDS.get(toolName) ?? NO_PROGRESS_REPEAT_THRESHOLD;
  if (repeatedAttemptCount >= threshold) {
    return {
      stuck: true,
      detector: 'generic_repeat',
      count: repeatedAttemptCount,
      message:
        toolName === 'http_request'
          ? `${LOOP_GUARD_PREFIX} ${noProgress.count} prior identical HTTP requests returned the same collection without new data. Verify query filters, target arguments and source prerequisites. Stop unchanged polling; choose a materially different permitted step or report the unmet dependency.`
          : `${LOOP_GUARD_PREFIX} ${toolName} returned the same result ${noProgress.count} times. ${DISCOVERY_GUIDANCE}`,
    };
  }

  return { stuck: false };
}
