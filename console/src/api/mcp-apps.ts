/**
 * Gateway calls for an MCP App view shown in a reply: its requests to its MCP
 * server (`/api/mcp-apps/request`) and the sandboxed page it is loaded into.
 */
import {
  MCP_APP_VIEW_MIME_TYPE,
  type McpAppArtifact,
  parseMcpAppArtifact,
} from '@hybridclaw/shared/mcp-apps';
import { isRecord } from '@hybridclaw/shared/primitive-values';
import { fetchArtifactBlob } from './chat';
import { requestJson } from './client';

export async function fetchMcpAppCall(
  token: string,
  artifactPath: string,
): Promise<McpAppArtifact | null> {
  const blob = await fetchArtifactBlob(token, artifactPath);
  try {
    return parseMcpAppArtifact(JSON.parse(await blob.text()));
  } catch {
    return null;
  }
}

/** One request of `call`'s view to its MCP server; resolves with the result. */
export async function requestMcpApp(
  token: string,
  call: Pick<McpAppArtifact, 'server' | 'resourceUri'>,
  method: 'tools/call' | 'resources/read',
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await requestJson<{ result?: unknown }>(
    '/api/mcp-apps/request',
    {
      token,
      signal,
      method: 'POST',
      body: {
        server: call.server,
        resourceUri: call.resourceUri,
        method,
        params,
      },
    },
  );
  return response.result;
}

export interface McpAppDocument {
  html: string;
  /** The resource's `_meta.ui.csp`, as declared; the gateway validates it. */
  csp: unknown;
  prefersBorder: boolean;
}

/** The view's HTML document out of a `resources/read` result, if it has one. */
export function readMcpAppDocument(result: unknown): McpAppDocument | null {
  const contents =
    isRecord(result) && Array.isArray(result.contents) ? result.contents : [];
  const item = contents.find(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) && entry.mimeType === MCP_APP_VIEW_MIME_TYPE,
  );
  if (!item) return null;
  let html: string;
  if (typeof item.text === 'string') {
    html = item.text;
  } else if (typeof item.blob === 'string') {
    try {
      html = new TextDecoder().decode(
        Uint8Array.from(atob(item.blob), (char) => char.charCodeAt(0)),
      );
    } catch {
      return null;
    }
  } else {
    return null;
  }
  const meta = isRecord(item._meta) ? item._meta : {};
  const ui = isRecord(meta.ui) ? meta.ui : {};
  return { html, csp: ui.csp, prefersBorder: ui.prefersBorder !== false };
}

export function mcpAppFrameUrl(csp: unknown): string {
  const params = new URLSearchParams({
    csp: JSON.stringify(isRecord(csp) ? csp : {}),
  });
  return `/api/mcp-apps/frame?${params.toString()}`;
}
