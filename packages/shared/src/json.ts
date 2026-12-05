/**
 * JSON-object parsing for untrusted text — the one `parseJsonObject` contract
 * for the gateway and the container.
 *
 * Returns the parsed object, or `null` for non-strings, invalid JSON, arrays
 * and primitives. It never returns `{}` and never throws; a caller that wants
 * either writes it at the call site (`?? {}`, or its own validator).
 */
import { isRecord } from './primitive-values.ts';

export function parseJsonObject(
  value: unknown,
): Record<string, unknown> | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
