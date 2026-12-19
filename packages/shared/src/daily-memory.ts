/**
 * The worker and gateway share the daily-note cap and write receipt format.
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
  content: string,
  relativePath: string,
): string {
  return `Appended ${content.length} chars to ${relativePath}`;
}

export function memoryWriteReceipt(result: string): string | null {
  const [receipt, footer, extra] = result.split('\n', 3);
  if (footer === undefined) return receipt;
  if (extra !== undefined || !footer.startsWith(MEMORY_CAPACITY_PREFIX))
    return null;
  return parseJsonObject(footer.slice(MEMORY_CAPACITY_PREFIX.length))
    ? receipt
    : null;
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
