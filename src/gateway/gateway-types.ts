/**
 * Gateway turn contracts keep approval interpretations separate from execution.
 * Transports render these results; they do not grant consent from reply prose.
 * Authorization and pending-state ownership remain in the approval runtimes.
 */

import type { JsonWebKey } from 'node:crypto';
import type {
  ApprovalReplyContext,
  ApprovalReplyInterpretation,
  ExecutionDeadline,
} from '@hybridclaw/contracts/agent-io';
import type { GatewayConsoleAuth } from '@hybridclaw/contracts/gateway-console-auth';
import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';
import type { ToolCallLimits } from '@hybridclaw/contracts/tool-call-limits';
import type { MessageEmailDraft } from '@hybridclaw/shared/email-draft';
import type { McpAppViewContext } from '@hybridclaw/shared/mcp-apps';
import type { BaseMessageOptions } from 'discord.js';
import type { A2AEnvelope } from '../a2a/envelope.js';
import type { A2AIncomingPairingRequest } from '../a2a/pairing.js';
import type { A2ATrustedPublicKeyPeer } from '../a2a/trust-ledger.js';
import type {
  PromptClient,
  PromptMode,
  PromptPartName,
} from '../agent/prompt-hooks.js';
import type {
  AgentBudgetCurrency,
  AgentBudgetUnit,
  AgentProxyConversationScope,
} from '../agents/agent-types.js';
import type {
  AgentTeamStructureDiff,
  AgentTeamStructureSnapshot,
} from '../agents/team-structure.js';
import type {
  ChannelKind,
  ChannelTargetKind,
  SkillConfigChannelKind,
} from '../channels/channel.js';
import type { PluginChannelKind } from '../channels/channel-plugin-catalog.js';
import type { DiscordWebhookSendResult } from '../channels/discord-webhook/delivery.js';
import type { PluginChannelGatewayStatus } from '../channels/plugin-channel/status.js';
import type { SlackWebhookSendResult } from '../channels/slack-webhook/delivery.js';
import type {
  MSTeamsReplyStyle,
  RuntimeAuxiliaryProviderSelection,
  RuntimeConfig,
  RuntimeDeploymentMode,
  RuntimeDeploymentTunnelProvider,
  RuntimeDiscordChannelConfig,
  RuntimeMSTeamsChannelConfig,
  RuntimeSchedulerJob,
} from '../config/runtime-config.js';
import type {
  McpOAuthConnectionState,
  McpOAuthStartResult,
  McpOAuthStatus,
} from '../mcp/mcp-oauth.js';
import type { ModelStatus } from '../providers/model-status.js';
import type { LocalBackendType } from '../providers/provider-ids.js';
import type { ScopeErrorCode } from '../scopes/scope-session.js';
import type { AgentScoreboardEntry } from '../skills/adaptive-skills-types.js';
import type {
  SkillInstallSpec,
  SkillManifestConfigVariable,
  SkillManifestDeclaredCredential,
} from '../skills/skills.js';
import type { SkillGuardFinding } from '../skills/skills-guard.js';
import type { TunnelState } from '../tunnel/tunnel-provider.js';
import type {
  AddressEnvelope,
  AgentErrorCode,
  MediaContextItem,
  OutputPresentationMetadata,
} from '../types/container.js';
import type {
  ArtifactMetadata,
  BrowserFrame,
  PendingApproval,
  SlideSamples,
  ToolExecution,
  ToolProgressEvent,
} from '../types/execution.js';
import type { MemoryAccess, MemoryCitation } from '../types/memory.js';
import type { McpServerConfig } from '../types/models.js';
import type { RoutingTrace } from '../types/routing-trace.js';
import type { TokenUsageStats } from '../types/usage.js';
import type { TaskCost, TaskCostEstimate } from '../usage/task-cost.js';
import type { GatewayApprovalAnswer } from './approval-answer.js';
import type { DelegationStatusSnapshot } from './delegation-plan.js';
import type { GatewayModelProviderKey } from './model-provider-keys.js';
import type { PendingApprovalClaim } from './pending-approvals.js';
import type { TurnReceipt } from './turn-receipt.js';

export type GatewayMessageComponents = NonNullable<
  BaseMessageOptions['components']
>;

export interface GatewayModelCatalogEntry {
  value: string;
  label: string;
  isFree: boolean;
  recommended?: boolean;
  legacy?: boolean;
}

export interface GatewaySessionSwitcherEntry {
  sessionId: string;
  label: string;
  isCurrent: boolean;
}

export interface GatewayCommandResult {
  /** Command accepted an inline prompt for the normal chat execution path. */
  continueWithMessage?: boolean;
  /**
   * A chat slash command that continues into an ordinary agent turn: the turn
   * stores `content` as the user's message and adds `instructions`, the
   * command's own text, to the prompt as operator instructions.
   */
  continueWith?: { content: string; instructions: string };
  kind: 'plain' | 'info' | 'error';
  title?: string;
  text: string;
  sessionId?: string;
  sessionKey?: string;
  mainSessionKey?: string;
  components?: GatewayMessageComponents;
  modelCatalog?: GatewayModelCatalogEntry[];
  sessionSwitcher?: GatewaySessionSwitcherEntry[];
}

export interface GatewayAssistantPresentation {
  agentId: string;
  displayName: string;
  imageUrl?: string;
}

export type GatewayChatResultMessageRole = 'assistant' | 'approval' | 'command';
export type GatewayAddressEnvelope = AddressEnvelope;

export interface GatewayA2ADeliveryDescriptor {
  messageId: string;
  threadId: string;
  recipientAgentId: string;
  status: 'pending' | 'delivered' | 'failed';
}

export interface GatewayChatResult {
  approvalReply?: ApprovalReplyInterpretation;
  status: 'success' | 'error';
  result: string | null;
  toolsUsed: string[];
  outputPresentation?: OutputPresentationMetadata;
  /**
   * UI presentation role for the result message. This is separate from persisted
   * history roles and avoids inferring rendering from command/approval metadata.
   */
  messageRole?: GatewayChatResultMessageRole;
  pluginsUsed?: string[];
  skillUsed?: string;
  agentId?: string;
  addressEnvelope?: GatewayAddressEnvelope;
  a2aDelivery?: GatewayA2ADeliveryDescriptor;
  delegation?: {
    id: string;
    status: 'queued';
  };
  assistantPresentation?: GatewayAssistantPresentation;
  routingTrace?: RoutingTrace;
  model?: string;
  provider?: string;
  memoryAccess?: MemoryAccess;
  memoryCitations?: MemoryCitation[];
  components?: GatewayMessageComponents;
  sessionId?: string;
  sessionKey?: string;
  mainSessionKey?: string;
  artifacts?: Array<{
    path: string;
    filename: string;
    mimeType: string;
  }>;
  /** Apps captured into the gallery from this turn (Apps builder / artifacts). */
  apps?: Array<{ id: string; title: string; kind: 'web' | 'live' }>;
  toolExecutions?: ToolExecution[];
  pendingApproval?: PendingApproval;
  tokenUsage?: TokenUsageStats;
  error?: string;
  errorCode?: AgentErrorCode | ScopeErrorCode;
  /** The scope of a scoped session (`s_<hex>`). */
  scope?: string;
  effectiveUserPrompt?: string;
  userMessageId?: number;
  assistantMessageId?: number;
  /** The email the reply showed as a card (`draft_email`); its text is in `result` too. */
  emailDraft?: MessageEmailDraft;
  /** What the turn cost the user, from its routing trace (`src/usage/task-cost.ts`). */
  cost?: TaskCost;
  /** What the task the reply asks about will likely cost (`estimate_cost`). */
  costEstimate?: TaskCostEstimate;
  /** What the turn read, sent and changed, from its tool calls (`turn-receipt.ts`). */
  receipt?: TurnReceipt;
  /**
   * The new session's generated title, on the first turn's success result
   * only, and only when it was ready before the reply; the turn never waits.
   */
  sessionTitle?: string;
}

export interface GatewayChatToolProgressEvent {
  type: 'tool';
  phase: 'start' | 'finish';
  toolName: string;
  /** The model's id for this call; pairs a finish with its start. */
  toolCallId?: string;
  preview?: string;
  durationMs?: number;
  /** On a browser tool's finish: the page it left the browser on. */
  browser?: BrowserFrame;
  /** On `show_slide_samples`' finish: the looks the user picks from. */
  slideSamples?: SlideSamples;
}

export interface GatewayChatTextDeltaEvent {
  type: 'text';
  delta: string;
  outputPresentation?: OutputPresentationMetadata;
}

export interface GatewayChatThinkingDeltaEvent {
  type: 'thinking';
  delta: string;
}

export type GatewayMediaItem = MediaContextItem;

export interface GatewayChatApprovalEvent extends PendingApproval {
  type: 'approval';
  summary?: string;
}

export interface GatewayChatStreamResultEvent {
  type: 'result';
  result: GatewayChatResult;
}

export type GatewayChatStreamEvent =
  | GatewayChatToolProgressEvent
  | GatewayChatTextDeltaEvent
  | GatewayChatThinkingDeltaEvent
  | GatewayChatApprovalEvent
  | GatewayChatStreamResultEvent;

export interface GatewayChatRequestBody {
  sessionId: string;
  sessionMode?: 'new' | 'resume';
  guildId: string | null;
  channelId: string;
  userId: string;
  username: string | null;
  content: string;
  media?: GatewayMediaItem[];
  agentId?: string | null;
  /** The scope a new chat starts in; a session never changes scope. */
  scope?: string | null;
  chatbotId?: string | null;
  model?: string | null;
  reasoningEffort?: ReasoningEffort;
  enableRag?: boolean;
  /**
   * In eligible web chats, app builds also capture inline HTML and tag the
   * gallery entry with `appCategory` and `appKind`.
   */
  appBuild?: boolean;
  appCategory?: string | null;
  appKind?: 'web' | 'live';
  /**
   * The app that sent the turn when it is not the browser chat. `mobile`
   * trims the system prompt to what the HybridAI phone app can use and keeps
   * the session from resetting automatically, because the app shows each chat
   * as one continuous thread. Scheduling and delivery stay those of the
   * channel.
   */
  client?: PromptClient;
  /**
   * The HybridAI app that sent the turn, such as `hy` or `salescompanion`.
   * Phones registered for that app (`/push register … <appId>`) get the chat's
   * alerts, signed for that app. Without it, a `mobile` client is Hy (`hy`),
   * and a chat from anything else rings no phone.
   */
  appId?: string;
  /**
   * The client shows text written before a tool call as a passing status
   * ("Checking the page…") and keeps only the text after the last tool as the
   * reply. The model is then asked to say what it is doing before each tool
   * call instead of calling tools silently.
   */
  toolStatus?: boolean;
  /**
   * Answers a pending approval, as its card's button does. The gateway sends
   * the agent the reply text for it in place of `content`, and history leaves
   * the answer out instead of showing it as a message from the user.
   */
  approval?: GatewayApprovalAnswer;
  /**
   * `content` is the client's own note to the agent, not something the user
   * wrote, such as "I saved my sign-in for example.com. Please continue." The
   * agent reads it as usual; history leaves it out.
   */
  appNotice?: boolean;
  /**
   * The client draws MCP Apps. A tool call with a view then adds an artifact
   * of type `MCP_APP_ARTIFACT_MIME_TYPE` to the reply; without it the reply
   * is the same as for a client that has never heard of them.
   */
  mcpApps?: boolean;
  /**
   * What the views the client shows in this chat report about their state
   * (`ui/update-model-context`). The agent reads it with this turn; it is not
   * stored. Counts only with `mcpApps`.
   */
  mcpAppContext?: McpAppViewContext[];
}

export interface GatewayChatRequest
  extends ApprovalReplyContext,
    Pick<GatewayChatRequestBody, 'appBuild' | 'appCategory' | 'appKind'>,
    ExecutionDeadline,
    ToolCallLimits {
  /** Internal gateway claim; never accepted from HTTP request bodies. */
  approvalClaim?: PendingApprovalClaim;
  /** Notification operator from authenticated dispatch, never request-body input. */
  operatorId?: string;
  /** Tenant captured by the authenticated Teams transport, never supplied by HTTP chat clients. */
  msteamsTenantId?: string;
  /** HTTP-authorized Apps gallery access. A token can only edit its listed apps. */
  gallery?: { origin: string; appIds?: string[] };
  client?: GatewayChatRequestBody['client'];
  toolStatus?: GatewayChatRequestBody['toolStatus'];
  mcpApps?: GatewayChatRequestBody['mcpApps'];
  mcpAppContext?: GatewayChatRequestBody['mcpAppContext'];
  sessionId: GatewayChatRequestBody['sessionId'];
  executionSessionId?: string;
  promptCacheKey?: string;
  executorModeOverride?: 'host' | 'container';
  autoApproveTools?: boolean;
  /** Tools only read and nothing outlives the session, which the caller discards. */
  dryRun?: boolean;
  neverAutoApproveTools?: string[];
  workspacePathOverride?: string;
  workspaceDisplayRootOverride?: string;
  maxTokens?: number;
  maxWallClockMs?: number | null;
  inactivityTimeoutMs?: number | null;
  bashProxy?:
    | {
        mode: 'docker-exec';
        containerName: string;
        cwd?: string;
      }
    | undefined;
  sessionMode?: GatewayChatRequestBody['sessionMode'];
  guildId: GatewayChatRequestBody['guildId'];
  channelId: GatewayChatRequestBody['channelId'];
  userId: GatewayChatRequestBody['userId'];
  username: GatewayChatRequestBody['username'];
  content: GatewayChatRequestBody['content'];
  media?: GatewayChatRequestBody['media'];
  approval?: GatewayChatRequestBody['approval'];
  appNotice?: GatewayChatRequestBody['appNotice'];
  agentId?: GatewayChatRequestBody['agentId'];
  /** Bound before the request runs (`bindRequestedScope`); turns read the session's. */
  scope?: GatewayChatRequestBody['scope'];
  /**
   * When set, the turn may only run on these agents (agent-scoped API
   * tokens). Addressing, fan-out, remote delivery and session agents are all
   * checked against it.
   */
  allowedAgentIds?: string[];
  addressEnvelope?: GatewayAddressEnvelope;
  chatbotId?: GatewayChatRequestBody['chatbotId'];
  model?: GatewayChatRequestBody['model'];
  reasoningEffort?: GatewayChatRequestBody['reasoningEffort'];
  enableRag?: GatewayChatRequestBody['enableRag'];
  promptMode?: PromptMode;
  includePromptParts?: PromptPartName[];
  omitPromptParts?: PromptPartName[];
  /** Narrows the tools offered and dispatchable this turn; intersected with the agent's own tool list. */
  allowedTools?: string[];
  /** Trusted operator text for the system prompt. Never put caller-supplied content here. */
  instructions?: string;
  onRoutingTrace?: (trace: RoutingTrace) => void;
  onTextDelta?: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  onToolProgress?: (event: ToolProgressEvent) => void;
  onApprovalProgress?: (approval: PendingApproval) => void;
  onProactiveMessage?: (message: {
    channelId?: string;
    text: string;
    artifacts?: ArtifactMetadata[];
    approval?: GatewayChatApprovalEvent;
    delegationStatus?: DelegationStatusSnapshot;
  }) => void | Promise<void>;
  abortSignal?: AbortSignal;
  source?: string;
  delegationPublicId?: string;
  /**
   * The channel can deliver no reply at all. A bare silent reply token from
   * the model is then kept, so the channel drops it, instead of being replaced
   * with a fallback text such as "Done.".
   */
  allowSilentReply?: boolean;
}

export interface GatewayMediaUploadResult {
  media: GatewayMediaItem;
}

export interface GatewayCommandRequest {
  /** Internal gateway claim; never accepted from HTTP request bodies. */
  approvalClaim?: PendingApprovalClaim;
  /** Notification operator from authenticated dispatch, never request-body input. */
  operatorId?: string;
  /** Tenant captured by the authenticated Teams transport, never HTTP input. */
  msteamsTenantId?: string;
  sessionId: string;
  sessionMode?: 'new' | 'resume';
  guildId: string | null;
  channelId: string;
  args: string[];
  /** Files sent with a chat slash command, such as `/import`. */
  media?: GatewayMediaItem[];
  userId?: string | null;
  username?: string | null;
  client?: GatewayChatRequest['client'];
  onProactiveMessage?: GatewayChatRequest['onProactiveMessage'];
  /**
   * The admin RBAC actions of a scoped HTTP caller (an API token such as a
   * phone's, or a session with role claims), set by the gateway from the
   * verified credential, never from the request body. Undefined for the local
   * operator: TUI, CLI, the master token and the local web session.
   */
  adminActions?: string[];
}

export interface GatewayProactiveMessage {
  id: number;
  channel_id: string;
  text: string;
  source: string;
  queued_at: string;
}

export const GATEWAY_PROACTIVE_PATH = '/api/proactive/pull';

export interface GatewayProactivePullResponse {
  claimToken: string | null;
  channelId: string;
  messages: GatewayProactiveMessage[];
}

export interface GatewayHistoryMessage {
  id: number;
  session_id: string;
  user_id: string;
  username: string | null;
  role: string;
  agent_id?: string | null;
  content: string;
  artifacts?: Array<{
    path: string;
    filename: string;
    mimeType: string;
  }>;
  created_at: string;
  assistantPresentation?: GatewayAssistantPresentation;
  routingTrace?: RoutingTrace;
  emailDraft?: MessageEmailDraft;
}

export interface GatewayHistoryToolBreakdownEntry {
  toolName: string;
  count: number;
}

export interface GatewayHistoryFileChanges {
  readCount: number;
  modifiedCount: number;
  createdCount: number;
  deletedCount: number;
}

export interface GatewayHistorySummary {
  messageCount: number;
  userMessageCount: number;
  toolCallCount: number;
  inputTokenCount: number;
  outputTokenCount: number;
  cacheReadTokenCount: number;
  cacheWriteTokenCount: number;
  costUsd: number;
  toolBreakdown: GatewayHistoryToolBreakdownEntry[];
  fileChanges: GatewayHistoryFileChanges;
}

export interface GatewayHistoryBranchVariant {
  sessionId: string;
  messageId: number;
}

export interface GatewayHistoryBranchFamily {
  anchorSessionId: string;
  anchorMessageId: number;
  variants: GatewayHistoryBranchVariant[];
}

export interface GatewayHistoryResponse {
  sessionId: string;
  agentId?: string | null;
  // Routing metadata for related chat session instances. These are not bearer
  // credentials and must never be used for authorization decisions.
  // If they ever become auth-relevant, remove them from web responses instead
  // of silently repurposing them.
  sessionKey?: string;
  mainSessionKey?: string;
  history: GatewayHistoryMessage[];
  bootstrapAutostart?: {
    status: 'idle' | 'starting' | 'completed';
    fileName: 'BOOTSTRAP.md' | 'OPENING.md';
  } | null;
  branchFamilies?: GatewayHistoryBranchFamily[];
  summary?: GatewayHistorySummary;
}

export interface GatewayChatBranchRequestBody {
  sessionId: string;
  beforeMessageId: number;
}

export interface GatewayChatBranchResponse {
  sessionId: string;
  sessionKey: string;
  mainSessionKey: string;
  copiedMessageCount: number;
}

export interface GatewayRecentChatSession {
  sessionId: string;
  title: string | null;
  searchSnippet?: string | null;
  lastActive: string;
  messageCount: number;
}

export interface GatewayRecentChatSessionsResponse {
  sessions: GatewayRecentChatSession[];
}

export interface GatewayNoUserChatSessionCleanupResult {
  deletedCount: number;
  deletedSessionIds: string[];
  keptSessionId?: string;
}

export interface GatewaySchedulerJobStatus {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  lastRun: string | null;
  lastStatus: 'success' | 'error' | null;
  nextRunAt: string | null;
  disabled: boolean;
  consecutiveErrors: number;
}

export interface GatewayProviderHealthEntry {
  kind: 'local' | 'remote';
  reachable: boolean;
  latencyMs?: number;
  error?: string;
  modelCount?: number;
  detail?: string;
  /** True when the provider requires explicit re-authentication (e.g. expired OAuth token). */
  loginRequired?: boolean;
}

export interface GatewayPluginCommandSummary {
  name: string;
  description?: string;
}

export interface GatewayChannelPluginStatus {
  channel: ChannelKind;
  pluginId: string;
  installSource: string;
  transportAvailable: boolean;
  loadFailed: boolean;
}

/** `whatsapp`, `line`, …: one entry per catalog plugin channel. */
export interface GatewayStatus
  extends GatewayConsoleAuth,
    Partial<Record<PluginChannelKind, PluginChannelGatewayStatus>> {
  status: 'ok';
  localModelsSupported?: boolean;
  webAuthConfigured: boolean;
  pid?: number;
  lifecycle?: {
    restartSupported: boolean;
    restartReason: string | null;
  };
  version: string;
  build?: {
    version: string;
    gitCommit: string | null;
    gitBranch: string | null;
    packageRoot: string;
    entrypoint: string | null;
    cwd: string;
    execPath: string;
    nodeVersion: string;
    pid: number;
    ppid: number;
    startedAt: string;
    staleBuild: boolean;
    files: Array<{
      name: string;
      sourcePath: string;
      sourceModifiedAt: string | null;
      buildPath: string;
      buildModifiedAt: string | null;
      status: 'ok' | 'source_newer' | 'missing_source' | 'missing_build';
    }>;
  };
  uptime: number;
  sessions: number;
  activeContainers: number;
  defaultAgentId: string;
  defaultModel: string;
  ragDefault: boolean;
  fullAuto?: {
    activeSessions: number;
  };
  timestamp: string;
  codex?: {
    authenticated: boolean;
    source: 'device-code' | 'browser-pkce' | 'codex-cli-import' | null;
    accountId: string | null;
    expiresAt: number | null;
    reloginRequired: boolean;
  };
  hybridai?: {
    apiKeyConfigured: boolean;
    apiKeySource: 'env' | 'runtime-secrets' | null;
  };
  sandbox?: {
    mode: 'container' | 'host';
    modeExplicit: boolean;
    runningInsideContainer: boolean;
    image: string | null;
    network: string | null;
    memory: string | null;
    memorySwap: string | null;
    cpus: string | null;
    securityFlags: string[];
    mountAllowlistPath: string;
    additionalMountsConfigured: number;
    activeSessions: number;
    activeSessionIds?: string[];
    warning: string | null;
  };
  observability?: {
    enabled: boolean;
    running: boolean;
    paused: boolean;
    reason: string | null;
    streamKey: string | null;
    lastCursor: number;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastError: string | null;
  };
  scheduler?: {
    jobs: GatewaySchedulerJobStatus[];
  };
  channelPlugins?: GatewayChannelPluginStatus[];
  discord?: {
    tokenConfigured: boolean;
    tokenSource: 'env' | 'runtime-secrets' | null;
  };
  discordWebhook?: {
    targetCount: number;
    defaultTargetConfigured: boolean;
    lastReachabilityResults: DiscordWebhookSendResult[];
    lastSendResults: DiscordWebhookSendResult[];
  };
  slack?: {
    botTokenConfigured: boolean;
    botTokenSource: 'env' | 'runtime-secrets' | null;
    appTokenConfigured: boolean;
    appTokenSource: 'env' | 'runtime-secrets' | null;
  };
  slackWebhook?: {
    targetCount: number;
    defaultTargetConfigured: boolean;
    lastReachabilityResults: SlackWebhookSendResult[];
    lastSendResults: SlackWebhookSendResult[];
  };
  telegram?: {
    tokenConfigured: boolean;
    tokenSource: 'config' | 'env' | 'runtime-secrets' | null;
  };
  threema?: {
    secretConfigured: boolean;
    secretSource: 'config' | 'env' | 'runtime-secrets' | null;
  };
  email?: {
    passwordConfigured: boolean;
    passwordSource: 'config' | 'env' | 'runtime-secrets' | null;
  };
  emailEnabled?: boolean;
  imessage?: {
    passwordConfigured: boolean;
    passwordSource: 'config' | 'env' | 'runtime-secrets' | null;
  };
  msteams?: {
    appPasswordConfigured: boolean;
    appPasswordSource: 'env' | 'runtime-secrets' | null;
  };
  voice?: {
    enabled: boolean;
    mode: 'realtime' | 'relay';
    accountSidConfigured: boolean;
    fromNumberConfigured: boolean;
    authTokenConfigured: boolean;
    authTokenSource: 'config' | 'env' | 'runtime-secrets' | null;
    realtimeConfigured: boolean;
    maxConcurrentCalls: number;
    /** The `twilio-voice` plugin is enabled and loaded without an error. */
    pluginLoaded: boolean;
  };
  signal?: {
    enabled: boolean;
    daemonUrlConfigured: boolean;
    accountConfigured: boolean;
    pairingStatus: 'idle' | 'starting' | 'qr' | 'complete' | 'error';
    pairingQrText: string | null;
    pairingQrSvg: string | null;
    pairingUri: string | null;
    pairingUpdatedAt: string | null;
    pairingError: string | null;
    /** Null means the disabled channel was not probed. */
    cliAvailable: boolean | null;
    cliPath: string | null;
    cliVersion: string | null;
    cliError: string | null;
  };
  providerHealth?: Partial<
    Record<GatewayModelProviderKey, GatewayProviderHealthEntry>
  >;
  localBackends?: Partial<
    Record<
      LocalBackendType,
      {
        reachable: boolean;
        latencyMs: number;
        error?: string;
        modelCount?: number;
      }
    >
  >;
  coworkerLiveness?: GatewayCoworkerLivenessSummary;
  pluginCommands?: GatewayPluginCommandSummary[];
}

export interface GatewayAdminSession {
  id: string;
  guildId: string | null;
  channelId: string;
  agentId: string;
  chatbotId: string | null;
  effectiveChatbotId: string | null;
  model: string | null;
  effectiveModel: string;
  ragEnabled: boolean;
  messageCount: number;
  summary: string | null;
  compactionCount: number;
  taskCount: number;
  createdAt: string;
  lastActive: string;
}

export interface GatewayAdminEmailFolder {
  path: string;
  name: string;
  specialUse: string | null;
  total: number;
  unseen: number;
}

export interface GatewayAdminEmailMessageSummary {
  folder: string;
  uid: number;
  messageId: string | null;
  subject: string;
  fromAddress: string | null;
  fromName: string | null;
  preview: string | null;
  receivedAt: string | null;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
}

export interface GatewayAdminEmailParticipant {
  name: string | null;
  address: string | null;
}

export interface GatewayAdminEmailAttachment {
  filename: string | null;
  contentType: string | null;
  size: number | null;
}

export interface GatewayAdminEmailMessageMetadata {
  agentId: string | null;
  model: string | null;
  provider: string | null;
  totalTokens: number | null;
  tokenSource: 'api' | 'estimated' | null;
}

export interface GatewayAdminEmailMessageDetail
  extends GatewayAdminEmailMessageSummary {
  to: GatewayAdminEmailParticipant[];
  cc: GatewayAdminEmailParticipant[];
  bcc: GatewayAdminEmailParticipant[];
  replyTo: GatewayAdminEmailParticipant[];
  text: string | null;
  attachments: GatewayAdminEmailAttachment[];
  metadata: GatewayAdminEmailMessageMetadata | null;
}

export interface GatewayAdminEmailMailboxResponse {
  enabled: boolean;
  address: string;
  folders: GatewayAdminEmailFolder[];
  defaultFolder: string | null;
}

export interface GatewayAdminEmailFolderResponse {
  folder: string;
  offset: number;
  limit: number;
  previousOffset: number | null;
  nextOffset: number | null;
  messages: GatewayAdminEmailMessageSummary[];
}

export interface GatewayAdminEmailMessageResponse {
  message: GatewayAdminEmailMessageDetail | null;
  thread: GatewayAdminEmailMessageDetail[];
}

export interface GatewayAdminEmailDeleteResponse {
  deleted: true;
  targetFolder: string | null;
  permanent: boolean;
}

export interface GatewayAdminUsageSummary {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  callCount: number;
  totalToolCalls: number;
}

export interface GatewayAdminModelUsageRow extends GatewayAdminUsageSummary {
  model: string;
}

export type GatewayAdminTunnelHealth = 'healthy' | 'reconnecting' | 'down';

export interface GatewayAdminTunnelStatus {
  provider: RuntimeDeploymentTunnelProvider | null;
  publicUrl: string | null;
  state: TunnelState;
  health: GatewayAdminTunnelHealth;
  reconnectSupported: boolean;
  lastError: string | null;
  lastCheckedAt: string | null;
  nextReconnectAt: string | null;
}

export interface GatewayAdminTunnelConfig {
  mode: RuntimeDeploymentMode;
  provider: RuntimeDeploymentTunnelProvider | null;
  publicUrl: string;
  healthCheckIntervalMs: number;
}

export interface GatewayAdminTunnelConfigResponse {
  config: GatewayAdminTunnelConfig;
  tunnel: GatewayAdminTunnelStatus;
}

export interface GatewayAdminOverview {
  status: GatewayStatus;
  configPath: string;
  tunnel: GatewayAdminTunnelStatus;
  recentSessions: GatewayAdminSession[];
  usage: {
    daily: GatewayAdminUsageSummary;
    monthly: GatewayAdminUsageSummary;
    topModels: GatewayAdminModelUsageRow[];
  };
}

export interface GatewayAdminStatisticsTrendDay {
  date: string;
  newSessions: number;
  activeSessions: number;
  userMessages: number;
  assistantMessages: number;
  totalMessages: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  callCount: number;
  toolCalls: number;
  costUsd: number;
}

export interface GatewayAdminStatisticsChannelRow {
  channelId: string;
  channelKind: ChannelTargetKind | null;
  sessionCount: number;
  userMessages: number;
  assistantMessages: number;
  totalMessages: number;
}

export interface GatewayAdminStatisticsResponse {
  rangeDays: number;
  startDate: string;
  endDate: string;
  totals: {
    newSessions: number;
    activeSessions: number;
    totalMessages: number;
    userMessages: number;
    assistantMessages: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCacheReadTokens: number;
    totalCacheWriteTokens: number;
    totalTokens: number;
    totalCostUsd: number;
    callCount: number;
    totalToolCalls: number;
  };
  trend: GatewayAdminStatisticsTrendDay[];
  channels: GatewayAdminStatisticsChannelRow[];
}

export interface GatewaySessionCard {
  id: string;
  name: string;
  task: string;
  lastQuestion: string | null;
  lastAnswer: string | null;
  fullAutoEnabled: boolean;
  model: string;
  sessionId: string;
  channelId: string;
  channelName: string | null;
  agentId: string;
  startedAt: string;
  lastActive: string;
  runtimeMinutes: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  messageCount: number;
  toolCalls: number;
  status: 'active' | 'idle' | 'stopped';
  watcher: string;
  previewTitle: string;
  previewMeta: string | null;
  output: string[];
}

export type GatewayCoworkerLivenessState = 'green' | 'amber' | 'red';

export interface GatewayCoworkerLivenessCheck {
  ok: boolean;
  code: string;
  detail: string;
  observedAt: string | null;
}

export interface GatewayCoworkerLivenessProbe {
  agentId: string;
  state: GatewayCoworkerLivenessState;
  reasonCodes: string[];
  checkedAt: string;
  process: GatewayCoworkerLivenessCheck & {
    activeSessions: number;
    responsiveSessions: number;
    busySessions: number;
  };
  recentSkillRun: GatewayCoworkerLivenessCheck & {
    skillName: string | null;
    outcome: string | null;
  };
  escalatingErrors: GatewayCoworkerLivenessCheck & {
    count: number;
  };
}

export interface GatewayCoworkerLivenessSummary {
  checkedAt: string;
  totals: Record<GatewayCoworkerLivenessState, number>;
  probes: GatewayCoworkerLivenessProbe[];
}

export interface GatewayLogicalAgentCard {
  id: string;
  name: string | null;
  model: string | null;
  chatbotId: string | null;
  enableRag: boolean | null;
  workspace: string | null;
  workspacePath: string;
  sessionCount: number;
  activeSessions: number;
  idleSessions: number;
  stoppedSessions: number;
  effectiveModels: string[];
  lastActive: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  monthlySpendUsd: number;
  messageCount: number;
  toolCalls: number;
  recentSessionId: string | null;
  status: 'active' | 'idle' | 'stopped' | 'unused';
  liveness?: GatewayCoworkerLivenessProbe;
}

export interface GatewayCollectionTotals {
  all: number;
  active: number;
  idle: number;
  stopped: number;
  running: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalTokens: number;
  totalCostUsd: number;
}

export interface GatewayLogicalAgentTotals extends GatewayCollectionTotals {
  unused: number;
}

export interface GatewayAgentsResponse {
  generatedAt: string;
  version: string;
  uptime: number;
  ralph: {
    enabled: boolean;
    maxIterations: number;
  };
  totals: {
    agents: GatewayLogicalAgentTotals;
    sessions: GatewayCollectionTotals;
  };
  liveness?: GatewayCoworkerLivenessSummary;
  agents: GatewayLogicalAgentCard[];
  sessions: GatewaySessionCard[];
}

export interface GatewayAgentListItem {
  id: string;
  name: string | null;
  imageUrl?: string;
  emptyChatHeader?: string;
}

export interface GatewayRemoteAgentListPeer {
  peerId: string;
  instanceId: string;
  agentCardUrl: string;
  agents: GatewayAgentListItem[];
}

export interface GatewayAgentListResponse {
  agents: GatewayAgentListItem[];
  remotePeers?: GatewayRemoteAgentListPeer[];
}

export interface GatewayAdminJobAgent {
  id: string;
  name: string | null;
  archived: boolean;
}

export interface GatewayAdminJobSession {
  sessionId: string;
  agentId: string;
  startedAt: string;
  lastActive: string;
  status: GatewaySessionCard['status'];
  /**
   * A turn is executing now. `status: 'active'` only means a worker is
   * attached, and workers stay warm for minutes after a turn ends.
   */
  running: boolean;
  lastAnswer: string | null;
  output: string[];
}

export interface GatewayAdminJobsContextResponse {
  agents: GatewayAdminJobAgent[];
  cards: GatewayAdminJobCard[];
  sessions: GatewayAdminJobSession[];
  suspendedSessions: GatewayAdminSuspendedSession[];
}

export interface GatewayAdminJobCardOwner {
  type: 'agent' | 'user';
  id: string;
}

export type GatewayAdminJobCardColumn =
  | 'triage'
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done';

export type GatewayAdminJobCardEdgeKind = 'blocks' | 'blocked_by' | 'related';

export interface GatewayAdminJobCardEdge {
  id: string;
  fromCardId: string;
  toCardId: string;
  kind: GatewayAdminJobCardEdgeKind;
  createdAt: string;
}

export interface GatewayAdminJobCard {
  id: string;
  title: string;
  body: string;
  owner: GatewayAdminJobCardOwner;
  column: GatewayAdminJobCardColumn;
  status: string;
  source: string;
  parent: string | null;
  createdAt: string;
  updatedAt: string;
  blocked: boolean;
  edges: GatewayAdminJobCardEdge[];
}

export interface GatewayAdminBoardBudgetSummary {
  agentId: string;
  used: number;
  cap: number;
  unit: AgentBudgetUnit;
  currency: AgentBudgetCurrency;
  percent: number;
}

export interface GatewayAdminBoardBudgetResponse {
  budgets: GatewayAdminBoardBudgetSummary[];
}

export interface GatewayAdminDeleteSessionResult {
  deleted: boolean;
  sessionId: string;
  skippedReason?: 'has_user_messages';
  deletedMessages: number;
  deletedTasks: number;
  deletedSemanticMemories: number;
  deletedUsageEvents: number;
  deletedAuditEntries: number;
  deletedStructuredAuditEntries: number;
  deletedApprovalEntries: number;
}

export interface GatewayAdminDiscordChannel {
  id: string;
  transport: 'discord';
  guildId: string;
  channelId: string;
  defaultMode: 'off' | 'mention' | 'free';
  config: RuntimeDiscordChannelConfig;
}

export interface GatewayAdminMSTeamsChannel {
  id: string;
  transport: 'msteams';
  guildId: string;
  channelId: string;
  defaultGroupPolicy: RuntimeConfig['msteams']['groupPolicy'];
  defaultReplyStyle: MSTeamsReplyStyle;
  defaultRequireMention: boolean;
  config: RuntimeMSTeamsChannelConfig;
}

export type GatewayAdminChannel =
  | GatewayAdminDiscordChannel
  | GatewayAdminMSTeamsChannel;

export interface GatewayAdminChannelsResponse {
  groupPolicy: RuntimeConfig['discord']['groupPolicy'];
  defaultTypingMode: RuntimeConfig['discord']['typingMode'];
  defaultDebounceMs: number;
  defaultAckReaction: string;
  defaultRateLimitPerUser: number;
  defaultMaxConcurrentPerChannel: number;
  slack: {
    enabled: boolean;
    groupPolicy: RuntimeConfig['slack']['groupPolicy'];
    dmPolicy: RuntimeConfig['slack']['dmPolicy'];
    defaultRequireMention: boolean;
    defaultReplyStyle: RuntimeConfig['slack']['replyStyle'];
  };
  slackWebhook: {
    enabled: boolean;
    targetCount: number;
    defaultTargetConfigured: boolean;
  };
  discordWebhook: {
    enabled: boolean;
    targetCount: number;
    defaultTargetConfigured: boolean;
  };
  msteams: {
    enabled: boolean;
    groupPolicy: RuntimeConfig['msteams']['groupPolicy'];
    dmPolicy: RuntimeConfig['msteams']['dmPolicy'];
    defaultRequireMention: boolean;
    defaultReplyStyle: RuntimeConfig['msteams']['replyStyle'];
  };
  channels: GatewayAdminChannel[];
}

export interface GatewayAdminConfigResponse {
  path: string;
  config: RuntimeConfig;
}

export interface GatewayAdminSlackWebhookTargetRequest {
  target: string;
  webhookUrl?: string;
  defaultUsername?: string;
  defaultIconEmoji?: string;
  defaultIconUrl?: string;
}

export interface GatewayAdminDiscordWebhookTargetRequest {
  target: string;
  webhookUrl?: string;
  defaultUsername?: string;
  defaultAvatarUrl?: string;
}

export interface GatewayAdminA2AIdentity {
  instanceId: string;
  publicKeyFingerprint: string;
  publicKeyJwk: JsonWebKey;
  e2eePublicKeyFingerprint: string;
  e2eePublicKeyJwk: JsonWebKey;
}

type GatewayAdminA2ATrustPeerBase = Pick<
  A2ATrustedPublicKeyPeer,
  | 'peerId'
  | 'agentCardUrl'
  | 'deliveryUrl'
  | 'publicKeyFingerprint'
  | 'publicKeyJwk'
  | 'status'
  | 'trustedAt'
  | 'createdAt'
  | 'updatedAt'
  | 'lastSeenAt'
>;

export interface GatewayAdminA2ATrustPeer extends GatewayAdminA2ATrustPeerBase {
  revokedAt: string | null;
  revokedReason: string | null;
  lastMismatchAt: string | null;
  lastMismatchFingerprint: string | null;
  e2ee: {
    required: true;
    publicKeyFingerprint: string;
    keyId: string;
    version: 'jwe-x25519-a256gcm-v1';
  } | null;
}

export interface GatewayAdminA2ATrustResponse {
  identity: GatewayAdminA2AIdentity;
  localMode: {
    enabled: boolean;
  };
  e2ee: {
    required: boolean;
  };
  peers: GatewayAdminA2ATrustPeer[];
  pairingRequests: GatewayAdminA2APairingRequest[];
}

export interface GatewayAdminA2ATrustUpsertRequest {
  peerId?: unknown;
  agentCardUrl?: unknown;
  deliveryUrl?: unknown;
  publicKeyFingerprint?: unknown;
  publicKeyJwk?: unknown;
  reason?: unknown;
}

export interface GatewayAdminFleetTopologyHq {
  instanceId: string;
  publicKeyFingerprint: string;
  version: string;
  status: 'local';
  latencyMs: number;
  lastSeenAt: string;
}

export type GatewayAdminFleetTopologyInstanceStatus =
  | 'online'
  | 'unreachable'
  | 'unconfigured'
  | 'revoked';

export interface GatewayAdminFleetTopologyInstance {
  peerId: string;
  agentCardUrl: string;
  deliveryUrl: string;
  publicKeyFingerprint: string;
  trustStatus: 'trusted' | 'revoked';
  status: GatewayAdminFleetTopologyInstanceStatus;
  version: string | null;
  latencyMs: number | null;
  error: string | null;
  trustedAt: string;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface GatewayAdminFleetTopologyResponse {
  hq: GatewayAdminFleetTopologyHq;
  instances: GatewayAdminFleetTopologyInstance[];
}

export interface GatewayAdminA2APairingRequest
  extends A2AIncomingPairingRequest {}

export interface GatewayAdminA2APairingStartRequest {
  peerUrl?: unknown;
  canonicalId?: unknown;
  canonicalInstanceId?: unknown;
  reason?: unknown;
  notifyPeer?: unknown;
}

export interface GatewayAdminA2APairingPreviewResponse {
  proposal: {
    peerId: string;
    agentCardUrl: string;
    deliveryUrl: string;
    publicKeyFingerprint: string;
    publicKeyJwk: JsonWebKey;
    e2eePublicKeyFingerprint: string;
    name: string | null;
  };
}

export interface GatewayAdminA2APairingDecisionRequest {
  requestId?: unknown;
  reason?: unknown;
}

export interface GatewayAdminA2APairingStartResponse
  extends GatewayAdminA2ATrustResponse {
  proposal: {
    peerId: string;
    agentCardUrl: string;
    deliveryUrl: string;
    publicKeyFingerprint: string;
    e2eePublicKeyFingerprint: string;
    name: string | null;
  };
  remoteNotification: {
    status: 'not_requested' | 'sent' | 'failed';
    url: string | null;
    error: string | null;
  };
}

export interface GatewayAdminA2AThreadMessage {
  id: string;
  threadId: string;
  senderAgentId: string;
  recipientAgentId: string;
  parentMessageId: string | null;
  intent: A2AEnvelope['intent'];
  content: string;
  createdAt: string;
}

export interface GatewayAdminA2AThreadSummary {
  id: string;
  ownerCoworkerId: string | null;
  messageCount: number;
  participants: string[];
  latestMessage: GatewayAdminA2AThreadMessage | null;
}

export interface GatewayAdminA2AInboxResponse {
  threads: GatewayAdminA2AThreadSummary[];
  selectedThreadId: string | null;
  messages: GatewayAdminA2AThreadMessage[];
}

export interface GatewayAdminAgentMarkdownFile {
  name: string;
  displayName?: string;
  path: string;
  scope?: 'agent' | 'installation' | 'company';
  cloudPath?: string;
  kind?: 'daily-memory' | 'shared-memory';
  readOnly?: boolean;
  exists: boolean;
  updatedAt: string | null;
  sizeBytes: number | null;
}

export interface GatewayAdminAgentMarkdownRevision {
  id: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  source: 'save' | 'restore';
}

export interface GatewayAdminAgentProxyConfig {
  kind: 'hybridai';
  baseUrl: string;
  chatbotId: string;
  apiKey: {
    source: 'store';
    id: string;
  };
  conversationScope?: AgentProxyConversationScope;
}

export interface GatewayAdminAgent {
  id: string;
  archived: boolean;
  extends: string | null;
  name: string | null;
  /** Set by whoever installed the agent, such as HybridAI; `name` wins. */
  displayName: string | null;
  emptyChatHeader: string | null;
  model: string | null;
  /** Local override only. Null follows the parent or model default. */
  reasoningEffort?: ReasoningEffort | null;
  skills: string[] | null;
  tools: string[] | null;
  chatbotId: string | null;
  enableRag: boolean | null;
  proxy?: GatewayAdminAgentProxyConfig | null;
  role: string | null;
  reportsTo: string | null;
  delegatesTo: string[] | null;
  peers: string[] | null;
  workspace: string | null;
  workspacePath: string;
  markdownFiles: GatewayAdminAgentMarkdownFile[];
}

export interface GatewayAdminAgentsResponse {
  agents: GatewayAdminAgent[];
}

export interface GatewayAdminHybridAIBot {
  id: string;
  name: string;
  description?: string;
  model?: string;
}

export interface GatewayAdminHybridAIBotsResponse {
  bots: GatewayAdminHybridAIBot[];
}

export interface GatewayAdminTeamStructureRevision {
  id: number;
  createdAt: string;
  actor: string;
  route: string;
  source: string;
  md5: string;
  sizeBytes: number;
  replacedByMd5: string | null;
  changeCount: number;
  diff: AgentTeamStructureDiff;
}

export interface GatewayAdminTeamStructureResponse {
  snapshot: AgentTeamStructureSnapshot;
  revisions: GatewayAdminTeamStructureRevision[];
}

export interface GatewayAdminTeamStructureRevisionResponse {
  revision: GatewayAdminTeamStructureRevision;
}

export interface GatewayAdminAgentMarkdownFileResponse {
  agent: GatewayAdminAgent;
  file: GatewayAdminAgentMarkdownFile & {
    content: string;
    defaultContent: string | null;
    revisions: GatewayAdminAgentMarkdownRevision[];
  };
}

export interface GatewayAdminAgentMarkdownRevisionResponse {
  agent: GatewayAdminAgent;
  fileName: string;
  revision: GatewayAdminAgentMarkdownRevision & {
    content: string;
  };
}

export type { GatewayModelProviderKey } from './model-provider-keys.js';

export interface GatewayAdminModelCatalogEntry {
  id: string;
  provider: GatewayModelProviderKey;
  status: ModelStatus;
  replacement: string | null;
  recommended: boolean;
  zone: 'local' | 'hai' | 'eu-provider' | 'region' | 'cloud';
  discovered: boolean;
  backend: LocalBackendType | null;
  contextWindow: number | null;
  maxTokens: number | null;
  pricingUsdPerToken: {
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
  };
  capabilities: {
    vision: boolean;
    tools: boolean;
    jsonMode: boolean;
    reasoning: boolean;
  };
  metadataSources: string[];
  isReasoning: boolean;
  supportedReasoningEfforts: ReasoningEffort[];
  thinkingFormat: string | null;
  family: string | null;
  parameterSize: string | null;
  usageDaily: GatewayAdminUsageSummary | null;
  usageMonthly: GatewayAdminUsageSummary | null;
}

export interface GatewayAdminModelsResponse {
  defaultModel: string;
  auxiliaryModels?: {
    skillsHub: {
      provider: RuntimeAuxiliaryProviderSelection;
      model: string | null;
    };
  };
  providerStatus: GatewayStatus['providerHealth'];
  models: GatewayAdminModelCatalogEntry[];
}

export interface GatewayAdminSchedulerJob {
  id: string;
  source: 'job' | 'task';
  name: string;
  description: string | null;
  agentId: string | null;
  boardStatus: NonNullable<RuntimeSchedulerJob['boardStatus']> | null;
  maxRetries: number | null;
  enabled: boolean;
  schedule: RuntimeSchedulerJob['schedule'];
  action: RuntimeSchedulerJob['action'];
  delivery: RuntimeSchedulerJob['delivery'];
  lastRun: string | null;
  lastStatus: 'success' | 'error' | null;
  lastError: string | null;
  nextRunAt: string | null;
  disabled: boolean;
  consecutiveErrors: number;
  createdAt: string | null;
  sessionId: string | null;
  channelId: string | null;
  taskId: number | null;
}

export interface GatewayAdminSchedulerFailedProactiveMessage {
  id: number;
  channelId: string;
  reason: string;
  failedAt: string;
}

export interface GatewayAdminSchedulerProactiveQueue {
  queued: number;
  failed: number;
  failedMessages: GatewayAdminSchedulerFailedProactiveMessage[];
}

export interface GatewayAdminSchedulerResponse {
  proactiveQueue: GatewayAdminSchedulerProactiveQueue;
  jobs: GatewayAdminSchedulerJob[];
}

export type GatewayAdminMcpAuthState = McpOAuthConnectionState;

export type GatewayAdminMcpAuthStatus = McpOAuthStatus;

export interface GatewayAdminMcpServer {
  name: string;
  enabled: boolean;
  summary: string;
  config: McpServerConfig;
  auth: GatewayAdminMcpAuthStatus;
}

export interface GatewayAdminMcpResponse {
  servers: GatewayAdminMcpServer[];
}

export type GatewayAdminMcpOAuthStartResponse = McpOAuthStartResult;

export interface GatewayAdminMcpOAuthStatusResponse {
  name: string;
  auth: GatewayAdminMcpAuthStatus;
}

export interface GatewayAdminAuditEntry {
  id: number;
  sessionId: string;
  seq: number;
  eventType: string;
  timestamp: string;
  runId: string;
  parentRunId: string | null;
  payload: string;
  createdAt: string;
}

export interface GatewayAdminAuditResponse {
  query: string;
  sessionId: string;
  eventType: string;
  since: string | null;
  until: string | null;
  limit: number;
  entries: GatewayAdminAuditEntry[];
  /** Opaque cursor for the next page; pass back as `cursor=`. null when this is the last page. */
  nextCursor: number | null;
  /** Total rows matching the filters in the database, independent of pagination. */
  total: number;
}

export interface GatewayAdminApprovalAgent {
  id: string;
  name: string | null;
  workspacePath: string;
  archived: boolean;
}

export interface GatewayAdminPendingApproval {
  sessionId: string;
  agentId: string | null;
  approvalId: string;
  userId: string;
  prompt: string;
  createdAt: string;
  expiresAt: string;
  allowSession: boolean;
  allowAgent: boolean;
  allowAll: boolean;
  actionKey: string | null;
}

// Keep console/src/api/types.ts AdminSuspendedSession in sync with this shape.
export interface GatewayAdminSuspendedSession {
  sessionId: string;
  agentId: string | null;
  approvalId: string;
  userId: string;
  prompt: string;
  status: 'pending' | 'resumed' | 'declined' | 'timed_out' | 'expired';
  modality: 'totp' | 'push' | 'qr' | 'sms' | 'recovery_code';
  expectedReturnKinds: string[];
  context: {
    host?: string | null;
    pageTitle?: string | null;
    url?: string | null;
    screenshotRef?: string | null;
  };
  createdAt: string;
  expiresAt: string;
  blockedLabel: string;
}

export interface GatewayAdminPolicyRule {
  index: number;
  action: 'allow' | 'deny';
  host: string;
  port: number | '*';
  methods: string[];
  paths: string[];
  agent: string;
  comment?: string;
  managedByPreset?: string;
}

export type GatewayAdminLanHttpAccessMode =
  | 'off'
  | 'read-only'
  | 'read-write'
  | 'custom';

export interface GatewayAdminLanHttpAccessState {
  mode: GatewayAdminLanHttpAccessMode;
  managedRuleIndexes: number[];
}

export interface GatewayAdminPolicyState {
  exists: boolean;
  policyPath: string;
  workspacePath: string;
  defaultAction: 'allow' | 'deny';
  presets: string[];
  rules: GatewayAdminPolicyRule[];
  lanHttpAccess: GatewayAdminLanHttpAccessState;
}

export interface GatewayAdminPolicyPresetSummary {
  name: string;
  description: string;
}

export interface GatewayAdminApprovalsResponse {
  selectedAgentId: string;
  agents: GatewayAdminApprovalAgent[];
  pending: GatewayAdminPendingApproval[];
  suspendedSessions: GatewayAdminSuspendedSession[];
  policy: GatewayAdminPolicyState;
  availablePresets: GatewayAdminPolicyPresetSummary[];
}

export type GatewayAdminSkillGuardFinding = Omit<SkillGuardFinding, 'match'>;

export interface GatewayAdminSkillPrompt {
  prompt: string;
  kind: 'try-it' | 'conversation';
  turnIndex?: number;
  conversationId?: string;
}

export interface GatewayAdminSkillScreenshot {
  src: string;
  alt: string;
  title?: string;
}

export interface GatewayAdminSkillDocs {
  title: string;
  sourcePath: string;
  sourceHref: string;
  tutorialMarkdown: string;
  examplePrompts: GatewayAdminSkillPrompt[];
  screenshots: GatewayAdminSkillScreenshot[];
}

export type GatewayAdminSkillPackageEntryKind =
  | 'directory'
  | 'file'
  | 'symlink'
  | 'other';

export interface GatewayAdminSkillPackageFile {
  path: string;
  name: string;
  kind: GatewayAdminSkillPackageEntryKind;
  sizeBytes: number | null;
  updatedAt: string | null;
  editable: boolean;
  previewable: boolean;
}

export interface GatewayAdminSkillPackageFilesResponse {
  skillName: string;
  rootPath: string;
  files: GatewayAdminSkillPackageFile[];
}

export interface GatewayAdminSkillPackageFileResponse {
  skillName: string;
  rootPath: string;
  file: GatewayAdminSkillPackageFile & {
    content: string | null;
  };
}

export interface GatewayAdminSkillInvocation {
  sessionId: string;
  userMessageId: number;
  assistantMessageId: number | null;
  username: string | null;
  createdAt: string;
  responseCreatedAt: string | null;
  userPrompt: string;
  skillInput: string;
  response: string | null;
}

export interface GatewayAdminSkillInvocationsResponse {
  skillName: string;
  invocations: GatewayAdminSkillInvocation[];
}

export interface GatewayAdminSkill {
  name: string;
  description: string;
  category: string;
  shortDescription?: string;
  logoUrl?: string;
  developer: string;
  source: string;
  available: boolean;
  enabled: boolean;
  blocked?: boolean;
  blockedReason?: string;
  guardFindings?: GatewayAdminSkillGuardFinding[];
  missing: string[];
  userInvocable: boolean;
  disableModelInvocation: boolean;
  always: boolean;
  capabilities: string[];
  supportedChannels: string[];
  requires: {
    bins: string[];
    env: string[];
    nodeModules: string[];
  };
  tags: string[];
  relatedSkills: string[];
  install: SkillInstallSpec[];
  credentials: SkillManifestDeclaredCredential[];
  configVariables: SkillManifestConfigVariable[];
  docs?: GatewayAdminSkillDocs;
}

export interface GatewayAdminSkillsResponse {
  extraDirs: string[];
  disabled: string[];
  channelDisabled: Partial<Record<SkillConfigChannelKind, string[]>>;
  skills: GatewayAdminSkill[];
}

export interface GatewayAdminAgentSkillScore
  extends Omit<AgentScoreboardEntry['best_skills'][number], 'agent_id'> {
  agent_id: string;
}

export interface GatewayAdminAgentScoreboardEntry
  extends Omit<AgentScoreboardEntry, 'agent_id' | 'best_skills' | 'cv_path'> {
  agent_id: string;
  best_skills: GatewayAdminAgentSkillScore[];
}

export interface GatewayAdminAgentScoreboardResponse {
  observed_skill_count: number;
  agents: GatewayAdminAgentScoreboardEntry[];
}

export interface GatewayAdminPlugin {
  id: string;
  name: string | null;
  version: string | null;
  description: string | null;
  source: 'home' | 'project' | 'bundled' | 'config';
  enabled: boolean;
  status: 'loaded' | 'failed';
  error: string | null;
  commands: string[];
  tools: string[];
  hooks: string[];
}

export interface GatewayAdminOfficialPlugin {
  id: string;
  name: string | null;
  version: string | null;
  description: string | null;
  source: 'bundled' | 'channel';
}

export interface GatewayAdminPluginsResponse {
  totals: {
    totalPlugins: number;
    enabledPlugins: number;
    failedPlugins: number;
    commands: number;
    tools: number;
    hooks: number;
  };
  plugins: GatewayAdminPlugin[];
  availableOfficialPlugins: GatewayAdminOfficialPlugin[];
}

export interface GatewayAdminOutputGuardProfile {
  enabled: boolean;
  mode: 'block' | 'rewrite' | 'flag';
  policy: string;
  doList: string[];
  dontList: string[];
  bannedPhrases: string[];
  bannedPatterns: string[];
  requirePhrases: string[];
  classifier: GatewayAdminOutputGuardModelConfig;
  rewriter: GatewayAdminOutputGuardModelConfig;
}

export interface GatewayAdminOutputGuardModelConfig {
  provider: 'default' | 'auxiliary' | 'model';
  model: string;
}

export interface GatewayAdminOutputGuardRevision {
  id: number;
  createdAt: string;
  actor: string;
  route: string;
  source: string;
  md5: string;
}

export interface GatewayAdminOutputGuardProfileResponse {
  profile: GatewayAdminOutputGuardProfile;
  revisions: GatewayAdminOutputGuardRevision[];
}

export interface GatewayAdminOutputGuardProfileUpdateResponse
  extends GatewayAdminOutputGuardProfileResponse {
  changed: boolean;
  reloadMessage: string;
}

export interface GatewayAdminOutputGuardPreviewViolation {
  kind: 'banned_phrase' | 'banned_pattern' | 'missing_required';
  detail: string;
}

export interface GatewayAdminOutputGuardPreviewClassifier {
  provider: 'default' | 'auxiliary' | 'model';
  status: 'evaluated' | 'unavailable' | 'unparseable';
  verdict: 'compliant' | 'non_compliant' | null;
  severity: 'low' | 'medium' | 'high' | null;
  reasons: string[];
  message: string | null;
  model: string | null;
}

export interface GatewayAdminOutputGuardPreviewResponse {
  score: number;
  ruleScore: number;
  scoreSource: 'classifier' | 'rules';
  verdict: 'compliant' | 'needs_review' | 'non_compliant';
  violations: GatewayAdminOutputGuardPreviewViolation[];
  classifier: GatewayAdminOutputGuardPreviewClassifier;
}

export interface GatewayAdminToolCatalogEntry {
  name: string;
  group: string;
  kind: 'builtin' | 'plugin' | 'mcp' | 'other';
  recentCalls: number;
  recentErrors: number;
  lastUsedAt: string | null;
  recentErrorSamples: Array<{
    id: number;
    sessionId: string;
    timestamp: string;
    summary: string;
  }>;
}

export interface GatewayAdminToolGroup {
  label: string;
  tools: GatewayAdminToolCatalogEntry[];
}

export interface GatewayAdminToolExecution {
  id: number;
  toolName: string;
  sessionId: string;
  timestamp: string;
  durationMs: number | null;
  isError: boolean;
  summary: string | null;
}

export interface GatewayAdminToolsResponse {
  totals: {
    totalTools: number;
    builtinTools: number;
    mcpTools: number;
    otherTools: number;
    recentExecutions: number;
    recentErrors: number;
  };
  groups: GatewayAdminToolGroup[];
  recentExecutions: GatewayAdminToolExecution[];
}

export function renderGatewayCommand(result: GatewayCommandResult): string {
  if (!result.title) return result.text;
  return `${result.title}\n\n${result.text}`;
}
