/**
 * Gallery URLs are origin-relative and carry no credentials. Identifying a
 * route never grants access to the app or its workspace.
 */
const APP_PREFIX = '/api/apps/';
export const APP_VIEW_SUFFIX = '/view';

export function appViewPath(id: string): string {
  return `${APP_PREFIX}${encodeURIComponent(id)}${APP_VIEW_SUFFIX}`;
}

/**
 * Parse `/api/apps/<id>` (or `/api/apps/<id><suffix>`, e.g. `/view`) into the
 * app id. Returns null for non-matching paths or malformed ids rather than
 * throwing, so it is safe to call from the pre-auth dispatch section.
 */
export function parseApiAppId(pathname: string, suffix = ''): string | null {
  if (!pathname.startsWith(APP_PREFIX)) return null;
  let rest = pathname.slice(APP_PREFIX.length);
  if (suffix) {
    if (!rest.endsWith(suffix)) return null;
    rest = rest.slice(0, rest.length - suffix.length);
  }
  if (!rest || rest.includes('/')) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return null;
  }
}
