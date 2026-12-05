import { readString } from '@hybridclaw/shared/primitive-values';
/**
 * Scalar configuration normalization preserves the store's existing fallback rules.
 * Unlike runtime-config, these pure helpers neither read nor persist settings.
 * They do not validate provider availability, credentials or routing authority.
 */
export function normalizeString(
  value: unknown,
  fallback: string,
  opts?: { allowEmpty?: boolean; trim?: boolean },
): string {
  const trim = opts?.trim !== false;
  const allowEmpty = opts?.allowEmpty ?? true;
  if (typeof value !== 'string') return fallback;
  const normalized = trim ? value.trim() : value;
  if (!allowEmpty && normalized.length === 0) return fallback;
  return normalized;
}

export function normalizeStringArray(
  value: unknown,
  fallback: string[],
): string[] {
  if (Array.isArray(value)) {
    const normalized = value.map((item) => readString(item)).filter(Boolean);
    if (normalized.length > 0) return normalized;
    return fallback;
  }

  if (typeof value === 'string') {
    const parsed = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    return parsed.length > 0 ? parsed : fallback;
  }

  return fallback;
}

export function normalizeBaseUrl(value: unknown, fallback: string): string {
  const candidate = normalizeString(value, fallback, { allowEmpty: false });
  return candidate.replace(/\/+$/, '') || fallback;
}
