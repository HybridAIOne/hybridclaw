import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  ApprovalReplyContext,
  PluginRuntimeToolDefinition,
} from '@hybridclaw/contracts/agent-io';
import type { ToolCallLimits } from '@hybridclaw/contracts/tool-call-limits';
import type { Logger } from 'pino';
import type {
  AgentTurnContext,
  ClassifierMiddlewareSkill,
  MiddlewareDecision,
} from '../agent/middleware.js';
import type { BrowserProviderRegistration } from '../browser/provider-factory.js';
import type { ChannelInfo } from '../channels/channel.js';
import type { ChannelTransportRegistration } from '../channels/channel-transport.js';
import type { RuntimeConfig } from '../config/runtime-config.js';
import type { GatewayChatResult } from '../gateway/gateway-types.js';
import type { EmbeddingProviderRegistration } from '../memory/embeddings.js';
import type { AuxiliaryModelCallParams } from '../providers/auxiliary.js';
import type { AIProvider } from '../providers/types.js';
import type { LocalClassifierRegistration } from '../routing/local-classifiers.js';
import type {
  ConnectorChange,
  ConnectorChangeResult,
} from '../scheduler/connector-events.js';
import type { AdminRbacAction } from '../security/admin-rbac.js';
import type { ChatMessage } from '../types/api.js';
import type { MediaContextItem } from '../types/container.js';
import type { ArtifactMetadata, ToolExecution } from '../types/execution.js';
import type { McpServerConfig } from '../types/models.js';
import type { StoredMessage } from '../types/session.js';
import type { PluginMediaHost } from './plugin-media-host.js';

export type PluginKind =
  | 'memory'
  | 'provider'
  | 'channel'
  | 'tool'
  | 'prompt-hook'
  | 'output-guard'
  | 'middleware';

export type PluginRegistrationMode = 'full' | 'discovery';
export type PluginDiscoverySource = 'home' | 'project' | 'bundled' | 'config';

export interface PluginInstallSpec {
  kind: 'npm' | 'node' | 'download';
  package?: string;
  url?: string;
}

export interface PluginPackageDependency {
  package: string;
}

export interface PluginExternalDependency {
  name: string;
  check: string;
  installHint?: string;
  installUrl?: string;
}

export interface PluginConfigUiHint {
  label?: string;
  placeholder?: string;
  help?: string;
}

export interface PluginBinaryRequirement {
  name: string;
  configKey?: string;
  installHint?: string;
  installUrl?: string;
}

export interface PluginConfigSchema {
  [key: string]: unknown;
  type?: string | string[];
  description?: string;
  default?: unknown;
  enum?: unknown[];
  properties?: Record<string, PluginConfigSchema>;
  required?: string[];
  items?: PluginConfigSchema | PluginConfigSchema[];
  additionalProperties?: boolean | PluginConfigSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
}

export interface PluginManifest {
  id: string;
  name?: string;
  version?: string;
  description?: string;
  kind?: PluginKind;
  memoryProvider?: boolean;
  author?: string;
  entrypoint?: string;
  requires?: {
    bins?: PluginBinaryRequirement[];
    env?: string[];
    node?: string;
  };
  credentials?: string[];
  install?: PluginInstallSpec[];
  pipDependencies?: PluginPackageDependency[];
  nodeDependencies?: PluginPackageDependency[];
  externalDependencies?: PluginExternalDependency[];
  configSchema?: PluginConfigSchema;
  configUiHints?: Record<string, PluginConfigUiHint>;
  cliCommands?: PluginManifestCliCommand[];
  /** Gateway slash commands (`registerCommand`) the plugin provides. */
  commands?: string[];
}

/** A top-level `hybridclaw <name>` command the plugin's manifest declares. */
export interface PluginManifestCliCommand {
  name: string;
  description: string;
}

export interface PluginCandidate {
  id: string;
  dir: string;
  entrypoint: string;
  manifestPath: string;
  manifest: PluginManifest;
  source: PluginDiscoverySource;
  enabled: boolean;
  config: Record<string, unknown>;
}

export interface PluginAvailableSummary {
  id: string;
  name?: string;
  version?: string;
  description?: string;
  source: 'bundled' | 'project';
  dir: string;
  installSource: string;
}

export interface PluginRuntime {
  readonly cwd: string;
  readonly homeDir: string;
  readonly installRoot: string;
  readonly runtimeConfigPath: string;
}

export type PluginLogger = Logger;

export type {
  PluginRuntimeToolDefinition,
  ToolSchema as PluginToolSchema,
  ToolSchemaProperty as PluginToolSchemaProperty,
} from '@hybridclaw/contracts/agent-io';

export interface PluginToolHandlerContext {
  sessionId: string;
  channelId: string;
  pluginId: string;
  logger: PluginLogger;
  /** Attachments of the turn that called the tool, as the sandbox saw them. */
  media: MediaContextItem[];
}

export interface PluginToolDefinition
  extends Omit<PluginRuntimeToolDefinition, 'emailSender'> {
  /** Resolve the exact From header that the tool will use for this session. */
  resolveEmailSender?: (sessionId: string) => string;
  handler: (
    args: Record<string, unknown>,
    context: PluginToolHandlerContext,
  ) => Promise<unknown> | unknown;
}

export interface PluginPromptBuildContext {
  sessionId: string;
  userId: string;
  agentId: string;
  channelId: string;
  workspacePath?: string;
  recentMessages: StoredMessage[];
  extraContext: string[];
}

export interface PluginMemoryBehavior {
  replacesBuiltInMemory: boolean;
}

export interface PluginPromptContextResult extends PluginMemoryBehavior {
  sections: string[];
  pluginIds: string[];
}

export interface PluginTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  modelCalls: number;
}

export type PluginAuxiliaryModelRequest = Omit<
  AuxiliaryModelCallParams,
  'task'
> & {
  task?: AuxiliaryModelCallParams['task'];
};

export interface PluginAuxiliaryModelResult {
  content: string;
}

export interface PluginAgentEndContext {
  sessionId: string;
  userId: string;
  agentId: string;
  channelId: string;
  messages: StoredMessage[];
  resultText: string;
  toolNames: string[];
  model?: string;
  durationMs?: number;
  tokenUsage?: PluginTokenUsage;
}

export interface PluginToolHookContext {
  kind: 'tool_execution';
  sessionId: string;
  channelId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface PluginAfterToolCallContext extends PluginToolHookContext {
  result: string;
  isError: boolean;
}

export interface PluginSessionResetContext {
  previousSessionId: string;
  sessionId: string;
  userId: string;
  agentId: string;
  channelId: string;
  reason:
    | 'clear'
    | 'new'
    | 'reset'
    | 'auto-reset'
    | 'switch'
    | 'workspace-reset';
}

export interface PluginCompactionContext {
  sessionId: string;
  agentId: string;
  channelId: string;
  summary: string | null;
  olderMessages: StoredMessage[];
}

export interface PluginMemoryFlushContext {
  sessionId: string;
  agentId: string;
  channelId: string;
  olderMessages: StoredMessage[];
}

export type PluginMemoryWriteAction = 'append' | 'write' | 'replace' | 'remove';

export interface PluginMemoryWriteContext {
  sessionId: string;
  agentId: string;
  channelId: string;
  action: PluginMemoryWriteAction;
  memoryFilePath: string;
  arguments: Record<string, unknown>;
  result: string;
  content?: string;
  oldText?: string;
  newText?: string;
}

export interface PluginGatewayLifecycleContext {
  startedAt: string;
}

export type PluginHookName =
  | 'session_start'
  | 'session_end'
  | 'session_reset'
  | 'before_prompt_build'
  | 'before_agent_start'
  | 'agent_end'
  | 'pre_tool_use'
  | 'post_tool_use'
  | 'before_tool_call'
  | 'after_tool_call'
  | 'before_compaction'
  | 'after_compaction'
  | 'memory_write'
  | 'memory_flush'
  | 'gateway_start'
  | 'gateway_stop';

export interface PluginHookHandlerMap {
  session_start: (context: {
    sessionId: string;
    userId: string;
    agentId: string;
    channelId: string;
    workspacePath?: string;
  }) => Promise<void> | void;
  session_end: (context: {
    sessionId: string;
    userId: string;
    agentId: string;
    channelId: string;
    workspacePath?: string;
  }) => Promise<void> | void;
  session_reset: (context: PluginSessionResetContext) => Promise<void> | void;
  before_prompt_build: (
    context: PluginPromptBuildContext,
  ) => Promise<void> | void;
  before_agent_start: (context: {
    sessionId: string;
    userId: string;
    agentId: string;
    channelId: string;
    model?: string;
  }) => Promise<void> | void;
  agent_end: (context: PluginAgentEndContext) => Promise<void> | void;
  pre_tool_use: (context: PluginToolHookContext) => Promise<void> | void;
  post_tool_use: (context: PluginAfterToolCallContext) => Promise<void> | void;
  before_tool_call: (context: PluginToolHookContext) => Promise<void> | void;
  after_tool_call: (
    context: PluginAfterToolCallContext,
  ) => Promise<void> | void;
  before_compaction: (context: PluginCompactionContext) => Promise<void> | void;
  after_compaction: (context: PluginCompactionContext) => Promise<void> | void;
  memory_write: (context: PluginMemoryWriteContext) => Promise<void> | void;
  memory_flush: (context: PluginMemoryFlushContext) => Promise<void> | void;
  gateway_start: (
    context: PluginGatewayLifecycleContext,
  ) => Promise<void> | void;
  gateway_stop: (
    context: PluginGatewayLifecycleContext,
  ) => Promise<void> | void;
}

export interface PluginPromptHook {
  id: string;
  priority?: number;
  render: (
    context: PluginPromptBuildContext,
  ) => Promise<string | null> | string | null;
}

export interface PluginOutputGuardContext {
  sessionId: string;
  userId: string;
  agentId: string;
  channelId: string;
  model?: string;
  workspacePath?: string;
  messages?: ChatMessage[];
  userContent: string;
  resultText: string;
  toolExecutions?: ToolExecution[];
  skill?: AgentTurnContext['skill'];
}

export type PluginOutputGuardDecision =
  | { action: 'allow' }
  | { action: 'warn'; reason: string }
  | { action: 'rewrite'; text: string; reason?: string }
  | { action: 'block'; reason: string };

export interface PluginOutputGuard {
  id: string;
  priority?: number;
  predicate?: (context: PluginOutputGuardContext) => Promise<boolean> | boolean;
  inspect: (
    context: PluginOutputGuardContext,
  ) =>
    | Promise<PluginOutputGuardDecision | null | undefined>
    | PluginOutputGuardDecision
    | null
    | undefined;
}

export interface PluginOutputGuardEvent {
  pluginId: string;
  guardId: string;
  action: 'allow' | 'rewrite' | 'block' | 'warn';
  reason?: string;
  before?: string;
  after?: string;
}

export interface PluginOutputGuardOutcome {
  resultText: string;
  blocked: boolean;
  events: PluginOutputGuardEvent[];
}

export type PluginAgentTurnContext = AgentTurnContext & {
  userId: string;
};

export type PluginMiddlewareDecision = MiddlewareDecision;

export interface PluginMiddlewareSkill
  extends ClassifierMiddlewareSkill<PluginAgentTurnContext> {}

export interface MemoryLayerPlugin {
  id: string;
  priority: number;
  replacesBuiltInMemory?: boolean;
  getContextForPrompt?: (params: {
    sessionId: string;
    userId: string;
    agentId: string;
    workspacePath?: string;
    recentMessages: StoredMessage[];
  }) => Promise<string | null>;
  onTurnComplete?: (params: {
    sessionId: string;
    userId: string;
    agentId: string;
    workspacePath?: string;
    messages: StoredMessage[];
  }) => Promise<void>;
  onSessionReset?: (params: {
    sessionId: string;
    userId: string;
  }) => Promise<void>;
  query?: (params: { userId: string; query: string }) => Promise<string>;
  start?: () => Promise<void>;
  stop?: () => Promise<void>;
}

export interface PluginCommandDefinition {
  name: string;
  description?: string;
  /**
   * Restricts the command to local operators (TUI, CLI, or local web session)
   * holding this admin action; channel users are refused before the handler
   * runs. Use it for commands with side effects outside the chat, such as
   * placing a phone call.
   */
  adminAction?: AdminRbacAction;
  handler: (
    args: string[],
    context: {
      sessionId: string;
      channelId: string;
      userId?: string | null;
      username?: string | null;
      guildId?: string | null;
      workspacePath?: string;
    },
  ) => Promise<unknown> | unknown;
}

/**
 * Runs a `cliCommands` entry of the manifest; built-in commands take
 * precedence. The manifest carries the description shown in `hybridclaw help`.
 */
export interface PluginCliCommandDefinition {
  name: string;
  run: (args: string[]) => Promise<void> | void;
}

export interface PluginAdminRouteContext {
  /** Stable gateway operator digest for audit. Shared local sessions share an ID. */
  actorSha256?: string | null;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  /** Selected claims of the hosted session that passed this route's RBAC gate. */
  hostedSession?: Readonly<{
    subject: string;
    tenantId: string | null;
    individual: boolean;
    mfa: boolean;
    explicitAction: boolean;
  }>;
  /** Decoded `:name` path segments. */
  params: Readonly<Record<string, string>>;
}

/**
 * An authenticated route under `/api/admin/<pluginId>`. The gateway checks
 * `rbacAction` before the handler runs; throw `WebhookHttpError` for a status.
 */
export interface PluginAdminRouteDefinition {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  rbacAction: AdminRbacAction;
  handler: (context: PluginAdminRouteContext) => Promise<void> | void;
}

export interface PluginService {
  id: string;
  start?: () => Promise<void>;
  stop?: () => Promise<void>;
}

export interface PluginInboundProactiveMessage {
  text: string;
  artifacts?: ArtifactMetadata[];
}

export interface PluginDispatchInboundMessageRequest
  extends ApprovalReplyContext,
    ToolCallLimits {
  sessionId: string;
  sessionMode?: 'new' | 'resume';
  guildId: string | null;
  channelId: string;
  userId: string;
  username: string | null;
  content: string;
  media?: MediaContextItem[];
  agentId?: string | null;
  chatbotId?: string | null;
  model?: string | null;
  enableRag?: boolean;
  /** Narrows the turn's tools; intersected with the agent's own tool list. */
  allowedTools?: string[];
  /** Trusted operator text for the system prompt, never caller content. */
  instructions?: string;
  onProactiveMessage?: (
    message: PluginInboundProactiveMessage,
  ) => void | Promise<void>;
  onToolProgress?: (event: {
    sessionId: string;
    toolName: string;
    phase: 'start' | 'finish';
    preview?: string;
    durationMs?: number;
  }) => void;
  /**
   * Streams reply text as the model produces it. With a streaming dispatch,
   * deltas and the returned `result` arrive without the gateway's internal
   * silent-reply token, so a transport can speak or send them verbatim.
   */
  onTextDelta?: (delta: string) => void;
  abortSignal?: AbortSignal;
}

export interface PluginInboundWebhookContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  pluginId: string;
  webhookName: string;
  method: 'GET' | 'POST';
  path: string;
  logger: PluginLogger;
}

export interface PluginInboundWebhookDefinition {
  name: string;
  description?: string;
  method?: 'GET' | 'POST';
  handler: (context: PluginInboundWebhookContext) => Promise<void> | void;
}

/** Structural view of a `ws` socket, so plugins never import `ws` directly. */
export interface PluginWebsocket {
  on(
    event: 'message',
    listener: (data: unknown, isBinary: boolean) => void,
  ): void;
  on(event: 'close', listener: (code: number, reason: unknown) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  send(data: string | Buffer, cb?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  readyState: number;
}

export interface PluginWebsocketWebhookContext {
  req: IncomingMessage;
  url: URL;
  pluginId: string;
  webhookName: string;
  path: string;
  logger: PluginLogger;
  /**
   * Completes the upgrade and hands back the socket. Call at most once; a
   * handler that neither accepts nor rejects fails the upgrade.
   */
  accept: () => Promise<PluginWebsocket>;
  /** Refuses the upgrade with an HTTP status before any socket exists. */
  reject: (statusCode: number, message: string) => void;
}

/**
 * Websocket upgrades on the plugin webhook path. Like HTTP plugin webhooks,
 * upgrades are NOT authenticated by the gateway — the handler must validate
 * the peer (signed token, allow-list) before calling `accept()`.
 */
export interface PluginWebsocketWebhookDefinition {
  name: string;
  description?: string;
  handler: (context: PluginWebsocketWebhookContext) => Promise<void> | void;
}

export interface PluginRealtimeVoiceCallerInfo {
  from: string;
  to: string;
  callerName?: string;
}

export interface PluginRealtimeVoiceSessionIdentity {
  sessionId: string;
  channelId: string;
  userId: string;
  username: string | null;
}

/**
 * A realtime speech-to-speech voice session backed by the core realtime
 * engine (`speech.realtime.*` plus the phone-only `voice.prompt.*`
 * greeting and instructions, and the realtime credentials). Transport audio is
 * 8 kHz mono in `audioEncoding` (16-bit LE PCM unless set to G.711 `mulaw`,
 * both directions); model audio is delivered as 20 ms frames as
 * soon as the model produces them, with a bounded amount in flight, and
 * `clearAudio` is invoked on barge-in so the transport can drop what the far
 * end has already buffered.
 */
export interface PluginRealtimeVoiceSessionOptions {
  caller: PluginRealtimeVoiceCallerInfo;
  session: PluginRealtimeVoiceSessionIdentity;
  /** Defaults to `pcm16`; an unknown encoding throws. */
  audioEncoding?: 'pcm16' | 'mulaw';
  sendAudio: (frame: Buffer) => void;
  /** Drop model audio the far end has buffered but not yet played. */
  clearAudio?: () => void;
  onStateChange?: (state: 'listening' | 'speaking' | 'thinking') => void;
  onError?: (message: string) => void;
  onClosed?: () => void;
}

export interface PluginRealtimeVoiceSession {
  /** 8 kHz mono caller audio in the session's `audioEncoding`. */
  handleCallerAudio(frame: Buffer): void;
  handleDtmf(digit: string): void;
  close(): void;
  readonly isOpen: boolean;
}

/**
 * An alert for the phones of whoever opened `sessionId` in web chat. Phones
 * register the kinds they handle with `/push register`; others are skipped.
 * The gateway does not deduplicate plugin alerts.
 */
export interface PluginPhoneNotification {
  sessionId: string;
  /** Routing key the app understands, e.g. `proactive`. */
  kind: string;
  /** Shown on the lock screen, like `body`. */
  title: string;
  body?: string;
  /** App icon count; omit to leave it unchanged. */
  badge?: number;
  /** Flat keys delivered next to `aps`; `aps` and `kind` are reserved. */
  data?: Record<string, string | number | boolean>;
}

export interface PluginPhoneNotificationResult {
  /** Registered phones that accept this kind. */
  devices: number;
  /** Phones the alert was handed to APNs for. */
  sent: number;
}

export interface HybridClawPluginApi {
  readonly pluginId: string;
  readonly pluginDir: string;
  readonly registrationMode: PluginRegistrationMode;
  readonly config: Readonly<RuntimeConfig>;
  /** Current routing policy; unlike config, refreshed on every call. */
  getRoutingConfig(): Readonly<RuntimeConfig['routing']>;
  /**
   * Current phone-channel settings (`voice.*`); unlike config, refreshed on
   * every call so console edits apply to the next call without a reload.
   */
  getVoiceConfig(): Readonly<RuntimeConfig['voice']>;
  /**
   * The agent that answers unaddressed inbound traffic, resolved like core
   * (`agents.defaultAgentId`, else `main`) from current config, not the
   * registration-time `config` snapshot.
   */
  getDefaultAgentId(): string;
  /**
   * The gateway's publicly reachable HTTP(S) origin for inbound webhooks:
   * `ops.gatewayBaseUrl` when it is not a loopback or private address, else
   * `deployment.public_url` in cloud mode; null when neither is public.
   */
  getPublicBaseUrl(): string | null;
  readonly pluginConfig: Readonly<Record<string, unknown>>;
  readonly logger: PluginLogger;
  readonly runtime: PluginRuntime;
  /** Session-scoped media reads, remote fetches, and model credentials. */
  readonly media: PluginMediaHost;
  registerMemoryLayer(layer: MemoryLayerPlugin): void;
  /** Supplies a `memory.embedding.provider` id other than the built-in `hashed`. */
  registerEmbeddingProvider(provider: EmbeddingProviderRegistration): void;
  registerLocalClassifier(registration: LocalClassifierRegistration): void;
  /** Supplies a `browser.provider` kind other than the built-in `local`. */
  registerBrowserProvider(registration: BrowserProviderRegistration): void;
  registerProvider(provider: AIProvider): void;
  registerChannel(channel: ChannelInfo): void;
  registerChannelTransport(transport: ChannelTransportRegistration): void;
  registerTool(tool: PluginToolDefinition): void;
  registerPromptHook(hook: PluginPromptHook): void;
  registerMiddleware(middleware: PluginMiddlewareSkill): void;
  registerOutputGuard(guard: PluginOutputGuard): void;
  registerCommand(cmd: PluginCommandDefinition): void;
  registerService(svc: PluginService): void;
  registerInboundWebhook(webhook: PluginInboundWebhookDefinition): void;
  registerWebsocketWebhook(webhook: PluginWebsocketWebhookDefinition): void;
  registerAdminRoute(route: PluginAdminRouteDefinition): void;
  registerCliCommand(command: PluginCliCommandDefinition): void;
  dispatchInboundMessage(
    request: PluginDispatchInboundMessageRequest,
  ): Promise<GatewayChatResult>;
  /** Whether realtime voice credentials are configured for this gateway. */
  isRealtimeVoiceAvailable(): boolean;
  /** Agent reply text rewritten for a TTS engine: no markdown, links, or line structure. */
  formatTextForSpeech(text: string): string;
  /**
   * Opens a realtime speech-to-speech session for a live call this plugin
   * transports. Throws when realtime voice is not configured. Consulted
   * agent turns run through `dispatchInboundMessage` semantics (approvals,
   * audit, session history) and spoken turns persist as voice transcripts.
   */
  createRealtimeVoiceSession(
    options: PluginRealtimeVoiceSessionOptions,
  ): PluginRealtimeVoiceSession;
  /**
   * Stops the session's agent worker once its running and queued turns
   * finish, without aborting them; call it when a conversation is over (a
   * call hung up). Resolves true when a worker was stopped; a session
   * without one is a no-op.
   */
  releaseSessionWorker(sessionId: string): Promise<boolean>;
  on<K extends PluginHookName>(
    event: K,
    handler: PluginHookHandlerMap[K],
    opts?: { priority?: number },
  ): void;
  resolvePath(relative: string): string;
  getCredential(key: string): string | undefined;
  getMcpServerConfig(name: string): Readonly<McpServerConfig> | null;
  /**
   * A request without `provider` whose `model` has a `provider/` prefix is
   * pinned to that provider, so a failure throws instead of falling back to
   * another provider. A bare model id or no model keeps automatic fallback.
   */
  callAuxiliaryModel(
    request: PluginAuxiliaryModelRequest,
  ): Promise<PluginAuxiliaryModelResult>;
  writeConfigValue(key: string, rawValue: string): Promise<void>;
  unsetConfigValue(key: string): Promise<void>;
  resolveSessionAgentId(sessionId: string): string;
  getSessionInfo(sessionId: string): {
    sessionId: string;
    agentId: string;
    userId: string | null;
    workspacePath: string;
    workspaceRoot: string;
  };
  getSessionMessages(sessionId: string, limit?: number): StoredMessage[];
  /** Trusted plugins may wake an existing owned proactive policy; event content is never executed. */
  queueConnectorChange(change: ConnectorChange): ConnectorChangeResult;
  queueConnectorSourceChange(
    change: Omit<ConnectorChange, 'taskId'>,
  ): ConnectorChangeResult[];
  notifyPhones(
    notification: PluginPhoneNotification,
  ): Promise<PluginPhoneNotificationResult>;
  /**
   * Posts `text` as the agent's message in its main chat (the apps' thread)
   * and rings its phones like a reminder. `source` names the message for
   * the apps, prefixed with the plugin id. False when the agent has no main
   * chat.
   */
  postToMainChat(agentId: string, text: string, source: string): boolean;
}

export interface HybridClawPluginDefinition {
  id: string;
  name?: string;
  version?: string;
  kind?: PluginKind;
  configSchema?: PluginConfigSchema;
  register: (api: HybridClawPluginApi) => void;
}

export interface LoadedPlugin {
  id: string;
  manifest: PluginManifest;
  candidate: PluginCandidate;
  enabled: boolean;
  status: 'loaded' | 'failed';
  error?: string;
  toolsRegistered: string[];
  hooksRegistered: string[];
  definition?: HybridClawPluginDefinition;
  api?: HybridClawPluginApi;
}

export interface PluginSummary {
  id: string;
  name?: string;
  version?: string;
  description?: string;
  source: PluginDiscoverySource;
  enabled: boolean;
  error?: string;
  commands: string[];
  tools: string[];
  hooks: string[];
}
