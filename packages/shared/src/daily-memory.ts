/**
 * Daily-note intake uses the tool's character cap, append receipt and reading
 * of a call's action on both sides of the sandbox.
 * Oversized external notes retain both ends; this does not set durable-memory budgets.
 */
import {
  TEXT_FILE_TRUNCATION_MARKER as MARKER,
  readTextFileHeadTail,
} from './read-text-file.ts';

// Existing tool limit, shared on 2026-09-08 for issue #1466; configurable budgets deferred.
export const DAILY_MEMORY_MAX_CHARS: number = 24_000;

// First line of the memory tool's result for an append. The gateway's flush
// verifier matches it, so the tool may add lines after it but not change it.
export function memoryAppendReceipt(
  contentChars: number,
  relativePath: string,
): string {
  return `Appended ${contentChars} chars to ${relativePath}`;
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
