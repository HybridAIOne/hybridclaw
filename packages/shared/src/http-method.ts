/**
 * The worker and gateway must agree on read-only HTTP verbs.
 * Method classification does not establish that a server honors the verb.
 */
export function normalizeHttpMethod(value: unknown): string {
  const normalized = String(value || 'GET')
    .trim()
    .toUpperCase();
  return normalized || 'GET';
}

export function isReadOnlyHttpMethod(method: string): boolean {
  return ['GET', 'HEAD', 'OPTIONS'].includes(normalizeHttpMethod(method));
}
