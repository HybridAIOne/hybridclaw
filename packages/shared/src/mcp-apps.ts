/**
 * MCP Apps (`io.modelcontextprotocol/ui`, spec 2026-01-26): what a tool's
 * `_meta.ui` declares, the artifact a reply carries for a tool call whose view
 * the chat draws, and the policy a view's document is served under.
 * Pure parsing and string building: no MCP connection and no rendering here.
 */
import { isRecord } from './primitive-values.js';

export const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui';
/** Media type of a view's HTML document, as the server returns it. */
export const MCP_APP_VIEW_MIME_TYPE = 'text/html;profile=mcp-app';
/** Media type of the reply artifact for one tool call with a view. */
export const MCP_APP_ARTIFACT_MIME_TYPE =
  'application/vnd.hybridai.mcp-app+json';

/**
 * Request `_meta` key on calls the runtime makes for a view to the HybridAI
 * server: the view's resource. That server fronts many connectors under one
 * name and uses it to keep a view inside its own connector.
 */
export const MCP_APP_VIEW_RESOURCE_META = 'hybridai/viewResource';

/**
 * Request header the runtime sends to the HybridAI server: it draws views and
 * marks their requests as above. Without it that server offers no views. The
 * value is `marked` on the agent's connection and `view` on a connection made
 * for a view, whose requests that server counts apart from the agent's.
 */
export const MCP_APP_VIEWS_HEADER = 'X-HybridAI-Views';

export type McpToolAudience = 'model' | 'app';

/** A tool's `_meta.ui`: its view, and who may call it. Both are optional. */
export interface McpToolUi {
  resourceUri?: string;
  visibility?: McpToolAudience[];
}

export function readUiResourceUri(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('ui://')
    ? value
    : undefined;
}

export function readMcpToolUi(meta: unknown): McpToolUi | undefined {
  if (!isRecord(meta)) return undefined;
  const ui = isRecord(meta.ui) ? meta.ui : {};
  // `ui/resourceUri` is the spec's deprecated flat key; servers still send it.
  const resourceUri =
    readUiResourceUri(ui.resourceUri) ??
    readUiResourceUri(meta['ui/resourceUri']);
  const visibility =
    Array.isArray(ui.visibility) &&
    ui.visibility.every((entry) => entry === 'model' || entry === 'app')
      ? (ui.visibility as McpToolAudience[])
      : undefined;
  if (!resourceUri && !visibility) return undefined;
  return {
    ...(resourceUri ? { resourceUri } : {}),
    ...(visibility ? { visibility: [...visibility] } : {}),
  };
}

/** A tool without a declared audience is for the model and for views. */
export function isMcpToolVisibleTo(
  ui: McpToolUi | undefined,
  audience: McpToolAudience,
): boolean {
  return !ui?.visibility || ui.visibility.includes(audience);
}

/** One tool call whose view the chat draws, as the reply's artifact file. */
export interface McpAppArtifact {
  /** The MCP server's name in the runtime's config. */
  server: string;
  /** The tool's name on that server. */
  tool: string;
  resourceUri: string;
  arguments: Record<string, unknown>;
  /** The MCP `CallToolResult` the view is handed. */
  result: {
    content: unknown[];
    structuredContent?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  };
}

export function parseMcpAppArtifact(value: unknown): McpAppArtifact | null {
  if (!isRecord(value) || !isRecord(value.result)) return null;
  const { server, tool } = value;
  const resourceUri = readUiResourceUri(value.resourceUri);
  if (typeof server !== 'string' || !server) return null;
  if (typeof tool !== 'string' || !tool) return null;
  if (!resourceUri) return null;
  const { content, structuredContent, _meta } = value.result;
  return {
    server,
    tool,
    resourceUri,
    arguments: isRecord(value.arguments) ? value.arguments : {},
    result: {
      content: Array.isArray(content) ? content : [],
      ...(isRecord(structuredContent) ? { structuredContent } : {}),
      ...(isRecord(_meta) ? { _meta } : {}),
    },
  };
}

/**
 * What a view reports about its state for the model
 * (`ui/update-model-context`), with the app artifact's names for the view.
 * A chat client sends the contexts of the views it shows with each turn.
 */
export interface McpAppViewContext {
  server: string;
  tool: string;
  resourceUri: string;
  text?: string;
  structuredContent?: Record<string, unknown>;
}

// A view's script decides how much it reports; these bound what a turn adds
// to the model's input (agent call, 2026-12-11, pending owner review).
export const MCP_APP_CONTEXT_MAX_CHARS = 8000;
export const MCP_APP_CONTEXT_MAX_VIEWS = 4;
const MCP_APP_CONTEXT_MAX_NAME_CHARS = 200;
const MCP_APP_CONTEXT_MAX_URI_CHARS = 2000;

/** A context's size as the limit counts it: the text plus the object as JSON. */
export function mcpAppContextSize(
  context: Pick<McpAppViewContext, 'text' | 'structuredContent'>,
): number {
  return (
    (context.text?.length ?? 0) +
    (context.structuredContent
      ? JSON.stringify(context.structuredContent).length
      : 0)
  );
}

function parseMcpAppViewContext(value: unknown): McpAppViewContext | null {
  if (!isRecord(value)) return null;
  const { server, tool, text, structuredContent } = value;
  const resourceUri = readUiResourceUri(value.resourceUri);
  const isName = (name: unknown): name is string =>
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= MCP_APP_CONTEXT_MAX_NAME_CHARS;
  if (!isName(server) || !isName(tool)) return null;
  if (!resourceUri || resourceUri.length > MCP_APP_CONTEXT_MAX_URI_CHARS) {
    return null;
  }
  if (text !== undefined && typeof text !== 'string') return null;
  if (structuredContent !== undefined && !isRecord(structuredContent)) {
    return null;
  }
  const context: McpAppViewContext = {
    server,
    tool,
    resourceUri,
    ...(text ? { text } : {}),
    ...(structuredContent ? { structuredContent } : {}),
  };
  const size = mcpAppContextSize(context);
  return size > 0 && size <= MCP_APP_CONTEXT_MAX_CHARS ? context : null;
}

/** The contexts a chat turn came with; `null` when the field is malformed. */
export function parseMcpAppViewContexts(
  value: unknown,
): McpAppViewContext[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MCP_APP_CONTEXT_MAX_VIEWS) {
    return null;
  }
  const contexts: McpAppViewContext[] = [];
  for (const entry of value) {
    const context = parseMcpAppViewContext(entry);
    if (!context) return null;
    contexts.push(context);
  }
  return contexts;
}

// A declared domain is copied into the policy only in this exact shape, so a
// resource cannot add a directive, a keyword or a scheme source of its own.
const CSP_DOMAIN = /^(https|wss):\/\/(\*\.)?[a-z0-9.-]+(:\d+)?$/i;

function cspDomains(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is string =>
      typeof entry === 'string' && CSP_DOMAIN.test(entry),
  );
}

/**
 * The Content-Security-Policy a view's document runs under, from the
 * resource's `_meta.ui.csp`: inline code, plus exactly the domains declared.
 * The caller adds `sandbox` and `frame-ancestors` for how it serves the view.
 */
export function buildMcpAppCsp(csp: unknown): string {
  const declared = isRecord(csp) ? csp : {};
  const resources = cspDomains(declared.resourceDomains);
  const connect = cspDomains(declared.connectDomains);
  const frames = cspDomains(declared.frameDomains);
  const sources = (fixed: string[], domains: string[]): string =>
    [...fixed, ...domains].join(' ') || "'none'";
  return [
    "default-src 'none'",
    `script-src ${sources(["'unsafe-inline'"], resources)}`,
    `style-src ${sources(["'unsafe-inline'"], resources)}`,
    `img-src ${sources(['data:'], resources)}`,
    `font-src ${sources([], resources)}`,
    `media-src ${sources(['data:'], resources)}`,
    `connect-src ${sources([], connect)}`,
    `frame-src ${sources([], frames)}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
