/**
 * Gateway side of plugin admin routes: resolves the RBAC action for, and
 * dispatches, `/api/admin/<pluginId>/...` requests that no core route owns.
 *
 * Both functions read the same loaded-plugin table, so the action the HTTP
 * auth gate enforces is the one the dispatched handler was registered with;
 * an unregistered path stays unmapped and is denied to scoped callers.
 * Only the authenticated hosted session can supply identity to handlers.
 * Callers must authenticate and enforce
 * `resolvePluginAdminRouteAction` before `handleGatewayPluginAdminRoute`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WebhookHttpError } from '../channels/webhook-http.js';
import { matchLoadedPluginAdminRoute } from '../plugins/plugin-manager.js';
import {
  type AdminRbacAction,
  isPluginAdminNamespacePath,
} from '../security/admin-rbac.js';
import { sendJson } from './gateway-http-utils.js';

export function resolvePluginAdminRouteAction(
  pathname: string,
  method: string,
): AdminRbacAction | null {
  const match = matchLoadedPluginAdminRoute(method, pathname);
  return match?.kind === 'route' ? match.entry.route.rbacAction : null;
}

/**
 * A path in a catalogued plugin namespace that no loaded route matches: the
 * plugin is not installed (or is reloading). It answers 404 to every caller,
 * scoped or not, so the console can say "install the plugin" instead of
 * "Forbidden"; no core handler lives in a plugin namespace to fall through to.
 */
export function isUnservedPluginAdminPath(
  pathname: string,
  method: string,
): boolean {
  return (
    isPluginAdminNamespacePath(pathname) &&
    !matchLoadedPluginAdminRoute(method, pathname)
  );
}

/** Returns false when no plugin owns the path, so the caller answers 404. */
export async function handleGatewayPluginAdminRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth?: { kind: string; payload: Record<string, unknown> | null },
  actorSha256?: string | null,
): Promise<boolean> {
  const match = matchLoadedPluginAdminRoute(req.method || 'GET', url.pathname);
  if (!match) return false;
  if (match.kind === 'method-not-allowed') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return true;
  }
  if (match.kind === 'bad-path') {
    sendJson(res, 400, { error: 'Invalid path parameter.' });
    return true;
  }
  const { entry, params } = match;
  // A master bearer can bypass cookie same-origin checks. Never attribute a
  // mixed request to the human whose cookie travelled with it.
  const claims =
    auth?.kind === 'session' && req.headers.authorization === undefined
      ? auth.payload
      : null;
  const hostedSession =
    typeof claims?.sub === 'string' && claims.sub
      ? {
          subject: claims.sub,
          tenantId:
            typeof claims.tenantId === 'string' ? claims.tenantId : null,
          individual: claims.accountType === 'human' && claims.shared === false,
          mfa: Array.isArray(claims.amr) && claims.amr.includes('mfa'),
          explicitAction:
            Array.isArray(claims.actions) &&
            claims.actions.includes(entry.route.rbacAction),
        }
      : undefined;
  try {
    await entry.route.handler({
      req,
      res,
      url,
      params,
      hostedSession,
      actorSha256,
    });
  } catch (error) {
    if (!(error instanceof WebhookHttpError)) throw error;
    sendJson(res, error.statusCode, { error: error.message });
    return true;
  }
  if (!res.writableEnded) {
    if (!res.headersSent) res.statusCode = 204;
    res.end();
  }
  return true;
}
