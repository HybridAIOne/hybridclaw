import http from 'node:http';

export interface SeenMcpRequest {
  method: string;
  params: Record<string, unknown> | undefined;
}

export const FORECAST_VIEW_URI = 'ui://weather/forecast.html';
export const FORECAST_VIEW_HTML =
  '<!doctype html><title>Forecast</title><p>view</p>';

export const MCP_APP_TOOLS = [
  {
    name: 'show_forecast',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: FORECAST_VIEW_URI } },
  },
  {
    name: 'refresh_forecast',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'book_trip',
    inputSchema: { type: 'object' },
    _meta: { ui: { resourceUri: FORECAST_VIEW_URI } },
  },
  {
    name: 'agent_only_lookup',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ['model'] } },
  },
  {
    name: 'clear_forecast',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true, destructiveHint: true },
  },
];

export interface McpAppServerOptions {
  /** The page of tools at a cursor; every tool on one page by default. */
  listTools?: (cursor: string | undefined) => {
    tools: unknown[];
    nextCursor?: string;
  };
  viewHtml?: string;
  /** A method whose requests are never answered; `DELETE` for ending a session. */
  silent?: string;
  /** The protocol version the server answers `initialize` with. */
  protocolVersion?: string;
}

function answer(
  message: { method: string; params?: Record<string, unknown> },
  options: McpAppServerOptions,
): unknown {
  switch (message.method) {
    case 'initialize':
      return {
        protocolVersion: options.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'weather', version: '1.0.0' },
      };
    case 'tools/list':
      return (
        options.listTools?.(message.params?.cursor as string | undefined) ?? {
          tools: MCP_APP_TOOLS,
        }
      );
    case 'resources/read':
      return {
        contents: [
          {
            uri: message.params?.uri,
            mimeType: 'text/html;profile=mcp-app',
            text: options.viewHtml ?? FORECAST_VIEW_HTML,
            _meta: {
              ui: { csp: { connectDomains: ['https://api.weather.example'] } },
            },
          },
        ],
      };
    default:
      return message.params?.name === 'book_trip' &&
        (message.params.arguments as { fail?: boolean } | undefined)?.fail
        ? { content: [{ type: 'text', text: 'sold out' }], isError: true }
        : {
            content: [{ type: 'text', text: '12 °C in Berlin' }],
            structuredContent: { city: 'Berlin', celsius: 12 },
            _meta: { viewState: 'day' },
          };
  }
}

/**
 * A Streamable-HTTP MCP server with MCP Apps tools: one with a view, one only
 * its view may call, one that writes, and one only the agent may call.
 */
export async function startMcpAppServer(
  options: McpAppServerOptions = {},
): Promise<{
  url: string;
  seen: SeenMcpRequest[];
  /** The headers of each request, in order. */
  headers: http.IncomingHttpHeaders[];
  /** The sessions a client ended. */
  ended: string[];
  /** How often a client stopped waiting for a session to end. */
  givenUp: () => number;
  close: () => Promise<void>;
}> {
  const seen: SeenMcpRequest[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  const ended: string[] = [];
  let givenUp = 0;
  const server = http.createServer(async (req, res) => {
    headers.push(req.headers);
    if (req.method === 'DELETE') {
      ended.push(String(req.headers['mcp-session-id']));
      if (options.silent === 'DELETE') {
        res.once('close', () => {
          givenUp += 1;
        });
        return;
      }
      res.writeHead(200).end();
      return;
    }
    // No standalone SSE stream: the client carries on without one.
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let text = '';
    for await (const chunk of req) text += chunk;
    const message = JSON.parse(text) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    seen.push({ method: message.method, params: message.params });
    if (message.method === options.silent) return;
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      ...(message.method === 'initialize'
        ? { 'Mcp-Session-Id': 'session-1' }
        : {}),
    });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: answer(message, options),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Missing test server address');
  }
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    seen,
    headers,
    ended,
    givenUp: () => givenUp,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
