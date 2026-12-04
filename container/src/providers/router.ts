/**
 * Routed provider calls share response handling without changing model policy.
 * Unfinished streams fail for primary and auxiliary consumers alike.
 * Vision returns a complete textual analysis or an error; a token-limited
 * fragment must never be presented as a successful full analysis.
 * Context overhead includes schemas even when the API accepts them outside messages.
 * Every routed or visual-fallback dispatch retains the original execution bound.
 */
import type {
  ExecutionDeadline,
  ModelBehavior,
} from '@hybridclaw/contracts/agent-io';
import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';
import { throwIfExecutionDeadlineExceeded } from '@hybridclaw/shared/execution-deadline';
import { getProviderContextError } from '@hybridclaw/shared/provider-context';
import { normalizeOllamaBaseUrl } from '@hybridclaw/shared/provider-wire/ollama-chat';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import { estimateTextTokens } from '@hybridclaw/shared/token-estimate';
import { requireCompleteModelResponse } from '../model-response-completion.js';
import { observeModelUsage } from '../model-usage.js';
import type {
  ChatCompletionResponse,
  ChatMessage,
  ToolDefinition,
} from '../types.js';
import {
  callWithVisualContent,
  estimateVisualMessageTokens,
} from './visual-content.js';

export { extractResponseTextContent } from '@hybridclaw/shared/response-text';

import {
  callAnthropicProvider,
  callAnthropicProviderStream,
} from './anthropic.js';
import {
  callHybridAIProvider,
  callHybridAIProviderStream,
} from './hybridai.js';
import { IncompleteVisionAnalysisError } from './incomplete-vision-error.js';
import {
  callOllamaProvider,
  callOllamaProviderStream,
} from './local-ollama.js';
import {
  callLocalOpenAICompatProvider,
  callLocalOpenAICompatProviderStream,
  estimateLocalOpenAICompatPromptOverheadTokens,
} from './local-openai-compat.js';
import {
  callOpenAICodexProvider,
  callOpenAICodexProviderStream,
  callOpenAIResponsesProvider,
  callOpenAIResponsesProviderStream,
} from './openai-codex.js';
import { isOpenAICompatProviderId } from './provider-ids.js';
import {
  logModelResponseDebug,
  type NormalizedCallArgs,
  type NormalizedStreamCallArgs,
  type RuntimeProviderId,
} from './shared.js';

const DEFAULT_VISION_INSTRUCTIONS =
  'You are Codex, a coding assistant. Analyze the provided image and answer the user question using only visible evidence. If text is unreadable or missing, say so.';

export interface RoutedModelContext extends ExecutionDeadline {
  sessionId?: string;
  promptCacheKey?: string;
  provider: RuntimeProviderId | undefined;
  providerMethod?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  chatbotId: string;
  enableRag?: boolean;
  requestHeaders?: Record<string, string>;
  isLocal?: boolean;
  contextWindow?: number;
  modelBehavior?: ModelBehavior;
  thinkingFormat?: 'qwen';
  reasoningEffort?: ReasoningEffort;
  debugModelResponses?: boolean;
}

export interface RoutedModelCallParams extends RoutedModelContext {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  maxTokens?: number;
}

export interface RoutedModelStreamCallParams extends RoutedModelCallParams {
  onTextDelta: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  onActivity?: () => void;
}

export interface RoutedPromptOverheadParams extends RoutedModelContext {
  tools?: ToolDefinition[];
}

export interface RoutedVisionCallParams extends RoutedModelContext {
  question: string;
  imageDataUrl: string;
  instructions?: string;
  maxTokens?: number;
  toolName?: string;
}

function buildCallArgs(params: RoutedModelCallParams): NormalizedCallArgs {
  return {
    sessionId: params.sessionId,
    promptCacheKey: params.promptCacheKey,
    executionDeadlineAtMs: params.executionDeadlineAtMs,
    provider: params.provider,
    providerMethod: params.providerMethod,
    baseUrl: params.baseUrl.trim(),
    apiKey: params.apiKey.trim(),
    model: params.model.trim(),
    chatbotId: params.chatbotId.trim(),
    enableRag: params.enableRag ?? false,
    requestHeaders: params.requestHeaders
      ? { ...params.requestHeaders }
      : undefined,
    messages: Array.isArray(params.messages)
      ? params.messages.map((message) => {
          if (message.resultDigest === undefined) return message;
          const { resultDigest: _digest, ...wireMessage } = message;
          return wireMessage;
        })
      : [],
    tools: Array.isArray(params.tools) ? params.tools : [],
    debugModelResponses: params.debugModelResponses === true,
    maxTokens: params.maxTokens,
    isLocal: Boolean(params.isLocal),
    contextWindow: params.contextWindow,
    modelBehavior: params.modelBehavior,
    thinkingFormat: params.thinkingFormat,
    reasoningEffort: params.reasoningEffort,
  };
}

function buildStreamCallArgs(
  params: RoutedModelStreamCallParams,
): NormalizedStreamCallArgs {
  return {
    ...buildCallArgs(params),
    onTextDelta: params.onTextDelta,
    onThinkingDelta: params.onThinkingDelta,
    onActivity: params.onActivity,
  };
}

async function dispatchProviderModel(
  args: NormalizedCallArgs,
): Promise<ChatCompletionResponse> {
  throwIfExecutionDeadlineExceeded(args.executionDeadlineAtMs);
  if (args.provider === 'anthropic') {
    return callAnthropicProvider(args);
  }
  if (args.provider === 'openai-codex') {
    return callOpenAICodexProvider(args);
  }
  if (args.provider === 'openai') {
    return callOpenAIResponsesProvider(args);
  }
  if (args.provider === 'ollama') {
    return callOllamaProvider(args);
  }
  if (isOpenAICompatProviderId(args.provider)) {
    return callLocalOpenAICompatProvider(args);
  }
  return callHybridAIProvider(args);
}

async function dispatchProviderModelStream(
  args: NormalizedStreamCallArgs,
): Promise<ChatCompletionResponse> {
  throwIfExecutionDeadlineExceeded(args.executionDeadlineAtMs);
  if (args.provider === 'anthropic') {
    return callAnthropicProviderStream(args);
  }
  if (args.provider === 'openai-codex') {
    return callOpenAICodexProviderStream(args);
  }
  if (args.provider === 'openai') {
    return callOpenAIResponsesProviderStream(args);
  }
  if (args.provider === 'ollama') {
    return callOllamaProviderStream(args);
  }
  if (isOpenAICompatProviderId(args.provider)) {
    return callLocalOpenAICompatProviderStream(args);
  }
  return callHybridAIProviderStream(args);
}

export function callProviderModel(
  args: NormalizedCallArgs,
): Promise<ChatCompletionResponse> {
  return observeModelUsage(
    args,
    () =>
      estimateVisualMessageTokens(args.messages, args) +
      estimateRoutedPromptOverheadTokens(args),
    async () => {
      const response = await dispatchProviderModel(args);
      requireCompleteModelResponse(response);
      return response;
    },
  );
}

export function callProviderModelStream(
  args: NormalizedStreamCallArgs,
): Promise<ChatCompletionResponse> {
  return observeModelUsage(
    args,
    () =>
      estimateVisualMessageTokens(args.messages, args) +
      estimateRoutedPromptOverheadTokens(args),
    async () => {
      const response = await dispatchProviderModelStream(args);
      requireCompleteModelResponse(response);
      return response;
    },
  );
}

export function estimateRoutedPromptOverheadTokens(
  params: RoutedPromptOverheadParams,
): number {
  const schemas = params.tools?.length
    ? estimateTextTokens(JSON.stringify(params.tools))
    : 0;
  if (!isOpenAICompatProviderId(params.provider)) return schemas;
  return Math.max(
    schemas,
    estimateLocalOpenAICompatPromptOverheadTokens({
      provider: params.provider,
      model: params.model,
      tools: params.tools,
      modelBehavior: params.modelBehavior,
    }),
  );
}

export async function callRoutedModel(
  params: RoutedModelCallParams,
): Promise<ChatCompletionResponse> {
  throwIfExecutionDeadlineExceeded(params.executionDeadlineAtMs);
  const args = buildCallArgs(params);
  const response = await callWithVisualContent(args, callProviderModel);
  if (args.debugModelResponses) {
    logModelResponseDebug({
      provider: args.provider,
      model: args.model,
      kind: 'non_streaming_response',
      response,
    });
  }
  return response;
}

export async function callRoutedModelStream(
  params: RoutedModelStreamCallParams,
): Promise<ChatCompletionResponse> {
  throwIfExecutionDeadlineExceeded(params.executionDeadlineAtMs);
  const args = buildStreamCallArgs(params);
  let emitted = false;
  const response = await callWithVisualContent(
    {
      ...args,
      onTextDelta: (delta: string) => {
        emitted = true;
        args.onTextDelta(delta);
      },
      onThinkingDelta: (delta: string) => {
        emitted = true;
        args.onThinkingDelta?.(delta);
      },
    },
    callProviderModelStream,
    () => emitted,
  );
  if (args.debugModelResponses) {
    logModelResponseDebug({
      provider: args.provider,
      model: args.model,
      kind: 'streaming_response',
      response,
    });
  }
  return response;
}

function normalizeVisionBaseUrl(
  provider: RuntimeProviderId | undefined,
  baseUrl: string,
): string {
  if (provider === 'ollama') {
    return normalizeOllamaBaseUrl(baseUrl);
  }
  const normalized = baseUrl.trim().replace(/\/+$/g, '');
  if (isOpenAICompatProviderId(provider)) {
    return /\/v1$/i.test(normalized) ? normalized : `${normalized}/v1`;
  }
  return normalized;
}

function shouldStreamVisionRequest(
  provider: RuntimeProviderId | undefined,
): boolean {
  return (
    provider === undefined ||
    provider === 'hybridai' ||
    provider === 'anthropic' ||
    provider === 'openai' ||
    provider === 'openai-codex'
  );
}

function buildVisionMessages(params: RoutedVisionCallParams): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (params.provider === 'openai-codex' || params.provider === 'openai') {
    messages.push({
      role: 'system',
      content: params.instructions?.trim() || DEFAULT_VISION_INSTRUCTIONS,
    });
  }
  messages.push({
    role: 'user',
    content: [
      { type: 'text', text: params.question },
      {
        type: 'image_url',
        image_url: { url: params.imageDataUrl },
      },
    ],
  });
  return messages;
}

export function getVisionModelContextError(
  params: RoutedModelContext & { toolName?: string },
): string | null {
  const toolName = params.toolName || 'vision_analyze';
  return getProviderContextError({
    provider: params.provider,
    providerMethod: params.providerMethod,
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    toolName,
  });
}

export async function callVisionProviderModel(
  params: RoutedVisionCallParams,
): Promise<{
  model: string;
  analysis: string;
  response: ChatCompletionResponse;
}> {
  throwIfExecutionDeadlineExceeded(params.executionDeadlineAtMs);
  const contextError = getVisionModelContextError(params);
  if (contextError) throw new Error(contextError);

  const request = {
    provider: params.provider,
    executionDeadlineAtMs: params.executionDeadlineAtMs,
    providerMethod: params.providerMethod,
    baseUrl: normalizeVisionBaseUrl(params.provider, params.baseUrl),
    apiKey: params.apiKey,
    model: params.model,
    chatbotId: params.chatbotId,
    enableRag: false,
    requestHeaders: params.requestHeaders,
    isLocal: params.isLocal,
    contextWindow: params.contextWindow,
    modelBehavior: params.modelBehavior,
    thinkingFormat: params.thinkingFormat,
    debugModelResponses: params.debugModelResponses,
    messages: buildVisionMessages(params),
    tools: [],
    maxTokens: params.maxTokens,
  };
  const response = shouldStreamVisionRequest(params.provider)
    ? await callRoutedModelStream({
        ...request,
        onTextDelta: () => undefined,
      })
    : await callRoutedModel(request);

  const choice = response.choices[0];
  const content = choice?.message?.content;
  if (choice?.finish_reason === 'length') {
    const visible = Array.isArray(content)
      ? content.filter(
          (part) =>
            typeof part === 'string' ||
            ['text', 'output_text'].includes(part?.type),
        )
      : content;
    throw new IncompleteVisionAnalysisError(
      extractResponseTextContent(visible),
    );
  }
  const analysis = extractResponseTextContent(content);
  if (!analysis) {
    throw new Error('vision API returned empty analysis');
  }

  return {
    model: params.model.trim(),
    analysis,
    response,
  };
}
