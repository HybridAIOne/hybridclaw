/**
 * Gateway auxiliary HTTP transports — dispatches one resolved auxiliary
 * request to HybridAI, OpenAI-compatible, Anthropic, Codex Responses, or
 * Ollama using the shared `@hybridclaw/shared/provider-wire/*` codecs.
 *
 * NOT provider selection or fallback orchestration (`auxiliary-routing.ts` and
 * `auxiliary.ts` own routing, logging, and fallback chains).
 */
import { fetchHybridAIDestination } from '@hybridclaw/shared/hybridai-destination';
import { chatContentText } from '@hybridclaw/shared/message-text';
import { readProviderCacheUsage } from '@hybridclaw/shared/provider-cache-usage';
import { buildChatCompletionsBody } from '@hybridclaw/shared/provider-wire/chat-completions';
import {
  adaptResponsesPayload,
  buildResponsesRequestBody,
  buildResponsesStreamResponse,
  consumeResponsesStreamEvent,
  createResponsesStreamState,
  type ResponsesCompletion,
} from '@hybridclaw/shared/provider-wire/codex-responses';
import { buildHybridAIRequestBody } from '@hybridclaw/shared/provider-wire/hybridai-body';
import { normalizeOpenAICompatModelName } from '@hybridclaw/shared/provider-wire/model-names';
import {
  buildOllamaChatRequestBody,
  normalizeOllamaBaseUrl,
} from '@hybridclaw/shared/provider-wire/ollama-chat';
import { readServerSentEvents } from '@hybridclaw/shared/provider-wire/server-sent-events';
import { isAnthropicProviderModel } from '@hybridclaw/shared/request-max-tokens';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import { collapseSystemMessages } from '@hybridclaw/shared/system-messages';
import type { ChatMessage } from '../types/api.js';
import {
  buildAnthropicSupportingHeaders,
  isAnthropicOAuthToken,
  normalizeAnthropicBaseUrl,
  stripAnthropicModelPrefix,
} from './anthropic-utils.js';
import type {
  AuxiliaryModelUsage,
  AuxiliaryRequestOptions,
  AuxiliaryTextCallContext,
  AuxiliaryTextResponse,
} from './auxiliary-types.js';
import {
  defaultOllamaContextWindow,
  getLocalModelInfo,
} from './local-discovery.js';
import { isOpenAICompatProviderId } from './provider-ids.js';
import { isRecord } from './utils.js';

function readFiniteNumber(values: unknown[]): number | undefined {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const parsed = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function readAuxiliaryModelUsage(
  value: unknown,
): AuxiliaryModelUsage | undefined {
  if (!isRecord(value)) return undefined;

  const inputTokens = readFiniteNumber([
    value.inputTokens,
    value.input_tokens,
    value.promptTokens,
    value.prompt_tokens,
  ]);
  const outputTokens = readFiniteNumber([
    value.outputTokens,
    value.output_tokens,
    value.completionTokens,
    value.completion_tokens,
  ]);
  const totalTokens =
    readFiniteNumber([value.totalTokens, value.total_tokens]) ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined);
  const { cacheReadTokens, cacheWriteTokens } = readProviderCacheUsage(value);
  const costUsd = readFiniteNumber([value.costUsd, value.cost_usd]);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

function buildJsonHeaders(params: {
  apiKey?: string;
  requestHeaders?: Record<string, string>;
  includeAuthorization?: boolean;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const apiKey = params.apiKey?.trim() ?? '';
  if (params.includeAuthorization !== false && apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return {
    ...headers,
    ...(params.requestHeaders || {}),
  };
}

function createTimeoutSignal(
  timeoutMs: number | undefined,
): AbortSignal | undefined {
  return timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
}

async function parseError(response: Response): Promise<never> {
  throw new Error(
    `Auxiliary provider call failed with ${response.status}: ${await response.text()}`,
  );
}

function withCoreRequestBody(
  coreBody: Record<string, unknown>,
  options: AuxiliaryRequestOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...(options.extraBody || {}),
    ...coreBody,
  };
  if (options.temperature !== undefined) body.temperature = options.temperature;
  return body;
}

async function callHybridAITextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const body = withCoreRequestBody(
    buildHybridAIRequestBody({
      model: context.model,
      messages,
      chatbotId: context.chatbotId,
      enableRag: context.enableRag,
      tools: options.tools,
      maxTokens: context.maxTokens,
    }),
    options,
  );

  const response = await fetchHybridAIDestination(
    `${context.baseUrl}/v1/chat/completions`,
    {
      method: 'POST',
      headers: buildJsonHeaders({
        apiKey: context.apiKey,
        requestHeaders: context.requestHeaders,
      }),
      body: JSON.stringify(body),
      signal: createTimeoutSignal(options.timeoutMs),
    },
    context.requestHeaders,
  );
  if (!response.ok) await parseError(response);

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: unknown;
      };
    }>;
    usage?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.choices?.[0]?.message?.content),
    usage: readAuxiliaryModelUsage(payload.usage),
  };
}

function shouldRetryWithMaxCompletionTokens(
  responseText: string,
  maxTokens: number | undefined,
): boolean {
  if (!maxTokens) return false;
  const normalized = responseText.toLowerCase();
  return (
    normalized.includes('max_tokens') ||
    normalized.includes('max completion tokens') ||
    normalized.includes('max_completion_tokens')
  );
}

function openAICompatRequestMaxTokens(
  context: AuxiliaryTextCallContext,
): number | undefined {
  if (
    context.provider === 'openrouter' &&
    !isAnthropicProviderModel(context.model)
  ) {
    return undefined;
  }
  return context.maxTokens;
}

async function callOpenAICompatTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const maxTokens = openAICompatRequestMaxTokens(context);
  const body = withCoreRequestBody(
    buildChatCompletionsBody({
      model: normalizeOpenAICompatModelName(context.provider, context.model),
      messages: collapseSystemMessages(messages),
      tools: options.tools,
      maxTokens,
    }),
    options,
  );

  let response = await fetch(`${context.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildJsonHeaders({
      apiKey: context.apiKey,
      requestHeaders: context.requestHeaders,
      includeAuthorization: Boolean(context.apiKey),
    }),
    body: JSON.stringify(body),
    signal: createTimeoutSignal(options.timeoutMs),
  });

  if (!response.ok) {
    const responseText = await response.text();
    if (shouldRetryWithMaxCompletionTokens(responseText, maxTokens)) {
      delete body.max_tokens;
      body.max_completion_tokens = maxTokens;
      response = await fetch(`${context.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildJsonHeaders({
          apiKey: context.apiKey,
          requestHeaders: context.requestHeaders,
          includeAuthorization: Boolean(context.apiKey),
        }),
        body: JSON.stringify(body),
        signal: createTimeoutSignal(options.timeoutMs),
      });
      if (!response.ok) await parseError(response);
    } else {
      throw new Error(
        `Auxiliary provider call failed with ${response.status}: ${responseText}`,
      );
    }
  }

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: unknown;
      };
    }>;
    usage?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.choices?.[0]?.message?.content),
    usage: readAuxiliaryModelUsage(payload.usage),
  };
}

function buildAnthropicMessages(messages: ChatMessage[]): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
} {
  const system: string[] = [];
  const anthropicMessages: Array<{
    role: 'user' | 'assistant';
    content: string;
  }> = [];

  for (const message of messages) {
    const content = chatContentText(message.content).trim();
    if (!content) continue;
    if (message.role === 'system') {
      system.push(content);
      continue;
    }
    anthropicMessages.push({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content,
    });
  }

  return {
    ...(system.length > 0 ? { system: system.join('\n\n') } : {}),
    messages:
      anthropicMessages.length > 0
        ? anthropicMessages
        : [{ role: 'user', content: 'Continue.' }],
  };
}

async function callAnthropicTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  if (context.providerMethod === 'claude-cli') {
    throw new Error(
      'Anthropic claude-cli is not supported for host auxiliary calls.',
    );
  }
  const anthropicMessages = buildAnthropicMessages(messages);
  const body = withCoreRequestBody(
    {
      model: stripAnthropicModelPrefix(context.model),
      ...anthropicMessages,
      max_tokens: context.maxTokens ?? 1024,
    },
    options,
  );
  const apiKey = context.apiKey.trim();
  const response = await fetch(
    `${normalizeAnthropicBaseUrl(context.baseUrl)}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(isAnthropicOAuthToken(apiKey)
          ? { Authorization: `Bearer ${apiKey}` }
          : { 'x-api-key': apiKey }),
        ...buildAnthropicSupportingHeaders({ apiKey }),
        ...(context.requestHeaders || {}),
      },
      body: JSON.stringify(body),
      signal: createTimeoutSignal(options.timeoutMs),
    },
  );
  if (!response.ok) await parseError(response);

  const payload = (await response.json()) as {
    content?: unknown;
    usage?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.content),
    usage: readAuxiliaryModelUsage(payload.usage),
  };
}

async function callCodexTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const body: Record<string, unknown> = {
    ...(options.extraBody || {}),
    ...buildResponsesRequestBody({
      provider: context.provider,
      model: context.model,
      messages,
      tools: options.tools,
      // Each task's instructions are the shared prefix, across sessions.
      promptCacheKey: `hybridclaw-aux-${options.task}`,
    }),
    stream: true,
  };

  const response = await fetch(`${context.baseUrl}/responses`, {
    method: 'POST',
    headers: {
      ...buildJsonHeaders({
        apiKey: context.apiKey,
        requestHeaders: context.requestHeaders,
      }),
      Accept: 'text/event-stream, application/json',
    },
    body: JSON.stringify(body),
    signal: createTimeoutSignal(options.timeoutMs),
  });
  if (!response.ok) await parseError(response);

  const contentType = (
    response.headers.get('content-type') || ''
  ).toLowerCase();
  let completion: ResponsesCompletion;
  if (
    contentType.includes('application/json') &&
    !contentType.includes('event-stream')
  ) {
    completion = adaptResponsesPayload(await response.json(), context.model);
  } else {
    if (!response.body) {
      throw new Error('Auxiliary provider returned no response body.');
    }
    const reader = response.body.getReader();
    const state = createResponsesStreamState(context.model);
    const handlers = { onTextDelta: () => undefined };
    try {
      for await (const event of readServerSentEvents(() => reader.read())) {
        if (
          consumeResponsesStreamEvent(event.data, event.event, state, handlers)
        )
          break;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    completion = buildResponsesStreamResponse(state, context.model);
  }

  return {
    content: extractResponseTextContent(completion.choices[0]?.message.content),
    usage: readAuxiliaryModelUsage(completion.usage),
  };
}

async function callOllamaTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const { options: extraBodyOptions, ...extraBody } = options.extraBody ?? {};
  const body = buildOllamaChatRequestBody({
    model: context.model,
    messages,
    tools: options.tools,
    stream: false,
    contextWindow:
      getLocalModelInfo(context.model)?.contextWindow ??
      defaultOllamaContextWindow(),
    maxTokens: context.maxTokens,
    temperature: options.temperature,
    extraOptions: isRecord(extraBodyOptions)
      ? { ...extraBodyOptions }
      : undefined,
    extraBody,
  });

  const response = await fetch(
    `${normalizeOllamaBaseUrl(context.baseUrl)}/api/chat`,
    {
      method: 'POST',
      headers: buildJsonHeaders({
        requestHeaders: context.requestHeaders,
        includeAuthorization: false,
      }),
      body: JSON.stringify(body),
      signal: createTimeoutSignal(options.timeoutMs),
    },
  );
  if (!response.ok) await parseError(response);

  const payload = (await response.json()) as {
    message?: {
      content?: unknown;
    };
    prompt_eval_count?: unknown;
    eval_count?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.message?.content),
    usage: readAuxiliaryModelUsage({
      inputTokens: payload.prompt_eval_count,
      outputTokens: payload.eval_count,
    }),
  };
}

export async function callAuxiliaryTextProvider(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  if (context.provider === 'openai-codex') {
    return callCodexTextModel(context, messages, options);
  }
  if (context.provider === 'ollama') {
    return callOllamaTextModel(context, messages, options);
  }
  if (context.provider === 'anthropic') {
    return callAnthropicTextModel(context, messages, options);
  }
  if (isOpenAICompatProviderId(context.provider)) {
    return callOpenAICompatTextModel(context, messages, options);
  }
  return callHybridAITextModel(context, messages, options);
}
