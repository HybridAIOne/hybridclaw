/**
 * A view's own requests to its MCP server (MCP Apps), answered by the gateway
 * on a connection of its own, without a model turn. A view reads: a tool it
 * calls must be visible to apps, read-only and not disabled by the operator.
 * Unlike the worker's approval flow, nothing here asks the user, and only
 * remote (HTTP/SSE) servers are reached: a worker's connections are its own.
 */
import { errorMessage } from '@hybridclaw/shared/errors';
import {
  isMcpToolVisibleTo,
  MCP_APP_VIEW_MIME_TYPE,
  MCP_APP_VIEW_RESOURCE_META,
  MCP_APP_VIEWS_HEADER,
  MCP_APPS_EXTENSION,
  readMcpToolUi,
  readUiResourceUri,
} from '@hybridclaw/shared/mcp-apps';
import { HYBRIDAI_MCP_SERVER_NAME } from '@hybridclaw/shared/mcp-server-config';
import {
  buildMcpServerNamespaces,
  sanitizeMcpToolSegment,
} from '@hybridclaw/shared/mcp-tool-namespaces';
import { isRecord } from '@hybridclaw/shared/primitive-values';
import { compileToolPatterns } from '@hybridclaw/shared/tool-patterns';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolResultSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { APP_VERSION, MCP_SERVERS } from '../config/config.js';
import {
  getRuntimeConfig,
  getRuntimeDisabledToolNames,
} from '../config/runtime-config.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import type { McpServerConfig } from '../types/models.js';
import { withAutoHybridAIConnectorsMcpServer } from './hybridai-connectors.js';
import { resolveMcpServersForRuntime } from './mcp-oauth.js';

// One deadline for a whole request, connecting included: a person is looking
// at the view while it waits (agent call, 2026-12-10, pending owner review).
const MCP_APP_REQUEST_TIMEOUT_MS = 30_000;
// The most the gateway reads of one answer of a server: a view's document
// with its assets inlined. The HybridAI server passes on up to 5 MiB of a
// document and escapes what is not ASCII, which at worst triples text that
// is valid UTF-8 (agent call, 2026-12-10, pending owner review).
const MCP_APP_RESPONSE_MAX_BYTES = 16 * 1024 * 1024;
// Ending the server's session has its own time: the deadline may be over by
// then (agent call, 2026-12-10, pending owner review).
const MCP_APP_SESSION_END_TIMEOUT_MS = 2_000;
// A server that never stops paging its tools does not hold a request open
// (agent call, 2026-12-10, pending owner review).
const MCP_APP_TOOL_PAGES = 50;

export interface McpAppRequest {
  server: string;
  /** The view on whose behalf the request is made. */
  resourceUri: string;
  method: 'resources/read' | 'tools/call';
  params: Record<string, unknown>;
}

export function parseMcpAppRequest(body: unknown): McpAppRequest {
  if (!isRecord(body)) {
    throw new GatewayRequestError(400, 'Expected a JSON object.');
  }
  const { server, method, params } = body;
  const resourceUri = readUiResourceUri(body.resourceUri);
  if (typeof server !== 'string' || !server) {
    throw new GatewayRequestError(400, '`server` is required.');
  }
  if (!resourceUri) {
    throw new GatewayRequestError(400, '`resourceUri` must be a ui:// URI.');
  }
  if (method !== 'resources/read' && method !== 'tools/call') {
    throw new GatewayRequestError(
      400,
      '`method` must be resources/read or tools/call.',
    );
  }
  if (!isRecord(params)) {
    throw new GatewayRequestError(400, '`params` must be an object.');
  }
  return { server, resourceUri, method, params };
}

function isReadOnlyTool(config: McpServerConfig, tool: Tool): boolean {
  const overrides = config.toolBehavior?.overrides;
  // The operator's declaration beats the server's own hint, either way.
  if (overrides && Object.hasOwn(overrides, tool.name)) {
    return overrides[tool.name] === 'read-only';
  }
  return (
    tool.annotations?.readOnlyHint === true &&
    tool.annotations.destructiveHint !== true
  );
}

type McpAppAsk =
  | { uri: string }
  | { name: string; arguments: Record<string, unknown> };

function readAsk(
  method: McpAppRequest['method'],
  params: McpAppRequest['params'],
): McpAppAsk {
  if (method === 'resources/read') {
    const { uri } = params;
    if (typeof uri !== 'string' || !uri) {
      throw new GatewayRequestError(400, '`params.uri` is required.');
    }
    return { uri };
  }
  const { name } = params;
  const args = params.arguments ?? {};
  if (typeof name !== 'string' || !name || !isRecord(args)) {
    throw new GatewayRequestError(
      400,
      '`params.name` and an object `params.arguments` are required.',
    );
  }
  return { name, arguments: args };
}

/**
 * The HybridAI server lists each connector's tools and views under the
 * connector's id, which is the first segment of the view's URI there. A view
 * names both as its own server does, so the connector is put in front.
 */
function forHybridAIServer(request: McpAppRequest): McpAppRequest['params'] {
  const connector = request.resourceUri.slice('ui://'.length).split('/')[0];
  const { name, uri } = request.params;
  if (request.method === 'tools/call') {
    return typeof name === 'string' && name
      ? { ...request.params, name: `${connector}__${name}` }
      : request.params;
  }
  const own = readUiResourceUri(uri);
  return own && own !== request.resourceUri
    ? {
        ...request.params,
        uri: `ui://${connector}/${own.slice('ui://'.length)}`,
      }
    : request.params;
}

/** Whether the operator's `tools.disabled` names the tool, as the agent knows it. */
function isDisabledTool(
  servers: Record<string, McpServerConfig>,
  server: string,
  tool: string,
): boolean {
  // Over every configured server, as the worker names them.
  const namespace = buildMcpServerNamespaces(Object.keys(servers)).get(server);
  return compileToolPatterns([
    ...getRuntimeDisabledToolNames(getRuntimeConfig()),
  ])(`${namespace}__${sanitizeMcpToolSegment(tool)}`);
}

async function findTool(
  client: Client,
  name: string,
  signal: AbortSignal,
): Promise<Tool | null> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MCP_APP_TOOL_PAGES; page += 1) {
    const listed = await client.listTools(cursor ? { cursor } : undefined, {
      signal,
    });
    const tool = listed.tools.find((entry) => entry.name === name);
    if (tool) return tool;
    cursor = listed.nextCursor;
    if (!cursor || seen.has(cursor)) return null;
    seen.add(cursor);
  }
  return null;
}

function capped(response: Response): Response {
  if (!response.body) return response;
  let read = 0;
  const counted = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        read += chunk.byteLength;
        if (read > MCP_APP_RESPONSE_MAX_BYTES) {
          controller.error(new Error('The answer is too large.'));
        } else {
          controller.enqueue(chunk);
        }
      },
    }),
  );
  return new Response(counted, response);
}

// Rejects once `signal` aborts; `work` itself goes on.
function unless<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
    work.then(resolve, reject);
  });
}

async function connect(
  config: McpServerConfig,
  deadline: AbortSignal,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const headers = config.headers ?? {};
  let limit = deadline;
  const boundedFetch: FetchLike = async (url, init) => {
    const merged = new Headers(init?.headers);
    for (const [key, value] of Object.entries(headers)) merged.set(key, value);
    const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
    return capped(await fetch(url, { ...init, headers: merged, signal }));
  };
  const url = new URL(String(config.url || ''));
  const transport =
    config.transport === 'sse'
      ? new SSEClientTransport(url, { fetch: boundedFetch })
      : new StreamableHTTPClientTransport(url, { fetch: boundedFetch });
  const client = new Client(
    { name: 'hybridclaw-gateway', version: APP_VERSION },
    {
      capabilities: {
        extensions: {
          [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_VIEW_MIME_TYPE] },
        },
      },
    },
  );
  // A stateful server keeps the session until it is ended or times out, so
  // it is ended after a request that ran out of time or lost its caller too.
  const endSession = async (over: typeof transport) => {
    limit = AbortSignal.timeout(MCP_APP_SESSION_END_TIMEOUT_MS);
    if (over instanceof StreamableHTTPClientTransport) {
      await over.terminateSession().catch(() => undefined);
    }
  };
  try {
    await client.connect(transport, { signal: deadline });
  } catch (error) {
    // The SDK has closed the transport by now, so a session the server opened
    // before connecting failed is ended over a new one.
    const sessionId =
      transport instanceof StreamableHTTPClientTransport
        ? transport.sessionId
        : undefined;
    if (sessionId) {
      void endSession(
        new StreamableHTTPClientTransport(url, {
          fetch: boundedFetch,
          sessionId,
        }),
      );
    }
    await transport.close().catch(() => undefined);
    throw error;
  }
  return {
    client,
    close: async () => {
      await endSession(transport);
      await client.close().catch(() => undefined);
    },
  };
}

/**
 * Runs one request of a view against its server, one of `servers` (the
 * runtime's MCP servers by default), and returns the MCP result. Refusals and
 * failures are `GatewayRequestError`s: 404 for a server that is not a remote
 * one, 502 when the server fails. A tool the view may not call is answered as
 * a failed call. `gone` aborts the request when its caller no longer waits.
 */
export async function runMcpAppRequest(
  request: McpAppRequest,
  servers: Record<
    string,
    McpServerConfig
  > = withAutoHybridAIConnectorsMcpServer(MCP_SERVERS),
  gone?: AbortSignal,
): Promise<unknown> {
  const configured = Object.hasOwn(servers, request.server)
    ? servers[request.server]
    : undefined;
  if (
    !configured ||
    configured.enabled === false ||
    configured.transport === 'stdio'
  ) {
    throw new GatewayRequestError(404, 'Unknown MCP server.');
  }
  const viaHybridAI = request.server === HYBRIDAI_MCP_SERVER_NAME;
  const meta = viaHybridAI
    ? { _meta: { [MCP_APP_VIEW_RESOURCE_META]: request.resourceUri } }
    : {};
  const ask = readAsk(
    request.method,
    viaHybridAI ? forHybridAIServer(request) : request.params,
  );
  const timeout = AbortSignal.timeout(MCP_APP_REQUEST_TIMEOUT_MS);
  const deadline = gone ? AbortSignal.any([timeout, gone]) : timeout;

  let config: McpServerConfig;
  let client: Client;
  let close: () => Promise<void>;
  try {
    // Only this server's sign-in is refreshed, which has a longer time of its own.
    const resolved = await unless(
      deadline,
      resolveMcpServersForRuntime({
        [request.server]: viaHybridAI
          ? {
              ...configured,
              headers: {
                ...configured.headers,
                [MCP_APP_VIEWS_HEADER]: 'view',
              },
            }
          : configured,
      }),
    );
    config = resolved[request.server];
    ({ client, close } = await connect(config, deadline));
  } catch (error) {
    throw new GatewayRequestError(
      502,
      `MCP server is unavailable: ${errorMessage(error)}`,
    );
  }
  try {
    if ('uri' in ask) {
      return await client.readResource(
        { ...ask, ...meta },
        { signal: deadline },
      );
    }
    const tool = await findTool(client, ask.name, deadline);
    if (
      !tool ||
      !isMcpToolVisibleTo(readMcpToolUi(tool._meta), 'app') ||
      !isReadOnlyTool(config, tool) ||
      isDisabledTool(servers, request.server, ask.name)
    ) {
      // A tool's answer, not a status: 403 is how this gateway refuses a caller.
      return {
        content: [
          {
            type: 'text',
            text: 'A view may only call read-only tools of its own server.',
          },
        ],
        isError: true,
      };
    }
    return await client.callTool({ ...ask, ...meta }, CallToolResultSchema, {
      signal: deadline,
    });
  } catch (error) {
    throw new GatewayRequestError(
      502,
      `MCP request failed: ${errorMessage(error)}`,
    );
  } finally {
    // The caller does not wait for the session to end.
    void close();
  }
}
