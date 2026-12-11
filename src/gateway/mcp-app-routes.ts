/**
 * HTTP side of MCP Apps: `MCP_APP_REQUEST_PATH` passes a view's request on
 * (`src/mcp/app-requests.ts` decides what a view may ask), and
 * `MCP_APP_FRAME_PATH` is the empty sandboxed page a web client loads a view
 * into. That page holds nothing and needs no sign-in; its response header
 * confines the view, so the policy is built here, never taken verbatim.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildMcpAppCsp } from '@hybridclaw/shared/mcp-apps';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import {
  MCP_APP_FRAME_PATH,
  MCP_APP_REQUEST_PATH,
} from '../security/admin-rbac.js';
import { readJsonBody, sendJson } from './gateway-http-utils.js';

export { MCP_APP_FRAME_PATH, MCP_APP_REQUEST_PATH };

export async function handleMcpAppRequestRoute(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  try {
    // Loaded on first use: the MCP SDK stays out of the gateway's startup.
    const { parseMcpAppRequest, runMcpAppRequest } = await import(
      '../mcp/app-requests.js'
    );
    const request = parseMcpAppRequest(await readJsonBody(req));
    // A view that is closed no longer waits; neither does its server then.
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    const result = await runMcpAppRequest(request, undefined, gone.signal);
    // Not `sendJson`: it drops `stack` keys, and a result is its server's data.
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ result }));
  } catch (error) {
    if (!(error instanceof GatewayRequestError)) throw error;
    sendJson(res, error.statusCode, { error: error.message });
  }
}

// The page waits for its document, then becomes it: `document.open` drops this
// script and its listener, and the response's policy stays with the document.
const FRAME_PAGE = `<!doctype html>
<meta charset="utf-8">
<script>
addEventListener('message', function (event) {
  if (event.source !== parent) return;
  var message = event.data;
  if (!message || message.method !== 'ui/notifications/sandbox-resource-ready') return;
  var html = message.params && message.params.html;
  if (typeof html !== 'string') return;
  document.open();
  document.write(html);
  document.close();
});
parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} }, '*');
</script>
`;

export function handleMcpAppFrameRoute(res: ServerResponse, url: URL): void {
  let csp: unknown;
  try {
    csp = JSON.parse(url.searchParams.get('csp') || '{}');
  } catch {
    csp = {};
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // `sandbox` without allow-same-origin: the view's origin is opaque even
    // when the page is opened outside a frame.
    'Content-Security-Policy': `${buildMcpAppCsp(csp)}; sandbox allow-scripts allow-forms; frame-ancestors 'self'`,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(FRAME_PAGE);
}
