import type { OutputPresentationMetadata } from '@hybridclaw/contracts/agent-io';
import type { ApprovalMode } from '@hybridclaw/contracts/approval-mode';
import type { A2AOutboxDeliveryStatus } from '../../../src/a2a/a2a-outbox-persistence';
import type { GatewayChatToolProgressEvent } from '../../../src/gateway/gateway-types';
import type { StructuredReply } from '../../../src/gateway/structured-reply';
import type { MessageApproval } from '../../../src/memory/message-approval';
import type { PendingApproval } from '../../../src/types/execution';
import type { RoutingTrace } from '../../../src/types/routing-trace';

export type { RoutingTrace } from '../../../src/types/routing-trace';
export interface ChatRecentSession {
  sessionId: string;
  title: string | null;
  searchSnippet?: string | null;
  lastActive: string;
  messageCount: number;
}

export interface ChatRecentResponse {
  sessions: ChatRecentSession[];
}

export interface ChatIdea {
  /** One emoji, or '' when the model did not supply a usable one. */
  emoji: string;
  title: string;
  description: string;
  prompt: string;
}

export interface ChatIdeasResponse {
  agentId: string;
  ideas: ChatIdea[];
  generatedAt: string;
}

export interface ChatVoiceCapabilityResponse {
  available: boolean;
  provider: 'hybridai' | 'openai' | null;
  model: string;
  voice: string;
}

export interface ChatCleanupResponse {
  deletedCount: number;
  deletedSessionIds: string[];
  keptSessionId?: string;
}

export interface ChatMobileQrResponse {
  launchUrl: string;
  expiresAt: string;
  qrSvg: string;
}

export interface ChatActivityTraceThinkingStep {
  kind: 'thinking';
  text: string;
}

export interface ChatActivityTraceDraftStep {
  kind: 'draft';
  text: string;
}

export interface ChatActivityTraceToolStep {
  kind: 'tool';
  toolName: string;
  status?: 'running' | 'done';
  argsPreview?: string;
  resultPreview?: string;
  durationMs?: number;
  signIn?: { host: string };
  paymentCard?: { host: string };
}

export type ChatActivityTraceStep =
  | ChatActivityTraceThinkingStep
  | ChatActivityTraceDraftStep
  | ChatActivityTraceToolStep;

/** Persisted per-message activity trace replayed from chat history. */
export interface ChatActivityTrace
  extends Pick<
    import('../../../src/types/activity-trace').ActivityTrace,
    'running' | 'elapsedMs'
  > {
  steps: ChatActivityTraceStep[];
}

export interface ChatHistoryMessage extends StructuredReply {
  errorDetails?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  id?: number | string | null;
  agent_id?: string | null;
  response_rating?: ResponseRatingValue | null;
  artifacts?: ChatArtifact[];
  assistantPresentation?: AssistantPresentation | null;
  routingTrace?: RoutingTrace | null;
  activityTrace?: ChatActivityTrace | null;
  approval?: MessageApproval;
  /** Provenance of the turn, e.g. 'voice' for realtime speech transcripts. */
  source?: string | null;
}

export type ResponseRatingValue = 'up' | 'down';

export interface AssistantPresentation {
  agentId?: string | null;
  displayName?: string | null;
  imageUrl?: string | null;
}

export interface BranchFamily {
  anchorSessionId: string;
  anchorMessageId: number | string;
  variants: BranchVariant[];
}

export interface BranchVariant {
  sessionId: string;
  messageId: number | string;
}

export interface ChatHistoryResponse {
  nextCursor?: string | null;
  sessionId?: string;
  agentId?: string | null;
  history: ChatHistoryMessage[];
  assistantPresentation?: AssistantPresentation | null;
  routingTrace?: RoutingTrace | null;
  pendingApproval?: ChatStreamApproval | null;
  bootstrapAutostart?: {
    status: 'idle' | 'starting' | 'completed';
    fileName: 'BOOTSTRAP.md' | 'OPENING.md';
  } | null;
  branchFamilies?: BranchFamily[];
}

export interface ChatContextSnapshot {
  sessionId: string;
  model: string;
  contextUsedTokens: number | null;
  contextBudgetTokens: number | null;
  contextUsagePercent: number | null;
  contextRemainingTokens: number | null;
  compactionCount: number;
  compactionTokenBudget: number;
  compactionMessageThreshold: number;
  compactionKeepRecent: number;
  messageCount: number;
  promptTokens: number | null;
  completionTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheHitPercent: number | null;
}

export interface ChatModelRoutingContext {
  showRoutingInfo?: boolean;
  active: boolean;
  startTier: string | null;
  startModel: string | null;
}

export interface ChatContextResponse {
  sessionId: string;
  snapshot: ChatContextSnapshot | null;
  routing?: ChatModelRoutingContext | null;
  /** Effective mode; null until the session exists (the gateway default applies). */
  approvalMode?: ApprovalMode | null;
}

export interface ChatCommandSuggestion {
  id: string;
  label: string;
  insertText: string;
  description: string;
  imageUrl?: string | null;
  depth?: number;
}

export interface ChatCommandsResponse {
  commands: ChatCommandSuggestion[];
}

export interface ChatArtifact {
  filename?: string;
  path?: string;
  mimeType?: string;
  type?: string;
}

export interface ChatStreamTextDelta {
  type: 'text';
  delta: string;
  outputPresentation?: OutputPresentationMetadata;
}

export interface ChatStreamThinkingDelta {
  type: 'thinking';
  delta: string;
}

export type ChatStreamToolEvent = GatewayChatToolProgressEvent;

export type ChatStreamApproval = Pick<
  PendingApproval,
  'approvalId' | 'prompt'
> &
  Partial<Omit<PendingApproval, 'approvalId' | 'prompt'>> & {
    type: 'approval';
    summary?: string;
    /** Legacy gateways may include this; review uses only reviewArguments. */
    args?: unknown;
  };

export interface ChatStreamRoutingEvent {
  type: 'routing';
  trace: RoutingTrace;
}

export type ChatStreamEvent =
  | ChatStreamRoutingEvent
  | ChatStreamTextDelta
  | ChatStreamThinkingDelta
  | ChatStreamToolEvent
  | ChatStreamApproval;

export type ChatResultMessageRole = 'assistant' | 'approval' | 'command';

export interface ChatMemoryCitation {
  ref: string;
  memoryId: number;
  content: string;
  confidence: number;
}

export interface ChatMemoryAccess {
  semanticRecallAttempted: boolean;
  summaryIncluded: boolean;
  recalledMemories: ChatMemoryCitation[];
}

export type A2ADeliveryState = A2AOutboxDeliveryStatus['status'];

/**
 * Describes an outbound A2A message a chat send produced, so the UI can render
 * a live delivery-status chip and poll for its final state.
 */
export interface A2ADeliveryDescriptor {
  messageId: string;
  threadId: string;
  recipientAgentId: string;
  status: A2ADeliveryState;
}

export interface ChatStreamResult extends StructuredReply {
  pendingApproval?: PendingApproval;
  status?: string;
  error?: string;
  /** UI role for the result message. */
  messageRole?: ChatResultMessageRole;
  outputPresentation?: OutputPresentationMetadata;
  sessionId?: string;
  userMessageId?: number | string | null;
  assistantMessageId?: number | string | null;
  result?: string;
  addressEnvelope?: {
    to: string | string[];
    from?: string | null;
    fanoutAlias?: 'team' | 'all';
  };
  assistantPresentation?: AssistantPresentation | null;
  routingTrace?: RoutingTrace | null;
  model?: string;
  provider?: string;
  memoryAccess?: ChatMemoryAccess;
  artifacts?: ChatArtifact[];
  toolsUsed?: string[];
  a2aDelivery?: A2ADeliveryDescriptor | null;
}

export interface MediaItem {
  filename: string;
  path: string;
  mimeType: string;
}

export interface MediaUploadResponse {
  media: MediaItem;
}

export interface DictationTranscriptionResponse {
  text: string;
}

export interface MediaCapabilitiesResponse {
  dictation: boolean;
  readAloud: boolean;
}

export interface BranchResponse {
  sessionId: string;
}

export interface RateResponseRequest {
  sessionId: string;
  messageId: number | string;
  userId?: string;
  rating: ResponseRatingValue | null;
}

export interface RateResponseResponse {
  sessionId: string;
  messageId: number;
  rating: ResponseRatingValue | null;
}

export interface ChatMessage extends StructuredReply {
  errorDetails?: string;
  id: string;
  // `command` is slash-command/console output (rendered as a distinct terminal
  // block); `system` is reserved for plain notices such as error messages.
  role: 'user' | 'assistant' | 'system' | 'approval' | 'command';
  content: string;
  rawContent?: string;
  sessionId: string;
  messageId?: number | string | null;
  media?: MediaItem[];
  artifacts?: ChatArtifact[];
  replayRequest?: { content: string; media: MediaItem[] } | null;
  pendingApproval?: ChatStreamApproval | null;
  approvalDecision?: MessageApproval['decision'];
  assistantPresentation?: AssistantPresentation | null;
  routingTrace?: RoutingTrace | null;
  addressedAgentPresentation?: AssistantPresentation | null;
  responseRating?: ResponseRatingValue | null;
  branchKey?: string | null;
  a2aDelivery?: A2ADeliveryDescriptor | null;
  /** Provenance of the turn, e.g. 'voice' for realtime speech transcripts. */
  source?: string | null;
}
