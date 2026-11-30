/**
 * Plugin capabilities preserve immutable registration snapshots. Routing and
 * phone-channel (`voice.*`) settings are read explicitly from live
 * configuration so saved edits apply on the next turn or call; plugins never
 * receive a mutable reference to gateway configuration.
 */
import path from 'node:path';
import { isAppDataChat } from '@hybridclaw/shared/app-data-chat';
import { stripSilentToken } from '../agent/silent-reply.js';
import { createSilentReplyStreamFilter } from '../agent/silent-reply-stream.js';
import {
  type BrowserProviderRegistration,
  registerBrowserProvider,
} from '../browser/provider-factory.js';
import type { ChannelInfo } from '../channels/channel.js';
import type { ChannelTransportRegistration } from '../channels/channel-transport.js';
import {
  type RuntimeConfig,
  resolveDefaultAgentId,
  runtimeConfigPath,
} from '../config/runtime-config.js';
import { resolvePublicGatewayBaseUrl } from '../gateway/gateway-url-utils.js';
import { notifySessionPhones } from '../gateway/mobile-push.js';
import { releaseSessionWorker } from '../gateway/session-worker-release.js';
import { notifyWebSession } from '../gateway/web-notifications.js';
import { deliverWebScheduledMessage } from '../gateway/web-scheduled-delivery.js';
import { resolveInstallRoot } from '../infra/install-root.js';
import { agentWorkspaceDir } from '../infra/ipc.js';
import { logger } from '../logger.js';
import { getAgentMainSession } from '../memory/agent-main-session.js';
import { withMemoryDatabase } from '../memory/database.js';
import { getRecentMessages, getSessionById } from '../memory/db.js';
import type { EmbeddingProviderRegistration } from '../memory/embeddings.js';
import { memoryService } from '../memory/memory-service.js';
import { queryOne } from '../memory/sqlite.js';
import { callAuxiliaryModel } from '../providers/auxiliary.js';
import { inferProviderFromModelPrefix } from '../providers/provider-ids.js';
import type { AIProvider } from '../providers/types.js';
import { registerLocalClassifier } from '../routing/local-classifiers.js';
import {
  queueConnectorChange,
  queueConnectorSourceChange,
} from '../scheduler/connector-events.js';
import { readStoredRuntimeSecret } from '../security/runtime-secrets.js';
import { parseSessionKey } from '../session/session-key.js';
import type { McpServerConfig } from '../types/models.js';
import { formatTextForVoice } from '../voice/text.js';
import {
  unsetPluginConfigValue,
  writePluginConfigValue,
} from './plugin-config.js';
import type { PluginManager } from './plugin-manager.js';
import { createPluginMediaHost } from './plugin-media-host.js';
import {
  createPluginRealtimeVoiceSession,
  isPluginRealtimeVoiceAvailable,
} from './plugin-realtime-voice.js';
import type {
  HybridClawPluginApi,
  MemoryLayerPlugin,
  PluginAdminRouteDefinition,
  PluginAuxiliaryModelRequest,
  PluginCliCommandDefinition,
  PluginCommandDefinition,
  PluginDispatchInboundMessageRequest,
  PluginHookHandlerMap,
  PluginHookName,
  PluginInboundWebhookDefinition,
  PluginLogger,
  PluginManifestCliCommand,
  PluginMiddlewareSkill,
  PluginOutputGuard,
  PluginPhoneNotification,
  PluginPromptHook,
  PluginRealtimeVoiceSession,
  PluginRealtimeVoiceSessionOptions,
  PluginRegistrationMode,
  PluginRuntime,
  PluginService,
  PluginToolDefinition,
  PluginWebsocketWebhookDefinition,
} from './plugin-types.js';

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value == null || typeof value !== 'object') return value;
  const objectValue = value as Record<PropertyKey, unknown>;
  if (seen.has(objectValue)) return value;
  seen.add(objectValue);
  for (const key of Reflect.ownKeys(objectValue)) {
    deepFreeze(objectValue[key], seen);
  }
  return Object.freeze(value);
}

function deepFreezeClone<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

export function createPluginApi(params: {
  manager: PluginManager;
  pluginId: string;
  pluginDir: string;
  registrationMode: PluginRegistrationMode;
  config: RuntimeConfig;
  pluginConfig: Record<string, unknown>;
  declaredEnv: readonly string[];
  declaredCredentials?: readonly string[];
  declaredCliCommands?: readonly PluginManifestCliCommand[];
  /** Undefined when the manifest has no `commands`: registration is unchecked. */
  declaredCommands?: readonly string[];
  homeDir: string;
  cwd: string;
}): HybridClawPluginApi {
  const pluginLogger = logger.child({
    pluginId: params.pluginId,
  }) as PluginLogger;
  const declaredEnv = new Set(
    params.declaredEnv
      .map((key) => (typeof key === 'string' ? key.trim() : ''))
      .filter((key) => key.length > 0),
  );
  const declaredCredentials = new Set(
    (params.declaredCredentials || [])
      .map((key) => (typeof key === 'string' ? key.trim() : ''))
      .filter((key) => key.length > 0),
  );
  const config = deepFreezeClone(params.config);
  const pluginConfig = deepFreezeClone(params.pluginConfig);
  const defaultAgentId =
    String(params.config.agents?.defaultAgentId || 'main').trim() || 'main';
  const resolvePluginSessionAgentId = (sessionId: string): string => {
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) return defaultAgentId;

    let sessionAgentId = '';
    try {
      sessionAgentId = String(
        getSessionById(normalizedSessionId)?.agent_id || '',
      ).trim();
    } catch {
      sessionAgentId = '';
    }
    if (sessionAgentId) return sessionAgentId;

    const parsed = parseSessionKey(normalizedSessionId);
    if (parsed?.agentId) return parsed.agentId;

    return defaultAgentId;
  };
  const runtime: PluginRuntime = Object.freeze({
    cwd: params.cwd,
    homeDir: params.homeDir,
    installRoot: resolveInstallRoot(),
    runtimeConfigPath: runtimeConfigPath(),
  });

  return Object.freeze({
    pluginId: params.pluginId,
    pluginDir: params.pluginDir,
    registrationMode: params.registrationMode,
    config,
    pluginConfig,
    getRoutingConfig() {
      return deepFreezeClone(params.manager.getRoutingConfig());
    },
    getVoiceConfig() {
      return deepFreezeClone(params.manager.getConfig().voice);
    },
    getDefaultAgentId() {
      return resolveDefaultAgentId(params.manager.getConfig());
    },
    getPublicBaseUrl() {
      return resolvePublicGatewayBaseUrl(params.manager.getConfig());
    },
    logger: pluginLogger,
    runtime,
    media: createPluginMediaHost({
      resolveAgentId: resolvePluginSessionAgentId,
      resolveWorkspaceRoot: (sessionId) =>
        params.manager.getSessionWorkspaceRoot(sessionId) ||
        agentWorkspaceDir(resolvePluginSessionAgentId(sessionId)),
    }),
    registerMemoryLayer(layer: MemoryLayerPlugin): void {
      params.manager.registerMemoryLayer(params.pluginId, layer);
    },
    registerEmbeddingProvider(provider: EmbeddingProviderRegistration): void {
      params.manager.registerEmbeddingProvider(params.pluginId, provider);
    },
    registerLocalClassifier,
    registerBrowserProvider(registration: BrowserProviderRegistration): void {
      registerBrowserProvider(
        registration,
        JSON.stringify([
          params.pluginId,
          params.pluginDir,
          params.pluginConfig,
        ]),
      );
    },
    registerProvider(provider: AIProvider): void {
      params.manager.registerProvider(params.pluginId, provider);
    },
    registerChannel(channel: ChannelInfo): void {
      params.manager.registerChannel(params.pluginId, channel);
    },
    registerChannelTransport(transport: ChannelTransportRegistration): void {
      params.manager.registerChannelTransport(params.pluginId, transport);
    },
    registerTool(tool: PluginToolDefinition): void {
      params.manager.registerTool(params.pluginId, tool);
    },
    registerPromptHook(hook: PluginPromptHook): void {
      params.manager.registerPromptHook(params.pluginId, hook);
    },
    registerMiddleware(middleware: PluginMiddlewareSkill): void {
      params.manager.registerMiddleware(params.pluginId, middleware);
    },
    registerOutputGuard(guard: PluginOutputGuard): void {
      params.manager.registerOutputGuard(params.pluginId, guard);
    },
    registerCommand(cmd: PluginCommandDefinition): void {
      if (
        params.declaredCommands &&
        !params.declaredCommands.includes(cmd.name)
      ) {
        throw new Error(
          `Plugin "${params.pluginId}" command "${cmd.name}" is not declared in the manifest's \`commands\`.`,
        );
      }
      params.manager.registerCommand(params.pluginId, cmd);
    },
    registerService(svc: PluginService): void {
      params.manager.registerService(params.pluginId, svc);
    },
    registerInboundWebhook(webhook: PluginInboundWebhookDefinition): void {
      params.manager.registerInboundWebhook(params.pluginId, webhook);
    },
    registerWebsocketWebhook(webhook: PluginWebsocketWebhookDefinition): void {
      params.manager.registerWebsocketWebhook(params.pluginId, webhook);
    },
    registerAdminRoute(route: PluginAdminRouteDefinition): void {
      params.manager.adminRoutes.register(params.pluginId, route);
    },
    registerCliCommand(command: PluginCliCommandDefinition): void {
      params.manager.cliCommands.register(
        params.pluginId,
        command,
        params.declaredCliCommands || [],
      );
    },
    async dispatchInboundMessage(
      request: PluginDispatchInboundMessageRequest,
    ): Promise<import('../gateway/gateway-types.js').GatewayChatResult> {
      const onTextDelta = request.onTextDelta;
      if (!onTextDelta) {
        return params.manager.dispatchInboundMessage(params.pluginId, request);
      }
      const silentFilter = createSilentReplyStreamFilter();
      const result = await params.manager.dispatchInboundMessage(
        params.pluginId,
        {
          ...request,
          onTextDelta: (delta) => {
            const visible = silentFilter.push(delta);
            if (visible) onTextDelta(visible);
          },
        },
      );
      const tail = silentFilter.flush();
      if (tail) onTextDelta(tail);
      return typeof result.result === 'string'
        ? { ...result, result: stripSilentToken(result.result) }
        : result;
    },
    isRealtimeVoiceAvailable(): boolean {
      return isPluginRealtimeVoiceAvailable();
    },
    formatTextForSpeech(text: string): string {
      return formatTextForVoice(text);
    },
    createRealtimeVoiceSession(
      options: PluginRealtimeVoiceSessionOptions,
    ): PluginRealtimeVoiceSession {
      return createPluginRealtimeVoiceSession(options, {
        pluginId: params.pluginId,
        agentId: resolvePluginSessionAgentId(options.session.sessionId),
        dispatch: (request) =>
          params.manager.dispatchInboundMessage(params.pluginId, request),
      });
    },
    releaseSessionWorker,
    on<K extends PluginHookName>(
      event: K,
      handler: PluginHookHandlerMap[K],
      opts?: { priority?: number },
    ): void {
      params.manager.registerHook(params.pluginId, event, handler, opts);
    },
    resolvePath(relative: string): string {
      return path.resolve(params.pluginDir, relative);
    },
    getCredential(key: string): string | undefined {
      const normalized = String(key || '').trim();
      if (!normalized) return undefined;
      if (
        !declaredEnv.has(normalized) &&
        !declaredCredentials.has(normalized)
      ) {
        return undefined;
      }
      // Declared credentials follow core's runtime-secret rule: the encrypted
      // store wins over the process environment, so a rotated `/secret set`
      // value is not shadowed by a stale env var.
      const stored = readStoredRuntimeSecret(normalized)?.trim();
      if (stored && declaredCredentials.has(normalized)) return stored;
      const value = process.env[normalized]?.trim();
      return value || stored || undefined;
    },
    getMcpServerConfig(name: string): Readonly<McpServerConfig> | null {
      return params.manager.getMcpServerConfig(name);
    },
    callAuxiliaryModel(request: PluginAuxiliaryModelRequest) {
      return callAuxiliaryModel({
        ...request,
        provider:
          request.provider ?? inferProviderFromModelPrefix(request.model ?? ''),
        task: request.task || 'skills_hub',
      });
    },
    async writeConfigValue(key: string, rawValue: string): Promise<void> {
      await writePluginConfigValue(params.pluginId, key, rawValue, {
        homeDir: params.homeDir,
        cwd: params.cwd,
      });
    },
    async unsetConfigValue(key: string): Promise<void> {
      await unsetPluginConfigValue(params.pluginId, key, {
        homeDir: params.homeDir,
        cwd: params.cwd,
      });
    },
    resolveSessionAgentId(sessionId: string): string {
      return resolvePluginSessionAgentId(sessionId);
    },
    getSessionInfo(sessionId: string): {
      sessionId: string;
      agentId: string;
      userId: string | null;
      workspacePath: string;
      workspaceRoot: string;
    } {
      const normalizedSessionId = String(sessionId || '').trim();
      const agentId = resolvePluginSessionAgentId(normalizedSessionId);
      const workspacePath = agentWorkspaceDir(agentId);
      return {
        sessionId: normalizedSessionId,
        agentId,
        userId: params.manager.getSessionUserId(normalizedSessionId),
        workspacePath,
        workspaceRoot:
          params.manager.getSessionWorkspaceRoot(normalizedSessionId) ||
          workspacePath,
      };
    },
    getSessionMessages(sessionId: string, limit?: number) {
      const normalizedSessionId = String(sessionId || '').trim();
      if (!normalizedSessionId) return [];
      try {
        return deepFreezeClone(getRecentMessages(normalizedSessionId, limit));
      } catch {
        return [];
      }
    },
    queueConnectorChange,
    queueConnectorSourceChange,
    notifyPhones(notification: PluginPhoneNotification) {
      const { sessionId, ...message } = notification;
      return notifySessionPhones(String(sessionId || '').trim(), message);
    },
    postToMainChat(agentId: string, text: string, source: string): boolean {
      const main = getAgentMainSession(agentId);
      if (!main) return false;
      deliverWebScheduledMessage(main.id, text, `${params.pluginId}:${source}`);
      return true;
    },
    postToWebChat(sessionId: string, text: string, source: string): boolean {
      const session = getSessionById(sessionId);
      if (
        session?.id !== sessionId ||
        session.channel_id !== 'web' ||
        session.is_current !== 1 ||
        isAppDataChat(session.session_key)
      ) {
        return false;
      }
      const messageSource = `${params.pluginId}:${source}`;
      const messageId = withMemoryDatabase((db) =>
        db.transaction(() => {
          const existing = queryOne<{ id: number }>(
            db,
            "SELECT id FROM messages WHERE session_id = ? AND source = ? AND role = 'assistant' LIMIT 1",
            session.id,
            messageSource,
          );
          return (
            existing?.id ??
            memoryService.storeMessage({
              sessionId: session.id,
              userId: params.pluginId,
              username: null,
              role: 'assistant',
              content: text,
              agentId: session.agent_id,
              source: messageSource,
            })
          );
        })(),
      );
      notifyWebSession(session.id, 'reminder', String(messageId), undefined, {
        phone: false,
        webPush: false,
      });
      return true;
    },
  });
}
