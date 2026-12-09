import { readString } from '@hybridclaw/shared/primitive-values';

export function normalizeTrimmedStringArray(
  values: readonly unknown[] | undefined,
): string[] {
  return (values ?? []).map((value) => readString(value)).filter(Boolean);
}

export function dedupeStrings(
  values: readonly unknown[] | undefined,
): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const rawValue of values ?? []) {
    const value = String(rawValue || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    deduped.push(value);
  }
  return deduped;
}

export function normalizeTrimmedUniqueStringArray(
  values: readonly unknown[] | undefined,
): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const value of values ?? []) {
    const entry = readString(value);
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    normalized.push(entry);
  }
  return normalized;
}

export function normalizeOptionalTrimmedUniqueStringArray(
  value: unknown,
): string[] | undefined {
  if (value === null || value === undefined) return undefined;
  return Array.isArray(value)
    ? normalizeTrimmedUniqueStringArray(value)
    : undefined;
}

export function normalizeTrimmedStringSet(
  values: readonly unknown[] | undefined,
): Set<string> {
  return new Set(normalizeTrimmedStringArray(values));
}
