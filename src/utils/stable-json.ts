/**
 * Deterministic JSON for content fingerprints: object key order is immaterial,
 * while array order and ordinary JSON value semantics are preserved.
 */
import { isRecord } from '@hybridclaw/shared/primitive-values';
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, entry) =>
    isRecord(entry)
      ? Object.fromEntries(
          Object.keys(entry as Record<string, unknown>)
            .sort((left, right) => left.localeCompare(right))
            .map((key) => [key, (entry as Record<string, unknown>)[key]]),
        )
      : entry,
  );
}
