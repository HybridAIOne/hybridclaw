/**
 * Gateway ↔ agent contract: the one definition of what the gateway sends a
 * worker (`ContainerInput`) and what a worker replies (`ContainerOutput`).
 *
 * The reply is untrusted, so it is a schema: the gateway checks every reply
 * against `ContainerOutputSchema` (plus the shared tool-history and token-usage
 * validators) before anything reads it. The input is written by the gateway
 * itself and stays a plain type until something needs to check it. The
 * types it composes come from sibling contract modules, never from
 * `packages/shared`. NOT the file transport (`ipc.ts`) or the console API.
 */
import type { ApprovalMode, ApprovalObservation } from './approval-mode.ts';
import type { ApprovalRule } from './approval-rules.ts';
import type { BoostPrompt } from './boost-offer.ts';
import type { McpServerConfig } from './mcp-server-config.ts';
import type { RuntimeProviderId } from './provider-ids.ts';
import type { ReasoningEffort } from './reasoning-effort.ts';
import {
  absent,
  array,
  boolean,
  type Infer,
  type InferObject,
  literal,
  nullable,
  number,
  object,
  optional,
  string,
  unchecked,
  union,
} from './schema.ts';
import type { SessionAttachmentAccess } from './session-attachment-access.ts';
import type { SessionSkillCatalogEntry } from './skill-catalog.ts';
import type { StakesScore, StakesSignal } from './stakes-classifier.ts';
import type { TokenUsageStats } from './token-usage.ts';
import type { ToolCallLimits } from './tool-call-limits.ts';
import { TOOL_ERROR_CODES } from './tool-error-code.ts';
import type { FileBackedToolResult } from './tool-history.ts';
import type {
  PdfFilePart,
  VisualAttachmentMessage,
} from './visual-snapshots.ts';
import type { WebSearchConfig } from './web-search-config.ts';

// Stderr observations only. Shutdown appends the reason in parentheses.
export const AGENT_LIFECYCLE = {
  ready: '[hybridclaw-agent] ready for input',
  requestStart: '[hybridclaw-agent] agent request start',
  shutdownPrefix: '[hybridclaw-agent] shutting down',
} as const;

// ── Model messages ──────────────────────────────────────────────────────────

export interface ChatContentTextPart {
  type: 'text';
  text: string;
}

export interface ChatContentImageUrlPart {
  type: 'image_url';
  image_url: {
    url: string;
  };
}

export interface ChatContentAudioUrlPart {
  type: 'audio_url';
  audio_url: {
    url: string;
  };
}

export type ChatContentPart =
  | ChatContentTextPart
  | ChatContentImageUrlPart
  | ChatContentAudioUrlPart
  | PdfFilePart;

export type ChatMessageContent = string | ChatContentPart[] | null;

export interface AnthropicContentBlock {
  type: string;
  [key: string]: unknown;
}

export const ProviderReasoningReplaySchema = object({
  provider: string(),
  model: string(),
  content: string(),
});

/** Model messages keep tool ids and model-bound, opaque provider replay metadata. */
export interface ChatMessage
  extends VisualAttachmentMessage,
    FileBackedToolResult {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ChatMessageContent;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  is_error?: boolean;
  anthropic_content?: AnthropicContentBlock[];
  openai_response_items?: Array<Record<string, unknown>>;
  provider_reasoning?: Infer<typeof ProviderReasoningReplaySchema>;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

// ── Gateway → agent ─────────────────────────────────────────────────────────

export type ModelThinkingFormat = 'qwen';

export interface ModelBehavior {
  thinkingFormat?: ModelThinkingFormat;
  adaptiveThinking?: boolean;
}

export interface ToolSchema {
  type: 'object';
  properties: Record<string, ToolSchemaProperty>;
  required: string[];
}

export interface ToolSchemaProperty {
  type: string | string[];
  description?: string;
  items?: ToolSchemaProperty;
  properties?: Record<string, ToolSchemaProperty>;
  additionalProperties?: boolean | ToolSchemaProperty;
  required?: string[];
  enum?: string[];
  minItems?: number;
  maxItems?: number;
}

export interface PluginRuntimeToolDefinition {
  /** Session-specific From for agent-mailbox tools. Empty means unavailable. */
  emailSender?: string;
  name: string;
  description: string;
  parameters: ToolSchema;
}

export const TASK_MODEL_KEYS = [
  'vision',
  'compression',
  'web_extract',
  'session_search',
  'skills_hub',
  'eval_judge',
  'goal_judge',
  'mcp',
  'flush_memories',
  'btw',
  'second_opinion',
  'session_title',
] as const;

export type TaskModelKey = (typeof TASK_MODEL_KEYS)[number];

export interface TaskModelPolicy {
  provider?: RuntimeProviderId;
  providerMethod?: string;
  baseUrl?: string;
  apiKey?: string;
  requestHeaders?: Record<string, string>;
  isLocal?: boolean;
  contextWindow?: number;
  modelBehavior?: ModelBehavior;
  thinkingFormat?: 'qwen';
  model: string;
  chatbotId?: string;
  maxTokens?: number;
  error?: string;
}

export type TaskModelPolicies = {
  [K in TaskModelKey]?: TaskModelPolicy;
};

export interface ContextGuardConfig {
  enabled: boolean;
  compactionRatio: number;
  overflowRatio: number;
  maxRetries: number;
}

export interface AddressEnvelope {
  to: string | string[];
  from?: string | null;
  fanoutAlias?: 'team' | 'all';
}

export interface MediaContextItem {
  path: string | null;
  url: string;
  originalUrl: string;
  mimeType: string | null;
  sizeBytes: number;
  filename: string;
  /**
   * Set when the channel could not download the attachment, so `path` is
   * null and the content never reached the agent. The prompt uses it to tell
   * the model the file did not arrive instead of leaving a dead URL behind.
   */
  unavailableReason?: string | null;
}

/** A gateway-owned absolute bound; descendants and retries cannot renew it. */
export interface ExecutionDeadline {
  executionDeadlineAtMs?: number;
}

export interface ContainerInput
  extends SessionAttachmentAccess,
    ApprovalReplyContext,
    FileWriteGuardContext,
    ExecutionDeadline,
    ToolCallLimits {
  healthCheck?: {
    nonce: string;
  };
  sessionId: string;
  /** Optional stable upstream prompt-cache key when `sessionId` is per-request. */
  promptCacheKey?: string;
  runId?: string;
  /** Names this request's reply file; see packages/shared/src/ipc-output-files.ts. */
  requestId?: string;
  agentId?: string;
  messages: ChatMessage[];
  chatbotId: string;
  enableRag: boolean;
  apiKey: string;
  /**
   * Per-worker secret that authenticates later IPC inputs. Delivered only in
   * the first stdin payload and never written to a file (see
   * packages/shared/src/ipc-input-auth.ts); stripped by buildRedactedInput.
   */
  ipcAuthSecret?: string;
  baseUrl: string;
  provider?: RuntimeProviderId;
  providerMethod?: string;
  requestHeaders?: Record<string, string>;
  isLocal?: boolean;
  contextWindow?: number;
  modelBehavior?: ModelBehavior;
  thinkingFormat?: 'qwen';
  reasoningEffort?: ReasoningEffort;
  gatewayBaseUrl?: string;
  gatewayApiToken?: string;
  browserProvider?: string;
  browserAllowPrivateNetwork?: boolean;
  model: string;
  addressEnvelope?: AddressEnvelope;
  ralphMaxIterations?: number | null;
  disabledSafetyRules?: string[];
  approvalMode?: ApprovalMode;
  /** Only reads run; every other tool call returns its refusal to the model. */
  dryRun?: boolean;
  fullAutoNeverApproveTools?: string[];
  scheduleSideEffectsEnabled?: boolean;
  skipContainerSystemPrompt?: boolean;
  streamTextDeltas?: boolean;
  debugModelResponses?: boolean;
  maxTokens?: number;
  channelId: string;
  /** The app that sent the turn when it is not the browser chat. */
  client?: string;
  /** The client draws MCP Apps: a tool call with a view adds its app artifact. */
  mcpApps?: boolean;
  configuredDiscordChannels?: string[];
  activeMessageChannels?: string[];
  /** The email channel's From address for this agent; shown on send approvals. */
  emailSender?: string;
  skillCatalog?: SessionSkillCatalogEntry[];
  localToolMode?: 'full' | 'starred';
  localStarterTools?: string[];
  mcpToolMode?: 'full' | 'deferred';
  allowedTools?: string[];
  blockedTools?: string[];
  media?: MediaContextItem[];
  audioTranscriptsPrepended?: boolean;
  pluginTools?: PluginRuntimeToolDefinition[];
  mcpServers?: Record<string, McpServerConfig>;
  taskModels?: TaskModelPolicies;
  contextGuard?: ContextGuardConfig;
  webSearch?: WebSearchConfig;
  persistBashState?: boolean;
  runtimeEnv?: Record<string, string>;
  escalationTarget?: EscalationTarget;
}

// ── Agent → gateway ─────────────────────────────────────────────────────────

const approvalTier = () => literal('green', 'yellow', 'red');

export const FileWriteGuardContextShape = {
  /** Root worker session whose write conflicts this delegated worker shares. */
  fileWriteGuardSessionId: optional(string()),
  /** Gateway-owned root request; a model-authored delegation cannot replace it. */
  fileWriteGuardUserPrompt: optional(string()),
};
/** Gateway-owned delegation lineage for conflict state, never an approval grant. */
export type FileWriteGuardContext = InferObject<
  typeof FileWriteGuardContextShape
>;

export const FileWriteGuardReceiptShape = {
  fileWriteGuardProof: optional(string()),
};
/** Controller-authenticated request context; never supplied by model tool args. */
export type FileWriteGuardReceipt = InferObject<
  typeof FileWriteGuardReceiptShape
>;

export const EscalationTargetSchema = object({
  channel: string(),
  recipient: string(),
});
export type EscalationTarget = Infer<typeof EscalationTargetSchema>;

export type ToolExecutionStakesSignal = StakesSignal;
export type ToolExecutionStakesScore = StakesScore;

export const ToolExecutionAnomalyScoreSchema = object({
  score: number(),
  threshold: nullable(number()),
  reason: string(),
  status: literal('scored', 'abstained', 'borderline'),
  model: string(),
  trajectoryCount: number(),
  tuple: string(),
  traceJudge: optional(
    object({
      verdict: literal('normal', 'anomalous', 'inconclusive', 'error'),
      score: nullable(number()),
      reason: string(),
    }),
  ),
});
export type ToolExecutionAnomalyScore = Infer<
  typeof ToolExecutionAnomalyScoreSchema
>;

export const ToolExecutionSchema = object({
  approvalObservation: optional(unchecked<ApprovalObservation>()),
  name: string(),
  arguments: string(),
  result: string(),
  toolCallId: optional(string()),
  /** Identifies the saved result's bytes; the gateway checks its format. */
  resultDigest: optional(string()),
  durationMs: number(),
  isError: optional(boolean()),
  /** Set only on a failed call whose failure path reports a code. */
  errorCode: optional(literal(...TOOL_ERROR_CODES)),
  blocked: optional(boolean()),
  blockedReason: optional(string()),
  approvalTier: optional(approvalTier()),
  approvalBaseTier: optional(approvalTier()),
  /** The approval policy's call: this changes or sends something. */
  writeIntent: optional(boolean()),
  autonomyLevel: optional(
    literal('full-autonomous', 'low-stakes-autonomous', 'confirm-each'),
  ),
  stakes: optional(literal('low', 'medium', 'high')),
  stakesScore: optional(unchecked<ToolExecutionStakesScore>()),
  anomaly: optional(ToolExecutionAnomalyScoreSchema),
  escalationRoute: optional(
    literal('none', 'implicit_notice', 'approval_request', 'policy_denial'),
  ),
  escalationTarget: optional(EscalationTargetSchema),
  approvalDecision: optional(
    literal(
      'auto',
      'implicit',
      'approved_once',
      'approved_session',
      'approved_agent',
      'approved_all',
      'approved_fullauto',
      'promoted',
      'required',
      'denied',
    ),
  ),
  approvalActionKey: optional(string()),
  approvalIntent: optional(string()),
  approvalReason: optional(string()),
  approvalRequestId: optional(string()),
  approvalExpiresAt: optional(number()),
  approvalAllowSession: optional(boolean()),
  approvalAllowAgent: optional(boolean()),
  approvalAllowAll: optional(boolean()),
});
export type ToolExecution = Infer<typeof ToolExecutionSchema>;

export const OrderReviewSchema = object({
  items: array(
    object({ name: string(), quantity: number(), amount: string() }),
  ),
  subtotal: optional(string()),
  shippingCost: optional(string()),
  total: string(),
  deliveryMethod: string(),
  destination: string(),
  deliveryEstimate: optional(string()),
  changed: optional(boolean()),
});
export type OrderReview = Infer<typeof OrderReviewSchema>;

export const PendingApprovalSchema = object({
  approvalId: string(),
  prompt: string(),
  intent: string(),
  reason: string(),
  approvalTier: optional(approvalTier()),
  toolName: optional(string()),
  commandPreview: optional(string()),
  /** Complete allowlisted review facts; never credentials or attachment bytes. */
  reviewArguments: optional(string()),
  orderReview: optional(OrderReviewSchema),
  allowSession: boolean(),
  allowAgent: boolean(),
  allowAll: boolean(),
  expiresAt: nullable(number()),
  /**
   * The rule that paused the call and the kind of action an "always allow"
   * (`yes for agent`) would cover from now on.
   */
  rule: optional(unchecked<ApprovalRule>()),
  escalationTarget: optional(EscalationTargetSchema),
  /** Set when the question is whether to spend one of the user's boosts. */
  boost: optional(unchecked<BoostPrompt>()),
});
export type PendingApproval = Infer<typeof PendingApprovalSchema>;

export const ArtifactMetadataSchema = object({
  path: string(),
  filename: string(),
  mimeType: string(),
});
export type ArtifactMetadata = Infer<typeof ArtifactMetadataSchema>;

export const OutputSegmentKindSchema = literal(
  'draft',
  'final',
  'tool_request',
  'approval',
  'status',
);
export type OutputSegmentKind = Infer<typeof OutputSegmentKindSchema>;

export const OutputDisplaySurfaceSchema = literal(
  'none',
  'assistant_bubble',
  'approval',
);
export type OutputDisplaySurface = Infer<typeof OutputDisplaySurfaceSchema>;

export const OutputPresentationMetadataSchema = object({
  segmentKind: OutputSegmentKindSchema,
  visible: boolean(),
  displaySurface: OutputDisplaySurfaceSchema,
});
export type OutputPresentationMetadata = Infer<
  typeof OutputPresentationMetadataSchema
>;

export const MemoryCitationSchema = object({
  /** Stable reference tag used in the prompt, e.g. "[mem:3]" */
  ref: string(),
  /** semantic_memories.id */
  memoryId: number(),
  /** Truncated content preview */
  content: string(),
  /** Decayed confidence at recall time */
  confidence: number(),
});
export type MemoryCitation = Infer<typeof MemoryCitationSchema>;

export const DelegationTaskSpecSchema = object({
  prompt: string(),
  label: optional(string()),
  model: optional(string()),
});
export type DelegationTaskSpec = Infer<typeof DelegationTaskSpecSchema>;

export const DelegationSideEffectSchema = object({
  action: literal('delegate'),
  mode: optional(literal('single', 'parallel', 'chain')),
  prompt: optional(string()),
  label: optional(string()),
  model: optional(string()),
  tasks: optional(array(DelegationTaskSpecSchema)),
  chain: optional(array(DelegationTaskSpecSchema)),
});
export type DelegationSideEffect = Infer<typeof DelegationSideEffectSchema>;

export const ApprovalReplyInterpretationSchema = object({
  decision: literal(
    'approve',
    'deny',
    'revise',
    'unclear',
    'unrelated',
    'error',
  ),
  approvalId: nullable(string()),
  scope: nullable(literal('once', 'session', 'agent', 'all')),
  model: optional(string()),
});
/** An interpretation is not proof of execution; tool audit events record that. */
export type ApprovalReplyInterpretation = Infer<
  typeof ApprovalReplyInterpretationSchema
>;

export interface ApprovalReplyDecision extends ApprovalReplyInterpretation {
  reply: string;
}

/** Only transport-captured user text may answer an approval; null disables it. */
export interface ApprovalReplyContext {
  approvalUserText?: string | null;
  approvalUserId?: string;
  /** The turn came from another bot or a webhook, so nobody can answer. */
  approvalUserIsBot?: boolean;
  /** Host-validated connector decision; never accepted from a client payload. */
  approvalReplyDecision?: ApprovalReplyDecision;
}

export const RecoveryDispositionSchema = union(
  object({ kind: literal('refused'), turnId: optional(string()) }),
  object({
    kind: literal('recovered'),
    turnId: string(),
    calls: array(
      object({
        messageIndex: number(),
        toolCallId: string(),
        outcome: literal('result_recorded', 'outcome_unknown', 'not_executed'),
      }),
    ),
  }),
);
export type RecoveryDisposition = Infer<typeof RecoveryDispositionSchema>;

/** `busy`: every agent process was taken, so the turn never started. */
export const AgentErrorCodeSchema = literal('busy');
export type AgentErrorCode = Infer<typeof AgentErrorCodeSchema>;

/**
 * Tool history and token usage carry their own validators in
 * packages/shared (they need Node); the gateway applies them on top.
 */
const replyFields = {
  error: optional(string()),
  ...FileWriteGuardContextShape,
  ...FileWriteGuardReceiptShape,
  recovery: optional(RecoveryDispositionSchema),
  approvalReply: optional(ApprovalReplyInterpretationSchema),
  result: nullable(string()),
  toolsUsed: array(string()),
  outputPresentation: optional(OutputPresentationMetadataSchema),
  artifacts: optional(array(ArtifactMetadataSchema)),
  memoryCitations: optional(array(MemoryCitationSchema)),
  toolExecutions: optional(array(ToolExecutionSchema)),
  toolHistory: optional(unchecked<ChatMessage[]>()),
  toolHistoryForReplay: optional(unchecked<ChatMessage[]>()),
  /** Results sent as file references; model input retains the complete text. */
  spilledToolCallIds: optional(array(string())),
  /** Steering notes the model was shown during the turn, in order. */
  steerNoteIds: optional(array(string())),
  pendingApproval: optional(PendingApprovalSchema),
  tokenUsage: optional(unchecked<TokenUsageStats>()),
  effectiveUserPrompt: optional(string()),
  sideEffects: optional(
    object({ delegations: optional(array(DelegationSideEffectSchema)) }),
  ),
};

export const ContainerOutputSchema = union(
  object({ status: literal('success'), ...replyFields, errorCode: absent() }),
  object({
    status: literal('error'),
    ...replyFields,
    errorCode: optional(AgentErrorCodeSchema),
  }),
);
export type ContainerOutput = Infer<typeof ContainerOutputSchema>;
