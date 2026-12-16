/**
 * MCP connections own discovered tools and bind scheduling trust to their config.
 * Overlap needs both live and requested config trust, including after a failed
 * replacement. Unlike approval-policy, this manager does not grant approvals
 * or infer concurrency from tool names. Calls to the HybridAI server carry the
 * boost handshake. Only a trusted read can be replayed after reconnecting.
 * An answer to a boost offer is always sent at most once.
 */

import { createHash } from 'node:crypto';
import { TOOL_ERROR_CODES } from '@hybridclaw/contracts/tool-error-code';
import {
  type BoostAnswer,
  parseBoostOffer,
} from '@hybridclaw/shared/boost-offer';
import {
  CONNECTOR_APPROVAL_CONTEXT_META,
  CONNECTOR_APPROVAL_META,
  CONNECTOR_APPROVAL_REQUIRED_META,
  parseConnectorApproval,
} from '@hybridclaw/shared/connector-approval';
import { errorMessage } from '@hybridclaw/shared/errors';
import {
  isMcpToolVisibleTo,
  MCP_APP_VIEW_MIME_TYPE,
  MCP_APPS_EXTENSION,
  readMcpToolUi,
} from '@hybridclaw/shared/mcp-apps';
import {
  HYBRIDAI_MCP_SERVER_NAME,
  parseMcpToolBehaviorConfig,
} from '@hybridclaw/shared/mcp-server-config';
import {
  buildMcpServerNamespaces,
  sanitizeMcpToolSegment,
} from '@hybridclaw/shared/mcp-tool-namespaces';
import { isRecord, toTrimmedString } from '@hybridclaw/shared/primitive-values';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  CallToolResult,
  Tool as SdkTool,
} from '@modelcontextprotocol/sdk/types.js';
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { emitRuntimeEvent } from '../extensions.js';
import type { ToolDefinition, ToolRunResult } from '../types.js';
import { configsEqual } from './config-watcher.js';
import { classifyMcpTool } from './tool-classifier.js';
import { isParallelSafeMcpTool } from './tool-concurrency.js';
import {
  BOOST_META,
  BOOST_OFFER_META,
  BOOST_OFFERS_META,
  DEFER_LOADING_META,
  ERROR_CODE_META,
  type LiveHeaders,
  type McpClientHandle,
  type McpServerConfig,
  type McpToolBehavior,
  type McpToolDefinition,
} from './types.js';

const MCP_CONNECT_TIMEOUT_MS = 60_000;
const MCP_TOOL_CALL_TIMEOUT_MS = 120_000;
// A warm worker lists a server's tools again on a turn that starts over a
// minute after the last listing. HybridAI's gateway adds catalog tools without
// a config change and sends no tools/list_changed (agent call, 2026-10-03).
const MCP_TOOLS_MAX_AGE_MS = 60_000;
// The listing runs before the turn, so a slow server must not hold it long.
const MCP_RELIST_TIMEOUT_MS = 5_000;
// 32,000 chars of serialized schema per server, ≈8K tokens (agent call,
// 2026-10-02, pending owner review). A server's tools load in listing order
// until the budget is spent; the rest go behind tool_catalog, since a catalog
// step costs a model round trip. Per tool, not per server (2026-10-26): one
// more connector on HybridAI's gateway put all its tools, mail and calendar
// included, behind the catalog. Deferred: a budget for the whole tool payload.
const MAX_LOADED_SERVER_SCHEMA_CHARS = 32_000;
const MCP_CLIENT_INFO = {
  name: 'hybridclaw-agent',
  version: process.env.npm_package_version || '0.0.0',
};

interface ToolIndexEntry extends McpToolBehavior {
  serverName: string;
  toolName: string;
  uiResourceUri?: string;
}

interface ListToolsResult {
  tools: SdkTool[];
  nextCursor?: string;
}

function stableHash(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 8);
}

function cloneConfig(config: McpServerConfig): McpServerConfig {
  const cloned = JSON.parse(JSON.stringify(config)) as McpServerConfig;
  cloned.toolBehavior = parseMcpToolBehaviorConfig(cloned.toolBehavior);
  return cloned;
}

/**
 * Adds `headers` to every request on top of the SDK's own. They are read per
 * request, so a rotated token takes effect without a new connection.
 */
function fetchWithHeaders(headers: LiveHeaders): FetchLike {
  return (url, init) => {
    const merged = new Headers(init?.headers);
    for (const [key, value] of Object.entries(headers.current)) {
      merged.set(key, value);
    }
    return fetch(url, { ...init, headers: merged });
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * A JSON-RPC error the server sent back (bad arguments, a failure inside the
 * tool, output that fails its schema): the connection works, so the server
 * keeps its tools and the same call is not sent again.
 */
function isAnsweredByServer(error: unknown): boolean {
  return (
    error instanceof McpError &&
    error.code !== ErrorCode.ConnectionClosed &&
    error.code !== ErrorCode.RequestTimeout
  );
}

function buildNamespacedToolName(
  serverNamespace: string,
  toolName: string,
  seen: Set<string>,
): string {
  const base = `${serverNamespace}__${sanitizeMcpToolSegment(toolName)}`;
  if (!seen.has(base)) {
    seen.add(base);
    return base;
  }
  const deduped = `${base}_${stableHash(`${serverNamespace}:${toolName}`)}`;
  seen.add(deduped);
  return deduped;
}

function normalizeParametersSchema(
  inputSchema: Record<string, unknown>,
): ToolDefinition['function']['parameters'] {
  const properties = isRecord(inputSchema.properties)
    ? inputSchema.properties
    : {};
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    : [];
  return {
    ...inputSchema,
    type: 'object',
    properties:
      properties as ToolDefinition['function']['parameters']['properties'],
    required,
  } as ToolDefinition['function']['parameters'];
}

function renderToolBlock(block: CallToolResult['content'][number]): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource':
      return 'text' in block.resource
        ? block.resource.text
        : `[resource ${block.resource.uri}]`;
    case 'resource_link':
      return `[resource link ${block.name}: ${block.uri}]`;
    case 'image':
      return `[image ${block.mimeType}]`;
    case 'audio':
      return `[audio ${block.mimeType}]`;
    default:
      return JSON.stringify(block);
  }
}

function renderCallToolResult(result: CallToolResult): string {
  const segments: string[] = [];
  for (const block of result.content || []) {
    const rendered = renderToolBlock(block).trim();
    if (rendered) segments.push(rendered);
  }
  if (
    result.structuredContent &&
    Object.keys(result.structuredContent).length
  ) {
    segments.push(JSON.stringify(result.structuredContent, null, 2));
  }
  const body =
    segments.join('\n\n').trim() ||
    (result.isError
      ? 'MCP tool returned an error without textual details.'
      : 'MCP tool completed with no textual output.');
  return result.isError ? `Error: ${body}` : body;
}

export class McpClientManager {
  private readonly clients = new Map<string, McpClientHandle>();
  private readonly configs = new Map<string, McpServerConfig>();
  private readonly toolIndex = new Map<string, ToolIndexEntry>();
  private readonly closingServers = new Set<string>();
  private readonly replaceLocks = new Map<string, Promise<void>>();

  async initFromConfig(
    servers: Record<string, McpServerConfig>,
  ): Promise<void> {
    for (const [name, config] of Object.entries(servers)) {
      await this.replaceClient(name, config);
    }
  }

  isKnownTool(name: string): boolean {
    return this.toolIndex.has(name);
  }

  getToolBehavior(name: string): McpToolBehavior | undefined {
    const entry = this.toolIndex.get(name);
    const handle = entry && this.clients.get(entry.serverName);
    const config = entry && this.configs.get(entry.serverName);
    return (
      entry && {
        kind: entry.kind,
        platformApproval:
          entry.platformApproval === true &&
          handle?.config.toolBehavior?.platformApprovals === true &&
          config?.toolBehavior?.platformApprovals === true,
        annotations: entry.annotations,
        parallelSafe:
          !!handle &&
          !!config &&
          isParallelSafeMcpTool(config, entry.toolName, entry.annotations) &&
          isParallelSafeMcpTool(
            handle.config,
            entry.toolName,
            entry.annotations,
          ),
      }
    );
  }

  hasServer(name: string): boolean {
    return this.configs.has(name);
  }

  async removeClient(name: string): Promise<void> {
    this.configs.delete(name);
    await this.disconnectClient(name);
  }

  async replaceClient(name: string, config: McpServerConfig): Promise<void> {
    return this.runWithLock(name, () => this.connectClient(name, config));
  }

  /**
   * Applies a config that differs only in its `Authorization` header (the
   * gateway's OAuth refresh). A healthy HTTP/SSE connection sends the new
   * header from its next request on and keeps its session and tools; a server
   * without one connects with the new header.
   */
  async rotateAuthorization(
    name: string,
    config: McpServerConfig,
  ): Promise<void> {
    return this.runWithLock(name, async () => {
      const handle = this.clients.get(name);
      if (!handle?.headers || !handle.healthy) {
        await this.connectClient(name, config);
        return;
      }
      this.configs.set(name, cloneConfig(config));
      handle.config = cloneConfig(config);
      handle.headers.current = { ...config.headers };
    });
  }

  /**
   * Reconnects after `failed` stopped answering. Calls that failed on the same
   * connection share one reconnect: once it replaced `failed`, the rest return.
   */
  async rebuildClient(name: string, failed: McpClientHandle): Promise<void> {
    await this.runWithLock(name, async () => {
      const config = this.configs.get(name);
      if (!config) throw new Error(`Unknown MCP server: ${name}`);
      if (this.clients.get(name) !== failed) return;
      await this.connectClient(name, config);
    });
  }

  getAllToolDefinitions(): ToolDefinition[] {
    return Array.from(this.clients.values()).flatMap((handle) =>
      handle.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: normalizeParametersSchema(tool.inputSchema),
        },
      })),
    );
  }

  getServerDeferredToolNames(): Set<string> {
    return new Set(
      Array.from(this.clients.values()).flatMap((handle) =>
        handle.tools
          .filter((tool) => tool.deferLoading)
          .map((tool) => tool.name),
      ),
    );
  }

  /**
   * Tools of `requestTools` to load only when needed: those their server
   * marks, and each unmarked tool from the one that takes its server's
   * schemas in this request past MAX_LOADED_SERVER_SCHEMA_CHARS. Sized from
   * the definitions the model receives, in the server's listing order, so a
   * request defers the same set on every worker.
   */
  getDeferLoadingToolNames(requestTools: ToolDefinition[]): string[] {
    const offered = new Map(
      requestTools.map((tool) => [tool.function.name, tool]),
    );
    return Array.from(this.clients.values()).flatMap((handle) => {
      let budget = MAX_LOADED_SERVER_SCHEMA_CHARS;
      return handle.tools
        .filter((tool) => {
          const definition = offered.get(tool.name);
          if (!definition) return false;
          if (tool.deferLoading) return true;
          budget -= JSON.stringify(definition).length;
          return budget < 0;
        })
        .map((tool) => tool.name);
    });
  }

  /**
   * Lists again the tools of every server last listed over
   * MCP_TOOLS_MAX_AGE_MS ago. A server that fails to answer keeps the tools it
   * had and is tried again after the same interval.
   */
  async relistStaleTools(): Promise<void> {
    const staleBefore = Date.now() - MCP_TOOLS_MAX_AGE_MS;
    await Promise.all(
      [...this.clients.values()]
        .filter((handle) => handle.healthy && handle.listedAt <= staleBefore)
        .map((handle) =>
          this.runWithLock(handle.serverName, () => this.relistTools(handle)),
        ),
    );
  }

  private canReplayRead(name: string): boolean {
    const tool = this.getToolBehavior(name);
    return (
      tool?.parallelSafe === true &&
      tool.annotations?.readOnlyHint === true &&
      tool.annotations.idempotentHint !== false
    );
  }

  /**
   * `boost` is the user's answer to an offer this call returned before; only
   * the approval flow passes it, never tool arguments.
   */
  async callToolDetailed(
    namespacedName: string,
    args: Record<string, unknown>,
    boost?: BoostAnswer,
  ): Promise<ToolRunResult> {
    const entry = this.toolIndex.get(namespacedName);
    if (!entry) throw new Error(`Unknown MCP tool: ${namespacedName}`);
    return this.callToolOnServer(
      entry.serverName,
      entry.toolName,
      namespacedName,
      args,
      !boost && this.canReplayRead(namespacedName) ? 'resend' : 'reconnect',
      boost,
    );
  }

  async callTool(
    namespacedName: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const result = await this.callToolDetailed(namespacedName, args);
    return result.output;
  }

  async shutdown(): Promise<void> {
    for (const name of [...this.clients.keys()]) {
      await this.disconnectClient(name);
    }
    this.configs.clear();
  }

  private async connectClient(
    name: string,
    config: McpServerConfig,
  ): Promise<void> {
    this.configs.set(name, cloneConfig(config));
    if (config.enabled === false) {
      await this.disconnectClient(name);
      return;
    }

    const existing = this.clients.get(name);
    const nextHandle = await this.buildClient(name, config);
    this.clients.set(name, nextHandle);
    this.rebuildToolIndex();
    await emitRuntimeEvent({
      event: 'mcp_server_connected',
      serverName: name,
      transport: config.transport,
      toolCount: nextHandle.tools.length,
    });
    if (existing) await this.closeHandle(existing);
  }

  private async buildClient(
    name: string,
    config: McpServerConfig,
  ): Promise<McpClientHandle> {
    const headers: LiveHeaders | undefined =
      config.transport === 'stdio'
        ? undefined
        : { current: { ...config.headers } };
    const transport = this.createTransport(name, config, headers);
    this.attachTransportHandlers(name, transport);

    if (transport instanceof StdioClientTransport && transport.stderr) {
      transport.stderr.on('data', (chunk: Buffer | string) => {
        const line = String(chunk || '').trim();
        if (line) console.error(`[mcp:${name}] ${line}`);
      });
    }

    // A view's own requests go through the gateway, which reaches remote
    // servers only (src/mcp/app-requests.ts): a stdio server is not told that
    // views are shown, so it answers in text.
    const client = new Client(MCP_CLIENT_INFO, {
      capabilities:
        config.transport !== 'stdio'
          ? {
              extensions: {
                [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_VIEW_MIME_TYPE] },
              },
            }
          : {},
    });
    try {
      await withTimeout(
        client.connect(transport),
        MCP_CONNECT_TIMEOUT_MS,
        `Connect to MCP server ${name}`,
      );
    } catch (error) {
      // A timed-out connect would otherwise keep its stdio child or stream.
      await transport.close().catch(() => undefined);
      throw error;
    }

    const handle: McpClientHandle = {
      serverName: name,
      config: cloneConfig(config),
      client,
      transport,
      headers,
      tools: [],
      listedAt: Date.now(),
      healthy: true,
    };

    try {
      handle.tools = await this.discoverTools(handle, MCP_CONNECT_TIMEOUT_MS);
    } catch (error) {
      await this.closeHandle(handle);
      throw error;
    }

    return handle;
  }

  private createTransport(
    name: string,
    config: McpServerConfig,
    headers: LiveHeaders = { current: {} },
  ) {
    switch (config.transport) {
      case 'stdio': {
        const command = toTrimmedString(config.command);
        if (!command) {
          throw new Error(`MCP server ${name} requires a command for stdio`);
        }
        return new StdioClientTransport({
          command,
          args: Array.isArray(config.args) ? [...config.args] : [],
          env: {
            ...getDefaultEnvironment(),
            ...(config.env || {}),
          },
          ...(config.cwd ? { cwd: config.cwd } : {}),
          stderr: 'pipe',
        });
      }
      case 'http': {
        const url = toTrimmedString(config.url);
        if (!url) {
          throw new Error(`MCP server ${name} requires a URL for http`);
        }
        return new StreamableHTTPClientTransport(new URL(url), {
          fetch: fetchWithHeaders(headers),
        });
      }
      case 'sse': {
        const url = toTrimmedString(config.url);
        if (!url) {
          throw new Error(`MCP server ${name} requires a URL for sse`);
        }
        return new SSEClientTransport(new URL(url), {
          fetch: fetchWithHeaders(headers),
        });
      }
      default:
        throw new Error(`Unsupported MCP transport for ${name}`);
    }
  }

  private attachTransportHandlers(
    name: string,
    transport:
      | StdioClientTransport
      | SSEClientTransport
      | StreamableHTTPClientTransport,
  ): void {
    transport.onerror = (error: unknown) => {
      if (this.closingServers.has(name)) return;
      // Transports also report errors they recover from, such as an SSE stream
      // that reconnects. A dead connection surfaces as onclose or a failed call.
      void emitRuntimeEvent({
        event: 'mcp_server_error',
        serverName: name,
        error: errorMessage(error),
      });
    };
    transport.onclose = () => {
      const current = this.clients.get(name);
      if (current?.transport !== transport) return;
      this.markUnhealthy(current, new Error('MCP transport closed'));
      void emitRuntimeEvent({
        event: 'mcp_server_disconnected',
        serverName: name,
      });
    };
  }

  private async relistTools(handle: McpClientHandle): Promise<void> {
    // A reconnect or failure while this waited for the lock replaced it.
    if (this.clients.get(handle.serverName) !== handle || !handle.healthy) {
      return;
    }
    handle.listedAt = Date.now();
    try {
      handle.tools = await this.discoverTools(handle, MCP_RELIST_TIMEOUT_MS);
    } catch (error) {
      const detail = errorMessage(error);
      console.error(
        `[mcp:${handle.serverName}] failed to relist tools: ${detail}`,
      );
      return;
    }
    this.rebuildToolIndex();
  }

  private async discoverTools(
    handle: McpClientHandle,
    timeoutMs: number,
  ): Promise<McpToolDefinition[]> {
    const serverNamespace = this.getServerNamespace(handle.serverName);
    const seenNames = new Set<string>();
    const tools: McpToolDefinition[] = [];
    let cursor: string | undefined;

    do {
      const result = (await withTimeout(
        handle.client.listTools(cursor ? { cursor } : undefined),
        timeoutMs,
        `List tools from MCP server ${handle.serverName}`,
      )) as ListToolsResult;
      tools.push(
        ...this.mapTools(
          handle.serverName,
          serverNamespace,
          result.tools,
          seenNames,
          handle.config.toolBehavior?.platformApprovals === true,
          handle.config.transport !== 'stdio',
        ),
      );
      cursor = result.nextCursor;
    } while (cursor);

    return tools;
  }

  private approvalContext:
    | { session_id: string; agent_id?: string }
    | undefined;

  setApprovalContext(
    context: { session_id: string; agent_id?: string } | undefined,
  ): void {
    this.approvalContext = context;
  }

  private appsRequested = false;

  /** Whether this turn's client draws MCP Apps (`ContainerInput.mcpApps`). */
  setAppsRequested(requested: boolean): void {
    this.appsRequested = requested;
  }

  private mapTools(
    serverName: string,
    serverNamespace: string,
    tools: SdkTool[],
    seenNames: Set<string>,
    platformApprovals = false,
    showsViews = false,
  ): McpToolDefinition[] {
    // A tool only its server's view may call is never offered to the model.
    const offered = tools.filter((tool) =>
      isMcpToolVisibleTo(readMcpToolUi(tool._meta), 'model'),
    );
    return offered.map((tool) => {
      const uiResourceUri = showsViews
        ? readMcpToolUi(tool._meta)?.resourceUri
        : undefined;
      const namespacedName = buildNamespacedToolName(
        serverNamespace,
        tool.name,
        seenNames,
      );
      const rawSchema = isRecord(tool.inputSchema) ? tool.inputSchema : {};
      const description = toTrimmedString(tool.description)
        ? `[MCP ${serverName}] ${toTrimmedString(tool.description)}`
        : `[MCP ${serverName}] Tool ${tool.name}`;
      return {
        serverName,
        originalName: tool.name,
        name: namespacedName,
        description,
        inputSchema: rawSchema,
        kind: classifyMcpTool(tool.name, tool.annotations),
        annotations: tool.annotations,
        platformApproval:
          platformApprovals &&
          tool._meta?.[CONNECTOR_APPROVAL_REQUIRED_META] === true,
        ...(tool._meta?.[DEFER_LOADING_META] === true
          ? { deferLoading: true }
          : {}),
        ...(uiResourceUri ? { uiResourceUri } : {}),
      };
    });
  }

  private async callToolOnServer(
    serverName: string,
    toolName: string,
    namespacedName: string,
    args: Record<string, unknown>,
    retry: 'resend' | 'reconnect' | 'none',
    boost?: BoostAnswer,
  ): Promise<ToolRunResult> {
    const handle = this.clients.get(serverName);
    if (!handle) {
      throw new Error(`MCP server ${serverName} is not connected`);
    }
    const originalConfig = handle.config;
    const isHybridAI = serverName === HYBRIDAI_MCP_SERVER_NAME;
    // The configured broker gets the session on every call: it audits tool
    // use per session, not only the calls it gates.
    const trustedBroker =
      isHybridAI &&
      handle.config.toolBehavior?.platformApprovals === true &&
      this.configs.get(serverName)?.toolBehavior?.platformApprovals === true;
    const sendContext =
      !!this.approvalContext &&
      (trustedBroker ||
        this.getToolBehavior(namespacedName)?.platformApproval === true);

    try {
      // Without an explicit timeout the SDK applies its own 60 s default.
      const result = (await handle.client.callTool(
        {
          name: toolName,
          arguments: args,
          ...(isHybridAI || sendContext
            ? {
                _meta: {
                  ...(sendContext
                    ? {
                        [CONNECTOR_APPROVAL_CONTEXT_META]: this.approvalContext,
                      }
                    : {}),
                  ...(isHybridAI
                    ? {
                        [BOOST_OFFERS_META]: true,
                        ...(boost ? { [BOOST_META]: boost } : {}),
                      }
                    : {}),
                },
              }
            : {}),
        },
        CallToolResultSchema,
        { timeout: MCP_TOOL_CALL_TIMEOUT_MS },
      )) as CallToolResult;
      handle.healthy = true;
      handle.lastError = undefined;
      const rendered = renderCallToolResult(result);
      await emitRuntimeEvent({
        event: 'mcp_tool_call',
        serverName,
        toolName: namespacedName,
        ok: !result.isError,
      });
      // An answered call is final: a second offer keeps its fallback text.
      const boostOffer =
        isHybridAI && !boost && !result.isError
          ? parseBoostOffer(result._meta?.[BOOST_OFFER_META])
          : null;
      const connectorApproval =
        this.getToolBehavior(namespacedName)?.platformApproval && result.isError
          ? parseConnectorApproval(result._meta?.[CONNECTOR_APPROVAL_META])
          : null;
      const errorCode = result.isError
        ? TOOL_ERROR_CODES.find(
            (code) => code === result._meta?.[ERROR_CODE_META],
          )
        : undefined;
      const uiResourceUri = this.appsRequested
        ? this.toolIndex.get(namespacedName)?.uiResourceUri
        : undefined;
      return {
        output: rendered,
        isError: result.isError === true,
        ...(errorCode ? { errorCode } : {}),
        ...(connectorApproval ? { connectorApproval } : {}),
        ...(boostOffer ? { boostOffer } : {}),
        ...(uiResourceUri && !result.isError && !boostOffer
          ? {
              mcpApp: {
                server: serverName,
                tool: toolName,
                resourceUri: uiResourceUri,
                arguments: args,
                result: {
                  content: result.content ?? [],
                  ...(result.structuredContent
                    ? { structuredContent: result.structuredContent }
                    : {}),
                  ...(result._meta ? { _meta: result._meta } : {}),
                },
              },
            }
          : {}),
      };
    } catch (error) {
      if (isAnsweredByServer(error)) throw error;
      this.markUnhealthy(handle, error);
      await emitRuntimeEvent({
        event: 'mcp_server_error',
        serverName,
        error: errorMessage(error),
      });
      if (retry === 'none') throw error;
      // Reconnect either way: a failed server has no tools until it does.
      await this.rebuildClient(serverName, handle);
      if (retry === 'reconnect') throw error;
      // Discovery or a concurrent config replacement can rebind the same name.
      const current = this.toolIndex.get(namespacedName);
      if (
        current?.serverName !== serverName ||
        current.toolName !== toolName ||
        !configsEqual(this.clients.get(serverName)?.config, originalConfig) ||
        !this.canReplayRead(namespacedName)
      )
        throw error;
      return this.callToolOnServer(
        serverName,
        toolName,
        namespacedName,
        args,
        'none',
        boost,
      );
    }
  }

  private async disconnectClient(name: string): Promise<void> {
    const handle = this.clients.get(name);
    if (!handle) return;
    this.clients.delete(name);
    this.rebuildToolIndex();
    await this.closeHandle(handle);
    await emitRuntimeEvent({
      event: 'mcp_server_disconnected',
      serverName: name,
    });
  }

  // Only the current connection's failure drops the server's tools; a late
  // failure on a replaced or orphaned connection says nothing about it.
  private markUnhealthy(handle: McpClientHandle, error: unknown): void {
    if (this.clients.get(handle.serverName) !== handle) return;
    handle.healthy = false;
    handle.lastError = errorMessage(error);
    handle.tools = [];
    this.rebuildToolIndex();
  }

  private rebuildToolIndex(): void {
    this.toolIndex.clear();
    this.refreshToolNames();
    for (const handle of this.clients.values()) {
      if (!handle.healthy) continue;
      for (const tool of handle.tools) {
        this.toolIndex.set(tool.name, {
          serverName: handle.serverName,
          toolName: tool.originalName,
          kind: tool.kind,
          annotations: tool.annotations,
          platformApproval: tool.platformApproval,
          uiResourceUri: tool.uiResourceUri,
        });
      }
    }
  }

  private getServerNamespace(serverName: string): string {
    return (
      buildMcpServerNamespaces(this.configs.keys()).get(serverName) ||
      sanitizeMcpToolSegment(serverName)
    );
  }

  private refreshToolNames(): void {
    const serverNamespaces = buildMcpServerNamespaces(this.configs.keys());

    for (const handle of this.clients.values()) {
      const serverNamespace =
        serverNamespaces.get(handle.serverName) ||
        sanitizeMcpToolSegment(handle.serverName);
      const seenNames = new Set<string>();

      for (const tool of handle.tools) {
        tool.name = buildNamespacedToolName(
          serverNamespace,
          tool.originalName,
          seenNames,
        );
      }
    }
  }

  private async closeHandle(handle: McpClientHandle): Promise<void> {
    this.closingServers.add(handle.serverName);
    try {
      await handle.client.close();
    } finally {
      this.closingServers.delete(handle.serverName);
    }
  }

  // Operations on one server run one at a time, in call order. The queue tail
  // is taken synchronously so concurrent callers cannot both wait on the same
  // predecessor, and a failed predecessor does not fail the next caller.
  private runWithLock(
    name: string,
    operation: () => Promise<void>,
  ): Promise<void> {
    const previous = this.replaceLocks.get(name) ?? Promise.resolve();
    const current = previous.then(operation);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.replaceLocks.set(name, tail);
    void tail.then(() => {
      if (this.replaceLocks.get(name) === tail) this.replaceLocks.delete(name);
    });
    return current;
  }
}
