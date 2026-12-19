/**
 * The worker and gateway share the daily-note cap, action and receipt format.
 * Capacity metadata reports space remaining and never proves a write.
 * Oversized external notes retain both ends; this does not set durable-memory budgets.
 */
import { parseJsonObject } from './json.ts';
import {
  TEXT_FILE_TRUNCATION_MARKER as MARKER,
  readTextFileHeadTail,
} from './read-text-file.ts';

// Existing tool limit, shared on 2026-09-08 for issue #1466; configurable budgets deferred.
export const DAILY_MEMORY_MAX_CHARS: number = 24_000;

export const MEMORY_CAPACITY_PREFIX = 'Capacity: ';

export function memoryAppendReceipt(
  contentChars: number,
  relativePath: string,
): string {
  return `Appended ${contentChars} chars to ${relativePath}`;
}

// Never discard an error or other unexpected output after a receipt.
export function memoryWriteReceipt(result: string): string | null {
  const [receipt, footer, extra] = result.split('\n', 3);
  if (footer === undefined) return receipt;
  if (extra !== undefined || !footer.startsWith(MEMORY_CAPACITY_PREFIX))
    return null;
  return parseJsonObject(footer.slice(MEMORY_CAPACITY_PREFIX.length))
    ? receipt
    : null;
}

// A memory tool call's action as the tool reads it. The gateway's flush
// verifier reads recorded calls the same way to tell a read from a write.
export function memoryAction(args: { action?: unknown }): string {
  return typeof args.action === 'string'
    ? args.action.trim().toLowerCase()
    : 'read';
}

export function truncateDailyMemoryText(
  content: string,
  maxChars: number = DAILY_MEMORY_MAX_CHARS,
): string {
  if (content.length <= maxChars) return content;
  if (maxChars <= MARKER.length) return MARKER.slice(0, maxChars);
  const available = maxChars - MARKER.length;
  const head = Math.ceil(available / 2);
  const tail = Math.floor(available / 2);
  return (
    content.slice(0, head).replace(/[\uD800-\uDBFF]$/, '') +
    MARKER +
    (tail ? content.slice(-tail).replace(/^[\uDC00-\uDFFF]/, '') : '')
  );
}

export function readDailyMemoryFile(filePath: string): string | null {
  const content = readTextFileHeadTail(filePath, DAILY_MEMORY_MAX_CHARS * 4);
  return content === null ? null : truncateDailyMemoryText(content);
}
