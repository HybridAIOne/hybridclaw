/**
 * Stored expiry timestamps — one rule for "is this credential past its expiry".
 *
 * API tokens and app publications store `expires_at` as text and apply the
 * rule twice: in JS on every verify, and as `expires_at <= now` in SQL when
 * pruning. Both agree only on canonical four-digit-year ISO strings, where
 * string order is time order, so only those are stored and anything else
 * reads as expired. NOT a general date parser for user input.
 */

const CANONICAL_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** `value` as a canonical ISO string, or null; throws for dates outside years 0–9999. */
export function normalizeStoredExpiry(
  value: string | Date | null | undefined,
  subject: string,
): string | null {
  if (value === null || value === undefined) return null;
  const candidate = value instanceof Date ? value : new Date(value.trim());
  if (Number.isNaN(candidate.getTime())) {
    throw new Error(`${subject} must be a valid date.`);
  }
  const iso = candidate.toISOString();
  // `+010000-…` sorts before `2026-…` as text, so the SQL prune would delete
  // it while the JS check kept it valid.
  if (!CANONICAL_ISO_RE.test(iso)) {
    throw new Error(`${subject} must be between years 0000 and 9999.`);
  }
  return iso;
}

/** The SQL prune's rule (`expires_at <= now`) in JS; a non-canonical value is past. */
export function isStoredExpiryPast(
  expiresAt: string | null,
  now: Date,
): boolean {
  if (!expiresAt) return false;
  if (!CANONICAL_ISO_RE.test(expiresAt)) return true;
  return expiresAt <= now.toISOString();
}
