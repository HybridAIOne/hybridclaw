/**
 * Base-URL normalization: trims and strips trailing slashes so a path can be
 * appended with `${base}/path`.
 *
 * It does not validate the URL, enforce a scheme, or apply a default; callers
 * that need those (HTTPS-only sync, a fallback host) layer them on top.
 */
export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}
